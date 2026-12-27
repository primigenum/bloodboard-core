// Offline training and int8 export for the B0 next-word re-ranker. Training uses
// only a pack directory (train-only pack) and a train TSV; candidate lists mirror
// Engine.next_words and only examples whose target is in the top-10 are kept.
// Deterministic: fixed seed, deterministic split, shuffle and weight init, so the
// exported weights are reproducible for the same inputs and config.
//
// Usage:
//   bun scripts/train_nextword_reranker.ts --pack <dir> --train <train.tsv> \
//     --out <dir> [--name reranker-es] [--seed 1234] [--epochs 2] [--batch 64] \
//     [--lr 0.003] [--embed-lr 0.003] [--dim 32] [--hidden 64] [--val-pct 5] \
//     [--max-sentences N] [--log-every 200] [--train-eval-sample 100000]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
    buildCandidateFeatureTables,
    buildVocab,
    createForwardScratch,
    createModel,
    engineCandidates,
    fail,
    fillInputArrays,
    fnv1a32,
    forwardScores,
    loadPack,
    modelParamCount,
    mulberry32,
    quantizeModel,
    serializeModel,
    sha256Bytes,
    sha256Hex,
    softmaxInto,
    type ExampleInput,
    type Model,
    type PackData,
    type Vocab,
} from "./nextword_reranker_lib";

interface Options {
    pack: string;
    train: string;
    out: string;
    name: string;
    seed: number;
    epochs: number;
    batch: number;
    lr: number;
    embedLr: number;
    lrDecay: number;
    dim: number;
    hidden: number;
    valPct: number;
    maxSentences: number;
    logEvery: number;
    trainEvalSample: number;
}

function parseArgs(): Options {
    const args = Bun.argv.slice(2);
    const values: Record<string, string> = {};
    const allowed = new Set([
        "pack",
        "train",
        "out",
        "name",
        "seed",
        "epochs",
        "batch",
        "lr",
        "embed-lr",
        "lr-decay",
        "dim",
        "hidden",
        "val-pct",
        "max-sentences",
        "log-every",
        "train-eval-sample",
    ]);
    for (let i = 0; i < args.length; i += 2) {
        const key = args[i];
        if (!key || !key.startsWith("--")) fail(`unexpected argument: ${key ?? "(none)"}`);
        const name = key.slice(2);
        if (!allowed.has(name)) fail(`unknown option: ${key}`);
        const value = args[i + 1];
        if (value === undefined) fail(`missing value for ${key}`);
        values[name] = value;
    }
    for (const required of ["pack", "train", "out"]) {
        if (!values[required]) fail(`missing --${required}`);
    }
    const num = (name: string, def: number, min: number): number => {
        if (values[name] === undefined) return def;
        const v = Number(values[name]);
        if (!Number.isFinite(v) || v < min) fail(`invalid --${name}: ${values[name]}`);
        return v;
    };
    const int = (name: string, def: number, min: number): number => {
        const v = num(name, def, min);
        if (!Number.isInteger(v)) fail(`--${name} must be an integer`);
        return v;
    };
    return {
        pack: values.pack,
        train: values.train,
        out: values.out,
        name: values.name ?? "reranker-es",
        seed: int("seed", 1234, 0),
        epochs: int("epochs", 2, 1),
        batch: int("batch", 64, 1),
        lr: num("lr", 0.003, 0),
        embedLr: num("embed-lr", 0.003, 0),
        lrDecay: num("lr-decay", 0.5, 0.0001),
        dim: int("dim", 32, 1),
        hidden: int("hidden", 64, 1),
        valPct: int("val-pct", 5, 0),
        maxSentences: int("max-sentences", 0, 0),
        logEvery: int("log-every", 200, 1),
        trainEvalSample: int("train-eval-sample", 100000, 1),
    };
}

class DatasetBuilder {
    exCap: number;
    candCap: number;
    nEx = 0;
    nCand = 0;
    exCtx1: Int32Array;
    exCtx2: Int32Array;
    exFlags: Uint8Array;
    exNCand: Uint8Array;
    exTarget: Uint8Array;
    exStart: Int32Array;
    candIds: Int32Array;
    candW: Float32Array;
    candLogW: Float32Array;

    constructor(cap = 1024, candCap = 8192) {
        this.exCap = cap;
        this.candCap = candCap;
        this.exCtx1 = new Int32Array(cap);
        this.exCtx2 = new Int32Array(cap);
        this.exFlags = new Uint8Array(cap);
        this.exNCand = new Uint8Array(cap);
        this.exTarget = new Uint8Array(cap);
        this.exStart = new Int32Array(cap + 1);
        this.candIds = new Int32Array(candCap);
        this.candW = new Float32Array(candCap);
        this.candLogW = new Float32Array(candCap);
        this.exStart[0] = 0;
    }

