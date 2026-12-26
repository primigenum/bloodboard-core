// Shared pieces for the offline B0 next-word re-ranker: pack parsing that mirrors
// Engine.next_words, feature extraction, the float/int8 model layout and the
// deterministic binary codec. Training and heldout evaluation import this module
// so the exported int8 forward pass is the one evaluated.
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const MODEL_VERSION = 1;
export const MAGIC_INT8 = "BWR1";
export const MAGIC_FLOAT = "BWF1";
export const UNK_INDEX = 0;
export const LIST_FEATURES = 4;
export const CAND_FEATURES = 8;
export const DEFAULT_DIM = 32;
export const DEFAULT_HIDDEN = 64;
export const LEN_NORM_CAP = 16;
export const MAX_MODEL_BYTES = 2 * 1024 * 1024;
export const MAX_MODEL_DIM = 1024;
export const MAX_MODEL_HIDDEN = 1024;
export const MAX_MODEL_VOCAB = 65536;
export const MODEL_HEADER_BYTES = 48;

export interface RulesJson {
    word_chars: string;
    fold: Array<{ from: string; to: string }>;
    max_suggestions?: number;
}

export interface NgramList {
    nexts: string[];
    weights: number[];
}

export interface PackData {
    dir: string;
    rules: RulesJson;
    foldText(text: string): string;
    tokenize(sentence: string): string[];
    lexiconFreq: Map<string, number>;
    maxLexFreq: number;
    candLists: Map<string, NgramList>;
    maxSuggestions: number;
    ctxTokens: string[];
    candTokens: string[];
    hashes: { rules: string; lexicon: string; ngrams: string };
    counts: {
        lexicon_words: number;
        ngram_rows: number;
        one_word_contexts: number;
        two_word_contexts: number;
        distinct_next_tokens: number;
    };
}

export interface EngineCandidates {
    nexts: string[];
    weights: number[];
    bigram: number;
    triHit: number;
    backoff: number;
    prev1Key: string;
    prev2Key: string;
}

export interface Vocab {
    ctx: string[];
    ctxIndex: Map<string, number>;
    cand: string[];
    candIndex: Map<string, number>;
}

export interface ExampleInput {
    ctx1: number;
    ctx2: number;
    bigram: number;
    triHit: number;
    backoff: number;
    n: number;
    cids: Int32Array;
    wNorm: Float32Array;
    logWNorm: Float32Array;
}

export interface Model {
    quantized: boolean;
    dim: number;
    hidden: number;
    ctxDim: number;
    candDim: number;
    ctxVocab: string[];
    candVocab: string[];
    ctxIndex: Map<string, number>;
    candIndex: Map<string, number>;
    // Float weights (training / float evaluation).
    ctxEmbF: Float32Array | null;
    candEmbF: Float32Array | null;
    wcF: Float32Array | null;
    wkF: Float32Array | null;
    w2F: Float32Array | null;
    // Int8 weights (exported model), row-wise symmetric quantization.
    ctxEmbQ: Int8Array | null;
    ctxEmbScale: Float32Array | null;
    candEmbQ: Int8Array | null;
    candEmbScale: Float32Array | null;
    wcQ: Int8Array | null;
    wcScale: Float32Array | null;
    wkQ: Int8Array | null;
    wkScale: Float32Array | null;
    w2Q: Int8Array | null;
    w2Scale: Float32Array | null;
    b1: Float32Array;
    b2: number;
}

export class RerankerError extends Error {}

export function fail(message: string): never {
    throw new RerankerError(message);
}