    private growEx(): void {
        const cap = this.exCap * 2;
        const growI32 = (src: Int32Array): Int32Array => {
            const out = new Int32Array(cap);
            out.set(src);
            return out;
        };
        const growU8 = (src: Uint8Array): Uint8Array => {
            const out = new Uint8Array(cap);
            out.set(src);
            return out;
        };
        this.exCtx1 = growI32(this.exCtx1);
        this.exCtx2 = growI32(this.exCtx2);
        this.exFlags = growU8(this.exFlags);
        this.exNCand = growU8(this.exNCand);
        this.exTarget = growU8(this.exTarget);
        const starts = new Int32Array(cap + 1);
        starts.set(this.exStart);
        this.exStart = starts;
        this.exCap = cap;
    }

    private growCand(need: number): void {
        let cap = this.candCap * 2;
        while (cap < need) cap *= 2;
        const ids = new Int32Array(cap);
        ids.set(this.candIds.subarray(0, this.nCand));
        const ws = new Float32Array(cap);
        ws.set(this.candW.subarray(0, this.nCand));
        const lws = new Float32Array(cap);
        lws.set(this.candLogW.subarray(0, this.nCand));
        this.candIds = ids;
        this.candW = ws;
        this.candLogW = lws;
        this.candCap = cap;
    }

    add(ctx1: number, ctx2: number, flags: number, n: number, target: number, cids: Int32Array, w: Float32Array, lw: Float32Array): void {
        if (this.nEx >= this.exCap) this.growEx();
        if (this.nCand + n > this.candCap) this.growCand(this.nCand + n);
        const e = this.nEx;
        this.exCtx1[e] = ctx1;
        this.exCtx2[e] = ctx2;
        this.exFlags[e] = flags;
        this.exNCand[e] = n;
        this.exTarget[e] = target;
        this.exStart[e] = this.nCand;
        const base = this.nCand;
        for (let i = 0; i < n; i++) {
            this.candIds[base + i] = cids[i];
            this.candW[base + i] = w[i];
            this.candLogW[base + i] = lw[i];
        }
        this.nCand += n;
        this.nEx += 1;
        this.exStart[this.nEx] = this.nCand;
    }
}

interface ModeStats {
    pairs: number;
    examples: number;
    empty: number;
    miss: number;
    trigramHit: number;
    backoff: number;
    baselineTop1: number;
}

interface SplitStats {
    sentences: number;
    tokens: number;
    bigram: ModeStats;
    trigram: ModeStats;
    examples: number;
    candidates: number;
    baselineTop1: number;
}

function newModeStats(): ModeStats {
    return { pairs: 0, examples: 0, empty: 0, miss: 0, trigramHit: 0, backoff: 0, baselineTop1: 0 };
}

function newSplitStats(): SplitStats {
    return {
        sentences: 0,
        tokens: 0,
        bigram: newModeStats(),
        trigram: newModeStats(),
        examples: 0,
        candidates: 0,
        baselineTop1: 0,
    };
}

function buildDatasets(
    pack: PackData,
    vocab: Vocab,
    trainText: string,
    valPct: number,
    maxSentences: number,
): { train: DatasetBuilder; val: DatasetBuilder; trainStats: SplitStats; valStats: SplitStats; linesScanned: number } {
    const train = new DatasetBuilder();
    const val = new DatasetBuilder();
    const trainStats = newSplitStats();
    const valStats = newSplitStats();
    const cidsBuf = new Int32Array(pack.maxSuggestions);
    const wBuf = new Float32Array(pack.maxSuggestions);
    const lwBuf = new Float32Array(pack.maxSuggestions);
    let linesScanned = 0;
    for (const rawLine of trainText.split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0) continue;
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const sentence = parts.slice(2).join("\t");
        const tokens = pack.tokenize(sentence);
        if (tokens.length < 2) continue;
        linesScanned += 1;
        if (maxSentences > 0 && linesScanned > maxSentences) break;
        const isVal = valPct > 0 && fnv1a32(sentence) % 100 < valPct;
        const builder = isVal ? val : train;
        const stats = isVal ? valStats : trainStats;
        stats.sentences += 1;
        stats.tokens += tokens.length;
        const lower = tokens.map((t) => t.toLowerCase());
        for (let i = 1; i < tokens.length; i++) {
            const ms = stats.bigram;
            ms.pairs += 1;
            const cands = engineCandidates(pack, "", tokens[i - 1], "bigram");
            if (!cands) {
                ms.empty += 1;
                continue;
            }
            const target = cands.nexts.indexOf(lower[i]);
            if (target < 0) {
                ms.miss += 1;
                continue;
            }
            const meta = fillInputArrays(vocab, cands, cidsBuf, wBuf, lwBuf);
            const flags = 1;
            builder.add(meta.ctx1, 0, flags, meta.n, target, cidsBuf, wBuf, lwBuf);
            ms.examples += 1;
            stats.examples += 1;
            stats.candidates += meta.n;
            if (target === 0) {
                ms.baselineTop1 += 1;
                stats.baselineTop1 += 1;
            }
        }
        for (let i = 2; i < tokens.length; i++) {
            const ms = stats.trigram;
            ms.pairs += 1;
            const cands = engineCandidates(pack, tokens[i - 2], tokens[i - 1], "trigram");
            if (!cands) {
                ms.empty += 1;
                continue;
            }
            const target = cands.nexts.indexOf(lower[i]);
            if (target < 0) {
                ms.miss += 1;
                continue;
            }
            if (cands.triHit) ms.trigramHit += 1;
            else if (cands.backoff) ms.backoff += 1;
            const meta = fillInputArrays(vocab, cands, cidsBuf, wBuf, lwBuf);
            const flags = (cands.triHit ? 2 : 0) | (cands.backoff ? 4 : 0);
            builder.add(meta.ctx1, meta.ctx2, flags, meta.n, target, cidsBuf, wBuf, lwBuf);
            ms.examples += 1;
            stats.examples += 1;
            stats.candidates += meta.n;
            if (target === 0) {
                ms.baselineTop1 += 1;
                stats.baselineTop1 += 1;
            }
        }
    }
    return { train, val, trainStats, valStats, linesScanned };
}

function datasetInput(ds: DatasetBuilder, e: number): ExampleInput {
    const n = ds.exNCand[e];
    const start = ds.exStart[e];
    const flags = ds.exFlags[e];
    return {
        ctx1: ds.exCtx1[e],
        ctx2: ds.exCtx2[e],
        bigram: flags & 1 ? 1 : 0,
        triHit: flags & 2 ? 1 : 0,
        backoff: flags & 4 ? 1 : 0,
        n,
        cids: ds.candIds.subarray(start, start + n),
        wNorm: ds.candW.subarray(start, start + n),
        logWNorm: ds.candLogW.subarray(start, start + n),
    };
}

interface EvalResult {
    examples: number;
    loss: number;
    accuracy_pct: number;
    baseline_top1_pct: number;
}

function evaluateDataset(model: Model, ds: DatasetBuilder, stride: number): EvalResult {
    const tables = buildCandidateFeatureTablesForModelCache.get(model) ?? buildCandidateFeatureTables(packGlobal!, model.candVocab);
    buildCandidateFeatureTablesForModelCache.set(model, tables);
    const scratch = createForwardScratch(model);
    const probs = new Float32Array(10);
    let loss = 0;
    let correct = 0;
    let baseline = 0;
    let examples = 0;
    for (let e = 0; e < ds.nEx; e += stride) {
        const input = datasetInput(ds, e);
        const scores = forwardScores(model, tables, input, scratch);
        const n = input.n;
        softmaxInto(scores, n, probs);
        const target = ds.exTarget[e];
        loss += -Math.log(Math.max(probs[target], 1e-12));
        let argmax = 0;
        for (let i = 1; i < n; i++) if (scores[i] > scores[argmax]) argmax = i;
        if (argmax === target) correct += 1;
        if (target === 0) baseline += 1;
        examples += 1;
    }
    return {
        examples,
        loss: examples === 0 ? 0 : loss / examples,
        accuracy_pct: examples === 0 ? 0 : (correct / examples) * 100,
        baseline_top1_pct: examples === 0 ? 0 : (baseline / examples) * 100,
    };
}

let packGlobal: PackData | null = null;
const buildCandidateFeatureTablesForModelCache = new Map<Model, ReturnType<typeof buildCandidateFeatureTables>>();