export function sha256Hex(text: string): string {
    return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

export function sha256Bytes(bytes: Uint8Array): string {
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

export function cmpText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

// Deterministic PRNG (mulberry32) used for init and per-epoch shuffling.
export function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return (): number => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// FNV-1a 32-bit over UTF-16 code units of the normalized sentence; used only to
// split train into internal train/validation deterministically.
export function fnv1a32(text: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

export function loadPack(packDir: string): PackData {
    const rulesText = readFileSync(join(packDir, "rules.json"), "utf8");
    const lexiconText = readFileSync(join(packDir, "lexicon.txt"), "utf8");
    const ngramsText = readFileSync(join(packDir, "ngrams.txt"), "utf8");
    const rules = JSON.parse(rulesText) as RulesJson;
    const wordChars = new Set(Array.from(rules.word_chars.toLowerCase()));
    const foldMap = new Map<string, string>();
    for (const pair of rules.fold) foldMap.set(pair.from, pair.to);
    const foldText = (text: string): string => {
        let out = "";
        for (const ch of text) out += foldMap.get(ch) ?? ch;
        return out;
    };
    const tokenize = (sentence: string): string[] => {
        const tokens: string[] = [];
        let current = "";
        for (const raw of sentence) {
            if (wordChars.has(raw.toLowerCase())) {
                current += raw;
            } else if (current.length > 0) {
                tokens.push(current);
                current = "";
            }
        }
        if (current.length > 0) tokens.push(current);
        const trimmed: string[] = [];
        for (const token of tokens) {
            let clean = token;
            while (clean.startsWith("'")) clean = clean.slice(1);
            while (clean.endsWith("'")) clean = clean.slice(0, -1);
            if (clean.length > 0) trimmed.push(clean);
        }
        return trimmed;
    };

    const lexiconFreq = new Map<string, number>();
    let maxLexFreq = 0;
    let lexiconWords = 0;
    for (const rawLine of lexiconText.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        const parts = line.split("\t");
        const word = parts[0].trim();
        const freq = parts.length > 1 ? Number.parseInt(parts[1].trim(), 10) : 0;
        if (lexiconFreq.has(word)) {
            lexiconFreq.set(word, Math.max(lexiconFreq.get(word) ?? 0, freq));
        } else {
            lexiconWords += 1;
            lexiconFreq.set(word, freq);
        }
        if (freq > maxLexFreq) maxLexFreq = freq;
    }
    const maxSuggestions = rules.max_suggestions ?? 10;

    const rawLists = new Map<string, Map<string, number>>();
    const ctxTokenSet = new Set<string>();
    const candTokenSet = new Set<string>();
    let ngramRows = 0;
    const oneWordContexts = new Set<string>();
    const twoWordContexts = new Set<string>();
    for (const rawLine of ngramsText.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        const parts = line.split("\t");
        if (parts.length !== 3) continue;
        const context = parts[0].trim();
        const next = parts[1].trim();
        const weight = Number.parseInt(parts[2].trim(), 10);
        if (!Number.isFinite(weight)) continue;
        const tokens = context.split(" ");
        let key: string;
        if (tokens.length === 1) {
            const cur = foldText(tokens[0]);
            key = `\t${cur}`;
            oneWordContexts.add(cur);
            ctxTokenSet.add(cur);
        } else if (tokens.length === 2) {
            const prev = foldText(tokens[0]);
            const cur = foldText(tokens[1]);
            key = `${prev}\t${cur}`;
            twoWordContexts.add(`${prev} ${cur}`);
            ctxTokenSet.add(prev);
            ctxTokenSet.add(cur);
        } else {
            continue;
        }
        ngramRows += 1;
        candTokenSet.add(next);
        let byNext = rawLists.get(key);
        if (!byNext) {
            byNext = new Map<string, number>();
            rawLists.set(key, byNext);
        }
        const existing = byNext.get(next);
        if (existing === undefined || weight > existing) byNext.set(next, weight);
    }
    const candLists = new Map<string, NgramList>();
    for (const [key, byNext] of rawLists) {
        const entries = Array.from(byNext.entries());
        entries.sort((a, b) => (a[1] !== b[1] ? b[1] - a[1] : cmpText(a[0], b[0])));
        const top = entries.slice(0, maxSuggestions);
        candLists.set(key, {
            nexts: top.map((e) => e[0]),
            weights: top.map((e) => e[1]),
        });
    }
    const ctxTokens = Array.from(ctxTokenSet).sort(cmpText);
    const candTokens = Array.from(candTokenSet).sort(cmpText);
    return {
        dir: packDir,
        rules,
        foldText,
        tokenize,
        lexiconFreq,
        maxLexFreq,
        candLists,
        maxSuggestions,
        ctxTokens,
        candTokens,
        hashes: { rules: sha256Hex(rulesText), lexicon: sha256Hex(lexiconText), ngrams: sha256Hex(ngramsText) },
        counts: {
            lexicon_words: lexiconWords,
            ngram_rows: ngramRows,
            one_word_contexts: oneWordContexts.size,
            two_word_contexts: twoWordContexts.size,
            distinct_next_tokens: candTokenSet.size,
        },
    };
}

// Candidate list exactly as Engine.next_words would return it for the mode.
export function engineCandidates(pack: PackData, prev2: string, prev1: string, mode: "bigram" | "trigram"): EngineCandidates | null {
    const f1 = pack.foldText(prev1);
    if (mode === "bigram") {
        const list = pack.candLists.get(`\t${f1}`);
        if (!list) return null;
        return {
            nexts: list.nexts,
            weights: list.weights,
            bigram: 1,
            triHit: 0,
            backoff: 0,
            prev1Key: f1,
            prev2Key: "",
        };
    }
    const f2 = pack.foldText(prev2);
    const tri = pack.candLists.get(`${f2}\t${f1}`);
    if (tri) {
        return {
            nexts: tri.nexts,
            weights: tri.weights,
            bigram: 0,
            triHit: 1,
            backoff: 0,
            prev1Key: f1,
            prev2Key: f2,
        };
    }
    const bi = pack.candLists.get(`\t${f1}`);
    if (bi) {
        return {
            nexts: bi.nexts,
            weights: bi.weights,
            bigram: 0,
            triHit: 0,
            backoff: 1,
            prev1Key: f1,
            prev2Key: f2,
        };
    }
    return null;
}

export function buildVocab(pack: PackData): Vocab {
    const ctx = ["", ...pack.ctxTokens];
    const cand = ["", ...pack.candTokens];
    const ctxIndex = new Map<string, number>();
    const candIndex = new Map<string, number>();
    for (let i = 0; i < ctx.length; i++) ctxIndex.set(ctx[i], i);
    for (let i = 0; i < cand.length; i++) candIndex.set(cand[i], i);
    return { ctx, ctxIndex, cand, candIndex };
}

export interface CandidateFeatureTables {
    freqNorm: Float32Array;
    lenNorm: Float32Array;
}

// Feature values that depend only on the candidate token, indexed by model id.
export function buildCandidateFeatureTables(pack: PackData, candVocab: string[]): CandidateFeatureTables {
    const size = candVocab.length;
    const freqNorm = new Float32Array(size);
    const lenNorm = new Float32Array(size);
    const logMax = Math.log1p(pack.maxLexFreq);
    for (let id = 1; id < size; id++) {
        const token = candVocab[id];
        const freq = pack.lexiconFreq.get(token) ?? 0;
        freqNorm[id] = logMax > 0 ? Math.min(1, Math.log1p(freq) / logMax) : 0;
        lenNorm[id] = Math.min(Array.from(token).length, LEN_NORM_CAP) / LEN_NORM_CAP;
    }
    return { freqNorm, lenNorm };
}

export function ctxDim(dim: number): number {
    return 2 * dim + LIST_FEATURES;
}

export function candDim(dim: number): number {
    return dim + CAND_FEATURES;
}

// Fills reusable feature buffers for one candidate list; shared by training and evaluation.
export function fillInputArrays(
    vocab: Vocab,
    cands: EngineCandidates,
    cids: Int32Array,
    wNorm: Float32Array,
    logWNorm: Float32Array,
): { ctx1: number; ctx2: number; bigram: number; triHit: number; backoff: number; n: number } {
    const n = cands.nexts.length;
    const maxW = cands.weights.length > 0 ? cands.weights[0] : 0;
    const logMax = maxW > 0 ? Math.log1p(maxW) : 0;
    for (let i = 0; i < n; i++) {
        cids[i] = vocab.candIndex.get(cands.nexts[i]) ?? UNK_INDEX;
        const w = cands.weights[i];
        wNorm[i] = maxW > 0 ? w / maxW : 0;
        logWNorm[i] = logMax > 0 ? Math.log1p(w) / logMax : 0;
    }
    const ctx1 = vocab.ctxIndex.get(cands.prev1Key) ?? UNK_INDEX;
    const ctx2 = cands.bigram ? UNK_INDEX : vocab.ctxIndex.get(cands.prev2Key) ?? UNK_INDEX;
    return { ctx1, ctx2, bigram: cands.bigram, triHit: cands.triHit, backoff: cands.backoff, n };
}

// Builds the per-example input vectors from an engine candidate list.
export function buildInput(pack: PackData, vocab: Vocab, cands: EngineCandidates): ExampleInput {
    const n = cands.nexts.length;
    const cids = new Int32Array(n);
    const wNorm = new Float32Array(n);
    const logWNorm = new Float32Array(n);
    void pack;
    const meta = fillInputArrays(vocab, cands, cids, wNorm, logWNorm);
    return {
        ctx1: meta.ctx1,
        ctx2: meta.ctx2,
        bigram: meta.bigram,
        triHit: meta.triHit,
        backoff: meta.backoff,
        n: meta.n,
        cids,
        wNorm,
        logWNorm,
    };
}

// Creates an untrained float model with deterministic initialization.
export function createModel(vocab: Vocab, dim: number, hidden: number, seed: number): Model {
    const rng = mulberry32(seed);
    const cdim = ctxDim(dim);
    const kdim = candDim(dim);
    const ctxEmb = new Float32Array(vocab.ctx.length * dim);
    const candEmb = new Float32Array(vocab.cand.length * dim);
    const embScale = 0.1;
    for (let i = 0; i < ctxEmb.length; i++) ctxEmb[i] = (rng() * 2 - 1) * embScale;
    for (let i = 0; i < candEmb.length; i++) candEmb[i] = (rng() * 2 - 1) * embScale;
    const wc = new Float32Array(hidden * cdim);
    const wk = new Float32Array(hidden * kdim);
    const wcLim = Math.sqrt(6 / (cdim + hidden));
    const wkLim = Math.sqrt(6 / (kdim + hidden));
    for (let i = 0; i < wc.length; i++) wc[i] = (rng() * 2 - 1) * wcLim;
    for (let i = 0; i < wk.length; i++) wk[i] = (rng() * 2 - 1) * wkLim;
    const b1 = new Float32Array(hidden);
    const w2 = new Float32Array(hidden);
    const w2Lim = Math.sqrt(6 / (hidden + 1));
    for (let i = 0; i < w2.length; i++) w2[i] = (rng() * 2 - 1) * w2Lim;
    return {
        quantized: false,
        dim,
        hidden,
        ctxDim: cdim,
        candDim: kdim,
        ctxVocab: vocab.ctx,
        candVocab: vocab.cand,
        ctxIndex: vocab.ctxIndex,
        candIndex: vocab.candIndex,
        ctxEmbF: ctxEmb,
        candEmbF: candEmb,
        wcF: wc,
        wkF: wk,
        w2F: w2,
        ctxEmbQ: null,
        ctxEmbScale: null,
        candEmbQ: null,
        candEmbScale: null,
        wcQ: null,
        wcScale: null,
        wkQ: null,
        wkScale: null,
        w2Q: null,
        w2Scale: null,
        b1,
        b2: 0,
    };
}

// Row-wise symmetric int8 quantization (scale = max(|row|)/127, clamp -127..127).
function quantizeRow(values: Float32Array, start: number, length: number): { q: Int8Array; scale: number } {
    let maxAbs = 0;
    for (let i = 0; i < length; i++) {
        const a = Math.abs(values[start + i]);
        if (a > maxAbs) maxAbs = a;
    }
    const scale = maxAbs > 0 ? maxAbs / 127 : 1;
    const q = new Int8Array(length);
    for (let i = 0; i < length; i++) {
        let v = Math.round(values[start + i] / scale);
        if (v > 127) v = 127;
        if (v < -127) v = -127;
        q[i] = v;
    }
    return { q, scale };
}

export function quantizeModel(model: Model): Model {
    if (model.quantized || !model.ctxEmbF || !model.candEmbF || !model.wcF || !model.wkF || !model.w2F) {
        fail("quantizeModel requires a float model");
    }
    const dim = model.dim;
    const hidden = model.hidden;
    const cdim = model.ctxDim;
    const kdim = model.candDim;
    const ctxRows = model.ctxVocab.length;
    const candRows = model.candVocab.length;
    const ctxEmbQ = new Int8Array(ctxRows * dim);
    const ctxEmbScale = new Float32Array(ctxRows);
    for (let r = 0; r < ctxRows; r++) {
        const row = quantizeRow(model.ctxEmbF, r * dim, dim);
        ctxEmbQ.set(row.q, r * dim);
        ctxEmbScale[r] = row.scale;
    }
    const candEmbQ = new Int8Array(candRows * dim);
    const candEmbScale = new Float32Array(candRows);
    for (let r = 0; r < candRows; r++) {
        const row = quantizeRow(model.candEmbF, r * dim, dim);
        candEmbQ.set(row.q, r * dim);
        candEmbScale[r] = row.scale;
    }
    const wcQ = new Int8Array(hidden * cdim);
    const wcScale = new Float32Array(hidden);
    for (let r = 0; r < hidden; r++) {
        const row = quantizeRow(model.wcF, r * cdim, cdim);
        wcQ.set(row.q, r * cdim);
        wcScale[r] = row.scale;
    }
    const wkQ = new Int8Array(hidden * kdim);
    const wkScale = new Float32Array(hidden);
    for (let r = 0; r < hidden; r++) {
        const row = quantizeRow(model.wkF, r * kdim, kdim);
        wkQ.set(row.q, r * kdim);
        wkScale[r] = row.scale;
    }
    const w2row = quantizeRow(model.w2F, 0, hidden);
    return {
        quantized: true,
        dim,
        hidden,
        ctxDim: cdim,
        candDim: kdim,
        ctxVocab: model.ctxVocab,
        candVocab: model.candVocab,
        ctxIndex: model.ctxIndex,
        candIndex: model.candIndex,
        ctxEmbF: null,
        candEmbF: null,
        wcF: null,
        wkF: null,
        w2F: null,
        ctxEmbQ,
        ctxEmbScale,
        candEmbQ,
        candEmbScale,
        wcQ,
        wcScale,
        wkQ,
        wkScale,
        w2Q: w2row.q,
        w2Scale: new Float32Array([w2row.scale]),
        b1: model.b1,
        b2: model.b2,
    };
}

export function modelParamCount(model: Model): number {
    const ctxRows = model.ctxVocab.length;
    const candRows = model.candVocab.length;
    return (
        ctxRows * model.dim +
        candRows * model.dim +
        model.hidden * model.ctxDim +
        model.hidden * model.candDim +
        model.hidden +
        model.hidden +
        1
    );
}

export interface ForwardScratch {
    xc: Float32Array;
    xk: Float32Array; // 10 * candDim
    ctxPre: Float32Array;
    act: Float32Array; // 10 * hidden
    scores: Float32Array; // 10
}

export function createForwardScratch(model: Model, maxCandidates = 10): ForwardScratch {
    return {
        xc: new Float32Array(model.ctxDim),
        xk: new Float32Array(maxCandidates * model.candDim),
        ctxPre: new Float32Array(model.hidden),
        act: new Float32Array(maxCandidates * model.hidden),
        scores: new Float32Array(maxCandidates),
    };
}

// Golden-reference forward pass. For int8 models, matrix rows accumulate
// sum(q_i * x_i) in f32 and multiply by the row scale afterwards; embedding
// elements are q_i * rowScale. This is the exact operation order documented for
// the future Blood implementation.
export function forwardScores(
    model: Model,
    tables: CandidateFeatureTables,
    input: ExampleInput,
    scratch: ForwardScratch = createForwardScratch(model),
): Float32Array {
    const D = model.dim;
    const H = model.hidden;
    const cdim = model.ctxDim;
    const kdim = model.candDim;
    const xc = scratch.xc;
    const xk = scratch.xk;
    const ctxPre = scratch.ctxPre;
    const act = scratch.act;
    const scores = scratch.scores;
    const n = input.n;

    if (model.quantized) {
        const qCtx = model.ctxEmbQ!;
        const sCtx = model.ctxEmbScale!;
        const row1 = input.ctx1 * D;
        const sc1 = sCtx[input.ctx1];
        for (let d = 0; d < D; d++) xc[d] = qCtx[row1 + d] * sc1;
        if (input.bigram) {
            for (let d = 0; d < D; d++) xc[D + d] = 0;
        } else {
            const row2 = input.ctx2 * D;
            const sc2 = sCtx[input.ctx2];
            for (let d = 0; d < D; d++) xc[D + d] = qCtx[row2 + d] * sc2;
        }
    } else {
        const fCtx = model.ctxEmbF!;
        const row1 = input.ctx1 * D;
        for (let d = 0; d < D; d++) xc[d] = fCtx[row1 + d];
        if (input.bigram) {
            for (let d = 0; d < D; d++) xc[D + d] = 0;
        } else {
            const row2 = input.ctx2 * D;
            for (let d = 0; d < D; d++) xc[D + d] = fCtx[row2 + d];
        }
    }
    xc[2 * D] = input.bigram ? 1 : 0;
    xc[2 * D + 1] = input.triHit ? 1 : 0;
    xc[2 * D + 2] = input.backoff ? 1 : 0;
    xc[2 * D + 3] = n / 10;

    if (model.quantized) {
        const wcQ = model.wcQ!;
        const wcS = model.wcScale!;
        for (let h = 0; h < H; h++) {
            let sum = 0;
            const base = h * cdim;
            for (let j = 0; j < cdim; j++) sum += wcQ[base + j] * xc[j];
            ctxPre[h] = model.b1[h] + sum * wcS[h];
        }
    } else {
        const wcF = model.wcF!;
        for (let h = 0; h < H; h++) {
            let sum = 0;
            const base = h * cdim;
            for (let j = 0; j < cdim; j++) sum += wcF[base + j] * xc[j];
            ctxPre[h] = model.b1[h] + sum;
        }
    }

    const qCand = model.quantized ? model.candEmbQ! : null;
    const sCand = model.quantized ? model.candEmbScale! : null;
    const fCand = model.candEmbF;
    const wkQ = model.quantized ? model.wkQ! : null;
    const wkS = model.quantized ? model.wkScale! : null;
    const wkF = model.wkF;
    const w2Q = model.quantized ? model.w2Q! : null;
    const w2S = model.quantized ? model.w2Scale![0] : 1;
    const w2F = model.w2F;

    for (let c = 0; c < n; c++) {
        const cid = input.cids[c];
        const xbase = c * kdim;
        if (model.quantized) {
            const row = cid * D;
            const sc = sCand![cid];
            for (let d = 0; d < D; d++) xk[xbase + d] = qCand![row + d] * sc;
        } else {
            const row = cid * D;
            for (let d = 0; d < D; d++) xk[xbase + d] = fCand![row + d];
        }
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
        xk[xbase + D + 4] = tables.freqNorm[cid];
        xk[xbase + D + 5] = tables.lenNorm[cid];
        xk[xbase + D + 6] = dot1 * invSqrtD;
        xk[xbase + D + 7] = input.bigram ? 0 : dot2 * invSqrtD;

        const abase = c * H;
        if (model.quantized) {
            for (let h = 0; h < H; h++) {
                let sum = 0;
                const base = h * kdim;
                for (let j = 0; j < kdim; j++) sum += wkQ![base + j] * xk[xbase + j];
                const pre = ctxPre[h] + sum * wkS![h];
                act[abase + h] = Math.tanh(pre);
            }
            let s = 0;
            for (let h = 0; h < H; h++) s += w2Q![h] * act[abase + h];
            scores[c] = model.b2 + s * w2S;
        } else {
            for (let h = 0; h < H; h++) {
                let sum = 0;
                const base = h * kdim;
                for (let j = 0; j < kdim; j++) sum += wkF![base + j] * xk[xbase + j];
                act[abase + h] = Math.tanh(ctxPre[h] + sum);
            }
            let s = 0;
            for (let h = 0; h < H; h++) s += w2F![h] * act[abase + h];
            scores[c] = model.b2 + s;
        }
    }
    return scores;
}

// Stable reordering: score desc, original rank asc on ties.
export function rerankOrder(scores: Float32Array, n: number): number[] {
    const order: number[] = [];
    for (let i = 0; i < n; i++) order.push(i);
    order.sort((a, b) => {
        const diff = scores[b] - scores[a];
        if (diff !== 0) return diff;
        return a - b;
    });
    return order;
}

export function softmaxInto(scores: Float32Array, n: number, out: Float32Array): void {
    let max = scores[0];
    for (let i = 1; i < n; i++) if (scores[i] > max) max = scores[i];
    let sum = 0;
    for (let i = 0; i < n; i++) {
        const e = Math.exp(scores[i] - max);
        out[i] = e;
        sum += e;
    }
    for (let i = 0; i < n; i++) out[i] /= sum;
}

class ByteWriter {
    private chunks: Uint8Array[] = [];
    private length = 0;

    u8(value: number): void {
        this.chunks.push(new Uint8Array([value & 0xff]));
        this.length += 1;
    }

    u32(value: number): void {
        const buf = new ArrayBuffer(4);
        new DataView(buf).setUint32(0, value >>> 0, true);
        this.chunks.push(new Uint8Array(buf));
        this.length += 4;
    }

    i8(values: Int8Array): void {
        const copy = new Uint8Array(values.length);
        copy.set(new Uint8Array(values.buffer, values.byteOffset, values.byteLength));
        this.chunks.push(copy);
        this.length += copy.length;
    }

    f32Array(values: Float32Array): void {
        const buf = new ArrayBuffer(values.length * 4);
        const view = new DataView(buf);
        for (let i = 0; i < values.length; i++) view.setFloat32(i * 4, values[i], true);
        this.chunks.push(new Uint8Array(buf));
        this.length += buf.byteLength;
    }

    f32(value: number): void {
        this.f32Array(new Float32Array([value]));
    }

    magic(text: string): void {
        const bytes = new TextEncoder().encode(text);
        this.chunks.push(bytes);
        this.length += bytes.length;
    }

    vocab(entries: string[]): void {
        const enc = new TextEncoder();
        for (const entry of entries) {
            const bytes = enc.encode(entry);
            if (bytes.length > 65535) fail("vocab entry too long");
            const buf = new ArrayBuffer(2);
            new DataView(buf).setUint16(0, bytes.length, true);
            this.chunks.push(new Uint8Array(buf));
            this.chunks.push(bytes);
            this.length += 2 + bytes.length;
        }
    }

    finish(): Uint8Array {
        const out = new Uint8Array(this.length);
        let at = 0;
        for (const chunk of this.chunks) {
            out.set(chunk, at);
            at += chunk.length;
        }
        return out;
    }
}

export function serializeModel(model: Model): Uint8Array {
    const w = new ByteWriter();
    w.magic(model.quantized ? MAGIC_INT8 : MAGIC_FLOAT);
    w.u32(MODEL_VERSION);
    w.u32(model.dim);
    w.u32(model.hidden);
    w.u32(model.ctxVocab.length);
    w.u32(model.candVocab.length);
    w.u32(model.ctxDim);
    w.u32(model.candDim);
    w.u32(model.quantized ? 1 : 0);
    w.u32(LIST_FEATURES);
    w.u32(CAND_FEATURES);
    w.u32(0);
    w.vocab(model.ctxVocab);
    w.vocab(model.candVocab);
    if (model.quantized) {
        w.i8(model.ctxEmbQ!);
        w.f32Array(model.ctxEmbScale!);
        w.i8(model.candEmbQ!);
        w.f32Array(model.candEmbScale!);
        w.i8(model.wcQ!);
        w.f32Array(model.wcScale!);
        w.i8(model.wkQ!);
        w.f32Array(model.wkScale!);
        w.f32Array(model.b1);
        w.i8(model.w2Q!);
        w.f32Array(model.w2Scale!);
        w.f32(model.b2);
    } else {
        w.f32Array(model.ctxEmbF!);
        w.f32Array(model.candEmbF!);
        w.f32Array(model.wcF!);
        w.f32Array(model.wkF!);
        w.f32Array(model.b1);
        w.f32Array(model.w2F!);
        w.f32(model.b2);
    }
    return w.finish();
}

class ByteReader {
    private view: DataView;
    private pos = 0;
    private decoder = new TextDecoder();

    constructor(private bytes: Uint8Array) {
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    private ensure(n: number): void {
        if (!Number.isSafeInteger(n) || n < 0 || this.pos + n > this.bytes.length) {
            fail(`truncated model: need ${n} bytes at offset ${this.pos}, size ${this.bytes.length}`);
        }
    }

    remaining(): number {
        return this.bytes.length - this.pos;
    }

    expectMagic(expected: string): void {
        this.ensure(4);
        const got = this.decoder.decode(this.bytes.subarray(this.pos, this.pos + 4));
        if (got !== expected) fail(`bad model magic: expected ${expected}, got ${got}`);
        this.pos += 4;
    }

    u32(): number {
        this.ensure(4);
        const v = this.view.getUint32(this.pos, true);
        this.pos += 4;
        return v;
    }

    i8Array(count: number): Int8Array {
        if (!Number.isSafeInteger(count) || count < 0 || count > MAX_MODEL_BYTES) {
            fail(`invalid int8 array length: ${count}`);
        }
        this.ensure(count);
        const out = new Int8Array(count);
        const src = new Uint8Array(this.bytes.buffer, this.bytes.byteOffset + this.pos, count);
        out.set(new Int8Array(src.buffer, src.byteOffset, src.byteLength));
        this.pos += count;
        return out;
    }

    f32Array(count: number): Float32Array {
        if (!Number.isSafeInteger(count) || count < 0 || count * 4 > MAX_MODEL_BYTES) {
            fail(`invalid f32 array length: ${count}`);
        }
        this.ensure(count * 4);
        const out = new Float32Array(count);
        for (let i = 0; i < count; i++) {
            out[i] = this.view.getFloat32(this.pos, true);
            this.pos += 4;
        }
        return out;
    }

    f32(): number {
        this.ensure(4);
        const v = this.view.getFloat32(this.pos, true);
        this.pos += 4;
        return v;
    }

    vocab(count: number): string[] {
        if (!Number.isSafeInteger(count) || count < 0 || count > MAX_MODEL_VOCAB) {
            fail(`invalid vocab size: ${count}`);
        }
        const out: string[] = [];
        for (let i = 0; i < count; i++) {
            this.ensure(2);
            const len = this.view.getUint16(this.pos, true);
            this.pos += 2;
            this.ensure(len);
            out.push(this.decoder.decode(this.bytes.subarray(this.pos, this.pos + len)));
            this.pos += len;
        }
        return out;
    }

    done(): number {
        return this.pos;
    }

    total(): number {
        return this.bytes.length;
    }
}

function validateVocabTable(name: string, vocab: string[]): void {
    if (vocab.length === 0 || vocab[0] !== "") fail(`invalid ${name} vocab: index 0 must be the empty UNK entry`);
    const seen = new Set<string>();
    for (let i = 0; i < vocab.length; i++) {
        const entry = vocab[i];
        if (i > 0 && entry.length === 0) fail(`invalid ${name} vocab: empty entry at index ${i}`);
        if (seen.has(entry)) fail(`invalid ${name} vocab: duplicate entry at index ${i}`);
        seen.add(entry);
    }
}

export function deserializeModel(bytes: Uint8Array): Model {
    if (bytes.length > MAX_MODEL_BYTES) {
        fail(`model file too large: ${bytes.length} bytes (max ${MAX_MODEL_BYTES})`);
    }
    if (bytes.length < MODEL_HEADER_BYTES) {
        fail(`truncated model: ${bytes.length} bytes < header ${MODEL_HEADER_BYTES}`);
    }
    const r = new ByteReader(bytes);
    const magic = new TextDecoder().decode(bytes.subarray(0, 4));
    if (magic !== MAGIC_INT8 && magic !== MAGIC_FLOAT) fail(`bad model magic: ${magic}`);
    r.expectMagic(magic);
    const quantized = magic === MAGIC_INT8;
    const version = r.u32();
    if (version !== MODEL_VERSION) fail(`unsupported model version: ${version}`);
    const dim = r.u32();
    const hidden = r.u32();
    const ctxRows = r.u32();
    const candRows = r.u32();
    const cdim = r.u32();
    const kdim = r.u32();
    const qFlag = r.u32();
    const listFeatures = r.u32();
    const candFeatures = r.u32();
    const reserved = r.u32();
    if (dim < 1 || dim > MAX_MODEL_DIM) fail(`invalid model dim: ${dim} (max ${MAX_MODEL_DIM})`);
    if (hidden < 1 || hidden > MAX_MODEL_HIDDEN) fail(`invalid model hidden: ${hidden} (max ${MAX_MODEL_HIDDEN})`);
    if (ctxRows < 1 || ctxRows > MAX_MODEL_VOCAB) fail(`invalid ctx vocab size: ${ctxRows} (max ${MAX_MODEL_VOCAB})`);
    if (candRows < 1 || candRows > MAX_MODEL_VOCAB) fail(`invalid cand vocab size: ${candRows} (max ${MAX_MODEL_VOCAB})`);
    if (qFlag !== (quantized ? 1 : 0)) fail("model quantized flag disagrees with magic");
    if (listFeatures !== LIST_FEATURES || candFeatures !== CAND_FEATURES) fail("unexpected feature widths");
    if (cdim !== ctxDim(dim) || kdim !== candDim(dim)) fail("unexpected vector widths");
    if (reserved !== 0) fail(`unexpected reserved header field: ${reserved}`);
    const ctxVocab = r.vocab(ctxRows);
    const candVocab = r.vocab(candRows);
    validateVocabTable("ctx", ctxVocab);
    validateVocabTable("cand", candVocab);
    const expectedPayload = quantized
        ? ctxRows * dim +
          ctxRows * 4 +
          candRows * dim +
          candRows * 4 +
          hidden * cdim +
          hidden * 4 +
          hidden * kdim +
          hidden * 4 +
          hidden * 4 +
          hidden +
          4 +
          4
        : (ctxRows * dim + candRows * dim + hidden * cdim + hidden * kdim + hidden + hidden) * 4 + 4;
    if (r.remaining() !== expectedPayload) {
        fail(`model payload size mismatch: remaining ${r.remaining()} bytes, expected ${expectedPayload}`);
    }
    const ctxIndex = new Map<string, number>();
    const candIndex = new Map<string, number>();
    for (let i = 0; i < ctxVocab.length; i++) ctxIndex.set(ctxVocab[i], i);
    for (let i = 0; i < candVocab.length; i++) candIndex.set(candVocab[i], i);
    if (quantized) {
        const ctxEmbQ = r.i8Array(ctxRows * dim);
        const ctxEmbScale = r.f32Array(ctxRows);
        const candEmbQ = r.i8Array(candRows * dim);
        const candEmbScale = r.f32Array(candRows);
        const wcQ = r.i8Array(hidden * cdim);
        const wcScale = r.f32Array(hidden);
        const wkQ = r.i8Array(hidden * kdim);
        const wkScale = r.f32Array(hidden);
        const b1 = r.f32Array(hidden);
        const w2Q = r.i8Array(hidden);
        const w2Scale = r.f32Array(1);
        const b2 = r.f32();
        if (r.done() !== r.total()) fail(`trailing bytes in model: ${r.total() - r.done()}`);
        return {
            quantized: true,
            dim,
            hidden,
            ctxDim: cdim,
            candDim: kdim,
            ctxVocab,
            candVocab,
            ctxIndex,
            candIndex,
            ctxEmbF: null,
            candEmbF: null,
            wcF: null,
            wkF: null,
            w2F: null,
            ctxEmbQ,
            ctxEmbScale,
            candEmbQ,
            candEmbScale,
            wcQ,
            wcScale,
            wkQ,
            wkScale,
            w2Q,
            w2Scale,
            b1,
            b2,
        };
    }
    const ctxEmbF = r.f32Array(ctxRows * dim);
    const candEmbF = r.f32Array(candRows * dim);
    const wcF = r.f32Array(hidden * cdim);
    const wkF = r.f32Array(hidden * kdim);
    const b1 = r.f32Array(hidden);
    const w2F = r.f32Array(hidden);
    const b2 = r.f32();
    if (r.done() !== r.total()) fail(`trailing bytes in model: ${r.total() - r.done()}`);
    return {
        quantized: false,
        dim,
        hidden,
        ctxDim: cdim,
        candDim: kdim,
        ctxVocab,
        candVocab,
        ctxIndex,
        candIndex,
        ctxEmbF,
        candEmbF,
        wcF,
        wkF,
        w2F,
        ctxEmbQ: null,
        ctxEmbScale: null,
        candEmbQ: null,
        candEmbScale: null,
        wcQ: null,
        wcScale: null,
        wkQ: null,
        wkScale: null,
        w2Q: null,
        w2Scale: null,
        b1,
        b2,
    };
}

export function loadModelFile(path: string): { model: Model; bytes: Uint8Array; sha256: string; size: number } {
    const fileSize = statSync(path).size;
    if (fileSize > MAX_MODEL_BYTES) {
        fail(`model file too large: ${fileSize} bytes (max ${MAX_MODEL_BYTES})`);
    }
    const bytes = new Uint8Array(readFileSync(path));
    const model = deserializeModel(bytes);
    return { model, bytes, sha256: sha256Bytes(bytes), size: bytes.length };
}

export interface MetricCounts {
    pairs: number;
    top1: number;
    top3: number;
    recall5: number;
    recall10: number;
    mrrSum: number;
}

export function emptyMetricCounts(): MetricCounts {
    return { pairs: 0, top1: 0, top3: 0, recall5: 0, recall10: 0, mrrSum: 0 };
}

function recordRank(acc: MetricCounts, rank: number): void {
    acc.pairs += 1;
    if (rank <= 0) return;
    acc.mrrSum += 1 / rank;
    if (rank <= 1) acc.top1 += 1;
    if (rank <= 3) acc.top3 += 1;
    if (rank <= 5) acc.recall5 += 1;
    if (rank <= 10) acc.recall10 += 1;
}

// Counts the pair in `acc` even when the target is not in the candidate list.
export function recordMetric(acc: MetricCounts, cands: string[], target: string): number {
    const idx = cands.indexOf(target);
    recordRank(acc, idx < 0 ? 0 : idx + 1);
    return idx;
}

// Counts only pairs whose target is present in the candidate list (rerankable set).
export function recordFoundMetric(acc: MetricCounts, cands: string[], target: string): number {
    const idx = cands.indexOf(target);
    if (idx < 0) return -1;
    recordRank(acc, idx + 1);
    return idx;
}

export function metricBlock(acc: MetricCounts): {
    pairs: number;
    top1: number;
    top3: number;
    recall_at_5: number;
    recall_at_10: number;
    mrr: number;
    hits_top1: number;
    hits_top3: number;
    hits_recall_at_5: number;
    hits_recall_at_10: number;
} {
    const den = acc.pairs;
    const pct = (n: number): number => (den === 0 ? 0 : (n / den) * 100);
    return {
        pairs: den,
        top1: pct(acc.top1),
        top3: pct(acc.top3),
        recall_at_5: pct(acc.recall5),
        recall_at_10: pct(acc.recall10),
        mrr: den === 0 ? 0 : acc.mrrSum / den,
        hits_top1: acc.top1,
        hits_top3: acc.top3,
        hits_recall_at_5: acc.recall5,
        hits_recall_at_10: acc.recall10,
    };
}