function main(): void {
    const opts = parseArgs();
    const trainText = readFileSync(opts.train, "utf8");
    const pack = loadPack(opts.pack);
    packGlobal = pack;
    const vocab = buildVocab(pack);
    const datasetStart = performance.now();
    const built = buildDatasets(pack, vocab, trainText, opts.valPct, opts.maxSentences);
    const datasetSeconds = (performance.now() - datasetStart) / 1000;
    const { train, val, trainStats, valStats } = built;
    if (train.nEx === 0) fail("no training examples with target in top-10 candidates");
    console.log(
        `dataset: train sentences=${trainStats.sentences} examples=${train.nEx} (bigram=${trainStats.bigram.examples} trigram=${trainStats.trigram.examples}) candidates=${train.nCand} val sentences=${valStats.sentences} examples=${val.nEx} time=${datasetSeconds.toFixed(1)}s`,
    );
    void trainStats;

    const model = createModel(vocab, opts.dim, opts.hidden, opts.seed);
    const tables = buildCandidateFeatureTables(pack, model.candVocab);
    buildCandidateFeatureTablesForModelCache.set(model, tables);
    const D = model.dim;
    const H = model.hidden;
    const cdim = model.ctxDim;
    const kdim = model.candDim;
    const ctxEmb = model.ctxEmbF!;
    const candEmb = model.candEmbF!;
    const wc = model.wcF!;
    const wk = model.wkF!;
    const w2 = model.w2F!;
    const b1 = model.b1;
    const ctxRows = model.ctxVocab.length;
    const candRows = model.candVocab.length;
    const freqNorm = tables.freqNorm;
    const lenNorm = tables.lenNorm;

    // Gradient buffers.
    const gCtxEmb = new Float32Array(ctxEmb.length);
    const gCandEmb = new Float32Array(candEmb.length);
    const gWc = new Float32Array(wc.length);
    const gWk = new Float32Array(wk.length);
    const gW2 = new Float32Array(H);
    const gB1 = new Float32Array(H);
    let gB2 = 0;

    // Adam state.
    const beta1 = 0.9;
    const beta2 = 0.999;
    const eps = 1e-8;
    const mCtxEmb = new Float32Array(ctxEmb.length);
    const vCtxEmb = new Float32Array(ctxEmb.length);
    const mCandEmb = new Float32Array(candEmb.length);
    const vCandEmb = new Float32Array(candEmb.length);
    const mWc = new Float32Array(wc.length);
    const vWc = new Float32Array(wc.length);
    const mWk = new Float32Array(wk.length);
    const vWk = new Float32Array(wk.length);
    const mW2 = new Float32Array(H);
    const vW2 = new Float32Array(H);
    const mB1 = new Float32Array(H);
    const vB1 = new Float32Array(H);
    let mB2 = 0;
    let vB2 = 0;
    let adamT = 0;

    const touchedCtx: number[] = [];
    const touchedCand: number[] = [];
    const ctxStamp = new Int32Array(ctxRows);
    const candStamp = new Int32Array(candRows);
    let batchId = 1;

    // Per-example scratch.
    const xc = new Float32Array(cdim);
    const xk = new Float32Array(10 * kdim);
    const ctxPre = new Float32Array(H);
    const act = new Float32Array(10 * H);
    const scores = new Float32Array(10);
    const probs = new Float32Array(10);
    const dctxPre = new Float32Array(H);

    // Sanity check: the training forward path must equal the exported float forward path.
    {
        const input = datasetInput(train, 0);
        const ref = forwardScores(model, tables, input, createForwardScratch(model));
        // Recompute with the training loop formulas on example 0.
        const ctx1 = input.ctx1;
        for (let d = 0; d < D; d++) xc[d] = ctxEmb[ctx1 * D + d];
        if (input.bigram) for (let d = 0; d < D; d++) xc[D + d] = 0;
        else for (let d = 0; d < D; d++) xc[D + d] = ctxEmb[input.ctx2 * D + d];
        xc[2 * D] = input.bigram ? 1 : 0;
        xc[2 * D + 1] = input.triHit ? 1 : 0;
        xc[2 * D + 2] = input.backoff ? 1 : 0;
        xc[2 * D + 3] = input.n / 10;
        for (let h = 0; h < H; h++) {
            let sum = 0;
            const base = h * cdim;
            for (let j = 0; j < cdim; j++) sum += wc[base + j] * xc[j];
            ctxPre[h] = b1[h] + sum;
        }
        for (let c = 0; c < input.n; c++) {
            const cid = input.cids[c];
            const xbase = c * kdim;
            for (let d = 0; d < D; d++) xk[xbase + d] = candEmb[cid * D + d];
            let dot1 = 0;
            let dot2 = 0;
            for (let d = 0; d < D; d++) {
                const v = xk[xbase + d];
                dot1 += xc[d] * v;
                if (!input.bigram) dot2 += xc[D + d] * v;
            }
            const invSqrtD = 1 / Math.sqrt(D);
            xk[xbase + D] = c / 9;
            xk[xbase + D + 1] = input.wNorm[c];
            xk[xbase + D + 2] = input.logWNorm[c];
            xk[xbase + D + 3] = c === 0 ? 1 : 0;
            xk[xbase + D + 4] = freqNorm[cid];
            xk[xbase + D + 5] = lenNorm[cid];
            xk[xbase + D + 6] = dot1 * invSqrtD;
            xk[xbase + D + 7] = input.bigram ? 0 : dot2 * invSqrtD;
            const abase = c * H;
            for (let h = 0; h < H; h++) {
                let sum = 0;
                const base = h * kdim;
                for (let j = 0; j < kdim; j++) sum += wk[base + j] * xk[xbase + j];
                act[abase + h] = Math.tanh(ctxPre[h] + sum);
            }
            let s = 0;
            for (let h = 0; h < H; h++) s += w2[h] * act[abase + h];
            scores[c] = model.b2 + s;
        }
        let maxDiff = 0;
        for (let c = 0; c < input.n; c++) {
            const diff = Math.abs(scores[c] - ref[c]);
            if (diff > maxDiff) maxDiff = diff;
        }
        if (maxDiff > 1e-4) fail(`training forward does not match export forward (max diff ${maxDiff})`);
    }

    const order = new Int32Array(train.nEx);
    for (let i = 0; i < order.length; i++) order[i] = i;
    const trainLog: Array<Record<string, number>> = [];
    const epochLog: Array<Record<string, unknown>> = [];
    const trainStart = performance.now();
    let lr = opts.lr;
    let embedLr = opts.embedLr;

    function adamDense(p: Float32Array, g: Float32Array, m: Float32Array, v: Float32Array, lrNow: number): void {
        const b1c = 1 - Math.pow(beta1, adamT);
        const b2c = 1 - Math.pow(beta2, adamT);
        for (let i = 0; i < p.length; i++) {
            const gi = g[i];
            if (gi === 0) continue;
            const mi = beta1 * m[i] + (1 - beta1) * gi;
            const vi = beta2 * v[i] + (1 - beta2) * gi * gi;
            m[i] = mi;
            v[i] = vi;
            const mh = mi / b1c;
            const vh = vi / b2c;
            p[i] -= (lrNow * mh) / (Math.sqrt(vh) + eps);
        }
    }

    function adamSparseRows(
        p: Float32Array,
        g: Float32Array,
        m: Float32Array,
        v: Float32Array,
        touched: number[],
        lrNow: number,
        invB: number,
    ): void {
        const b1c = 1 - Math.pow(beta1, adamT);
        const b2c = 1 - Math.pow(beta2, adamT);
        for (const row of touched) {
            const base = row * D;
            for (let d = 0; d < D; d++) {
                const idx = base + d;
                const gi = g[idx] * invB;
                g[idx] = 0;
                if (gi === 0) continue;
                const mi = beta1 * m[idx] + (1 - beta1) * gi;
                const vi = beta2 * v[idx] + (1 - beta2) * gi * gi;
                m[idx] = mi;
                v[idx] = vi;
                const mh = mi / b1c;
                const vh = vi / b2c;
                p[idx] -= (lrNow * mh) / (Math.sqrt(vh) + eps);
            }
        }
    }

    function updateBatch(batchCount: number): void {
        const invB = 1 / batchCount;
        adamT += 1;
        // Scale dense grads by invB, update, zero.
        for (let i = 0; i < gWc.length; i++) gWc[i] *= invB;
        adamDense(wc, gWc, mWc, vWc, lr);
        gWc.fill(0);
        for (let i = 0; i < gWk.length; i++) gWk[i] *= invB;
        adamDense(wk, gWk, mWk, vWk, lr);
        gWk.fill(0);
        for (let i = 0; i < H; i++) gW2[i] *= invB;
        adamDense(w2, gW2, mW2, vW2, lr);
        gW2.fill(0);
        for (let i = 0; i < H; i++) gB1[i] *= invB;
        adamDense(b1, gB1, mB1, vB1, lr);
        gB1.fill(0);
        const gb2 = gB2 * invB;
        gB2 = 0;
        if (gb2 !== 0) {
            const b1c = 1 - Math.pow(beta1, adamT);
            const b2c = 1 - Math.pow(beta2, adamT);
            mB2 = beta1 * mB2 + (1 - beta1) * gb2;
            vB2 = beta2 * vB2 + (1 - beta2) * gb2 * gb2;
            model.b2 -= (lr * (mB2 / b1c)) / (Math.sqrt(vB2 / b2c) + eps);
        }
        adamSparseRows(ctxEmb, gCtxEmb, mCtxEmb, vCtxEmb, touchedCtx, embedLr, invB);
        touchedCtx.length = 0;
        adamSparseRows(candEmb, gCandEmb, mCandEmb, vCandEmb, touchedCand, embedLr, invB);
        touchedCand.length = 0;
        batchId += 1;
    }

    for (let epoch = 0; epoch < opts.epochs; epoch++) {
        if (opts.epochs > 1) {
            const rng = mulberry32((opts.seed ^ Math.imul(epoch + 1, 0x9e3779b9)) >>> 0);
            for (let i = order.length - 1; i > 0; i--) {
                const j = Math.floor(rng() * (i + 1));
                const tmp = order[i];
                order[i] = order[j];
                order[j] = tmp;
            }
        }
        const epochStart = performance.now();
        let epochLoss = 0;
        let epochCorrect = 0;
        let epochExamples = 0;
        let logLoss = 0;
        let logCorrect = 0;
        let logExamples = 0;
        let batchCount = 0;
        let logBatches = 0;
        let step = 0;
        for (let oi = 0; oi < train.nEx; oi++) {
            const e = order[oi];
            const ctx1 = train.exCtx1[e];
            const ctx2 = train.exCtx2[e];
            const flags = train.exFlags[e];
            const n = train.exNCand[e];
            const target = train.exTarget[e];
            const start = train.exStart[e];
            const bigram = flags & 1 ? 1 : 0;
            const triHit = flags & 2 ? 1 : 0;
            const backoff = flags & 4 ? 1 : 0;
            for (let d = 0; d < D; d++) xc[d] = ctxEmb[ctx1 * D + d];
            if (bigram) {
                for (let d = 0; d < D; d++) xc[D + d] = 0;
            } else {
                for (let d = 0; d < D; d++) xc[D + d] = ctxEmb[ctx2 * D + d];
            }
            xc[2 * D] = bigram;
            xc[2 * D + 1] = triHit;
            xc[2 * D + 2] = backoff;
            xc[2 * D + 3] = n / 10;
            for (let h = 0; h < H; h++) {
                let sum = 0;
                const base = h * cdim;
                for (let j = 0; j < cdim; j++) sum += wc[base + j] * xc[j];
                ctxPre[h] = b1[h] + sum;
            }
            const invSqrtD = 1 / Math.sqrt(D);
            for (let c = 0; c < n; c++) {
                const ci = start + c;
                const cid = train.candIds[ci];
                const xbase = c * kdim;
                const erow = cid * D;
                for (let d = 0; d < D; d++) xk[xbase + d] = candEmb[erow + d];
                let dot1 = 0;
                let dot2 = 0;
                for (let d = 0; d < D; d++) {
                    const v = xk[xbase + d];
                    dot1 += xc[d] * v;
                    if (!bigram) dot2 += xc[D + d] * v;
                }
                xk[xbase + D] = c / 9;
                xk[xbase + D + 1] = train.candW[ci];
                xk[xbase + D + 2] = train.candLogW[ci];
                xk[xbase + D + 3] = c === 0 ? 1 : 0;
                xk[xbase + D + 4] = freqNorm[cid];
                xk[xbase + D + 5] = lenNorm[cid];
                xk[xbase + D + 6] = dot1 * invSqrtD;
                xk[xbase + D + 7] = bigram ? 0 : dot2 * invSqrtD;
                const abase = c * H;
                for (let h = 0; h < H; h++) {
                    let sum = 0;
                    const base = h * kdim;
                    for (let j = 0; j < kdim; j++) sum += wk[base + j] * xk[xbase + j];
                    act[abase + h] = Math.tanh(ctxPre[h] + sum);
                }
                let s = 0;
                for (let h = 0; h < H; h++) s += w2[h] * act[abase + h];
                scores[c] = model.b2 + s;
            }
            softmaxInto(scores, n, probs);
            const pTarget = probs[target];
            epochLoss += -Math.log(Math.max(pTarget, 1e-12));
            logLoss += -Math.log(Math.max(pTarget, 1e-12));
            let argmax = 0;
            for (let i = 1; i < n; i++) if (scores[i] > scores[argmax]) argmax = i;
            if (argmax === target) {
                epochCorrect += 1;
                logCorrect += 1;
            }
            epochExamples += 1;
            logExamples += 1;

            // Backward pass.
            dctxPre.fill(0);
            for (let c = 0; c < n; c++) {
                const ci = start + c;
                const cid = train.candIds[ci];
                const g = probs[c] - (c === target ? 1 : 0);
                const abase = c * H;
                gB2 += g;
                for (let h = 0; h < H; h++) {
                    const a = act[abase + h];
                    gW2[h] += g * a;
                }
                if (candStamp[cid] !== batchId) {
                    candStamp[cid] = batchId;
                    touchedCand.push(cid);
                }
                const gCandBase = cid * D;
                const xbase = c * kdim;
                let g6 = 0;
                let g7 = 0;
                // For each hidden unit, accumulate dp, Wk grad and candidate embedding grad.
                for (let h = 0; h < H; h++) {
                    const a = act[abase + h];
                    const dp = g * w2[h] * (1 - a * a);
                    dctxPre[h] += dp;
                    const wkBase = h * kdim;
                    for (let j = 0; j < kdim; j++) gWk[wkBase + j] += dp * xk[xbase + j];
                    for (let d = 0; d < D; d++) gCandEmb[gCandBase + d] += dp * wk[wkBase + d];
                    g6 += dp * wk[wkBase + D + 6];
                    g7 += dp * wk[wkBase + D + 7];
                }
                // Dot-product features f6/f7 chain rule into context and candidate rows.
                const g6s = g6 * invSqrtD;
                const g7s = bigram ? 0 : g7 * invSqrtD;
                for (let d = 0; d < D; d++) {
                    const ev = xk[xbase + d];
                    gCandEmb[gCandBase + d] += g6s * xc[d] + g7s * xc[D + d];
                    gCtxEmb[ctx1 * D + d] += g6s * ev;
                    if (!bigram) gCtxEmb[ctx2 * D + d] += g7s * ev;
                }
            }
            if (ctxStamp[ctx1] !== batchId) {
                ctxStamp[ctx1] = batchId;
                touchedCtx.push(ctx1);
            }
            if (!bigram && ctxStamp[ctx2] !== batchId) {
                ctxStamp[ctx2] = batchId;
                touchedCtx.push(ctx2);
            }
            for (let h = 0; h < H; h++) {
                const dpc = dctxPre[h];
                if (dpc === 0) continue;
                gB1[h] += dpc;
                const wcBase = h * cdim;
                for (let j = 0; j < cdim; j++) gWc[wcBase + j] += dpc * xc[j];
                const wcBaseEmbed = h * cdim;
                const gCtxBase1 = ctx1 * D;
                for (let d = 0; d < D; d++) gCtxEmb[gCtxBase1 + d] += dpc * wc[wcBaseEmbed + d];
                if (!bigram) {
                    const gCtxBase2 = ctx2 * D;
                    for (let d = 0; d < D; d++) gCtxEmb[gCtxBase2 + d] += dpc * wc[wcBaseEmbed + D + d];
                }
            }
            batchCount += 1;
            logBatches += 1;
            if (batchCount === opts.batch || oi === train.nEx - 1) {
                updateBatch(batchCount);
                batchCount = 0;
                step += 1;
                if (logBatches >= opts.logEvery || oi === train.nEx - 1) {
                    trainLog.push({
                        epoch,
                        step,
                        examples_seen: logExamples,
                        loss: logLoss / logExamples,
                        accuracy_pct: (logCorrect / logExamples) * 100,
                    });
                    logLoss = 0;
                    logCorrect = 0;
                    logExamples = 0;
                    logBatches = 0;
                }
            }
        }
        const epochSeconds = (performance.now() - epochStart) / 1000;
        const valResult = evaluateDataset(model, val, 1);
        const entry = {
            epoch,
            seconds: Number(epochSeconds.toFixed(2)),
            train_examples: epochExamples,
            train_loss: epochLoss / Math.max(epochExamples, 1),
            train_accuracy_pct: (epochCorrect / Math.max(epochExamples, 1)) * 100,
            val_examples: valResult.examples,
            val_loss: valResult.loss,
            val_accuracy_pct: valResult.accuracy_pct,
            val_baseline_top1_pct: valResult.baseline_top1_pct,
            lr,
            embed_lr: embedLr,
        };
        epochLog.push(entry);
        console.log(
            `epoch ${epoch}: train_loss=${entry.train_loss.toFixed(4)} train_acc=${entry.train_accuracy_pct.toFixed(2)}% val_loss=${valResult.loss.toFixed(4)} val_acc=${valResult.accuracy_pct.toFixed(2)}% (baseline top1 ${valResult.baseline_top1_pct.toFixed(2)}%) ${epochSeconds.toFixed(1)}s`,
        );
        // Decay learning rates between epochs for stability.
        lr *= opts.lrDecay;
        embedLr *= opts.lrDecay;
    }
    const trainSeconds = (performance.now() - trainStart) / 1000;

    // Final validation and train-sample accuracy (float) plus int8 validation.
    const valFloat = evaluateDataset(model, val, 1);
    const trainStride = Math.max(1, Math.ceil(train.nEx / opts.trainEvalSample));
    const trainSampleFloat = evaluateDataset(model, train, trainStride);
    const int8Model = quantizeModel(model);
    buildCandidateFeatureTablesForModelCache.set(int8Model, tables);
    const valInt8 = evaluateDataset(int8Model, val, 1);
    const trainSampleInt8 = evaluateDataset(int8Model, train, trainStride);

    // Export both formats; the int8 file is the evaluated/shippable model.
    const int8Bytes = serializeModel(int8Model);
    const floatBytes = serializeModel(model);
    const int8Name = `${opts.name}.int8.bin`;
    const floatName = `${opts.name}.float.bin`;
    mkdirSync(opts.out, { recursive: true });
    writeFileSync(join(opts.out, int8Name), int8Bytes);
    writeFileSync(join(opts.out, floatName), floatBytes);
    const int8Sha = sha256Bytes(int8Bytes);
    const floatSha = sha256Bytes(floatBytes);

    const metadata = {
        schema_version: 1,
        name: opts.name,
        language: "es",
        model: {
            format: {
                magic_int8: "BWR1",
                magic_float: "BWF1",
                version: 1,
                header: "fixed 48 bytes little-endian: magic[4], version u32, dim u32, hidden u32, ctx_vocab u32, cand_vocab u32, ctx_dim u32, cand_dim u32, quantized u32, list_features u32, cand_features u32, reserved u32",
                vocab_encoding: "u16 byte length + UTF-8 bytes per entry, UNK at index 0 is the empty string",
                int8_payload: "ctx_emb i8[Vc*D], ctx_scale f32[Vc], cand_emb i8[Vt*D], cand_scale f32[Vt], wc i8[H*ctx_dim], wc_scale f32[H], wk i8[H*cand_dim], wk_scale f32[H], b1 f32[H], w2 i8[H], w2_scale f32[1], b2 f32",
                quantization: "row-wise symmetric int8: scale=max(|row|)/127, q=round(v/scale) clamped [-127,127]; dot products accumulate q*x in f32 then multiply by the row scale; embedding element value is q*row_scale",
                activation: "tanh on hidden layer; scalar score output; softmax only for training loss",
                reordering: "score descending, original engine rank ascending on ties; empty candidate lists stay empty",
            },
            architecture: {
                type: "candidate listwise re-ranker (embeddings + 1-hidden-layer MLP over top-10 candidates)",
                dim: D,
                hidden: H,
                ctx_dim: cdim,
                cand_dim: kdim,
                ctx_vocab: ctxRows,
                cand_vocab: candRows,
                params: modelParamCount(model),
                inputs: {
                    context_vector: "ctx_emb(prev1)[D] + ctx_emb(prev2)[D] (zeros for bigram, UNK id for unseen trigram prev2) + [bigram_flag, trigram_hit_flag, backoff_flag, n_candidates/10]",
                    candidate_vector: "cand_emb(candidate)[D] + [(rank-1)/9, weight/maxWeight, log1p(weight)/log1p(maxWeight), rank1_flag, log1p(lex_freq)/log1p(max_lex_freq), min(chars,16)/16, dot(ctx1_emb,cand_emb)/sqrt(D), dot(ctx2_emb,cand_emb)/sqrt(D) or 0 for bigram]",
                    context_vocab: "folded context tokens from the pack n-grams",
                    candidate_vocab: "surface next tokens from the pack n-grams",
                },
                vocab_hashes: {
                    ctx_vocab_sha256: sha256Hex(model.ctxVocab.join("\n")),
                    cand_vocab_sha256: sha256Hex(model.candVocab.join("\n")),
                },
            },
            files: {
                int8: { name: int8Name, size: int8Bytes.length, sha256: int8Sha },
                float: { name: floatName, size: floatBytes.length, sha256: floatSha, role: "f32 reference for quantization delta only, not a shippable payload" },
            },
        },
        data: {
            pack_dir: opts.pack,
            pack_counts: pack.counts,
            pack_hashes: pack.hashes,
            pack_max_suggestions: pack.maxSuggestions,
            train_file: opts.train,
            train_file_name: basename(opts.train),
            train_sha256: sha256Hex(trainText),
            split: {
                rule: `internal validation if fnv1a32(normalized_sentence) % 100 < ${opts.valPct}; heldout file is never read here`,
                val_pct: opts.valPct,
                train_examples: train.nEx,
                train_candidates: train.nCand,
                val_examples: val.nEx,
                val_candidates: val.nCand,
                train_sentences: trainStats.sentences,
                val_sentences: valStats.sentences,
                train_stats: trainStats,
                val_stats: valStats,
                heldout_used: false,
            },
        },
        training: {
            seed: opts.seed,
            epochs: opts.epochs,
            batch_size: opts.batch,
            lr_initial: opts.lr,
            embed_lr_initial: opts.embedLr,
            lr_decay_between_epochs: opts.lrDecay,
            optimizer: "Adam (beta1 0.9, beta2 0.999, eps 1e-8) on mini-batches with sparse row updates for embeddings",
            loss: "listwise softmax cross-entropy over the candidate list",
            initialization: "mulberry32(seed) uniform(-0.1,0.1) embeddings, Xavier uniform dense layers, zero biases",
            shuffle: opts.epochs > 1 ? "Fisher-Yates per epoch with mulberry32(seed ^ imul(epoch+1, 0x9e3779b9))" : "not shuffled (single epoch)",
            max_sentences: opts.maxSentences === 0 ? null : opts.maxSentences,
            train_eval_sample: opts.trainEvalSample,
            examples_only_with_target_in_top10: true,
            dataset_seconds: Number(datasetSeconds.toFixed(2)),
            train_seconds: Number(trainSeconds.toFixed(2)),
        },
        evaluation: {
            val_float: valFloat,
            val_int8: valInt8,
            train_sample_float: trainSampleFloat,
            train_sample_int8: trainSampleInt8,
            train_sample_stride: trainStride,
            epochs: epochLog,
        },
    };
    writeFileSync(join(opts.out, `${opts.name}.metadata.json`), JSON.stringify(metadata, null, 2) + "\n", "utf8");
    writeFileSync(join(opts.out, "train_log.json"), JSON.stringify({ schema_version: 1, config: opts, log: trainLog, epochs: epochLog }, null, 2) + "\n", "utf8");

    console.log(
        `model int8: ${int8Bytes.length} bytes sha256=${int8Sha} params=${modelParamCount(model)} ctx_vocab=${ctxRows} cand_vocab=${candRows}`,
    );
    console.log(`model float: ${floatBytes.length} bytes sha256=${floatSha}`);
    console.log(
        `val float: loss=${valFloat.loss.toFixed(4)} acc=${valFloat.accuracy_pct.toFixed(2)}% baseline=${valFloat.baseline_top1_pct.toFixed(2)}% | int8: loss=${valInt8.loss.toFixed(4)} acc=${valInt8.accuracy_pct.toFixed(2)}%`,
    );
    console.log(
        `train sample (stride ${trainStride}, ${trainSampleFloat.examples} examples): float acc=${trainSampleFloat.accuracy_pct.toFixed(2)}% int8 acc=${trainSampleInt8.accuracy_pct.toFixed(2)}% baseline=${trainSampleFloat.baseline_top1_pct.toFixed(2)}%`,
    );
    console.log(`shortest data: scanned lines=${built.linesScanned}; out=${opts.out}`);
}

try {
    main();
} catch (error) {
    console.error(`train_nextword_reranker: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
