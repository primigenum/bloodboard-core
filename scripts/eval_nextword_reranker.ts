// Heldout evaluation of the B0 next-word re-ranker. Baseline candidate order comes
// from a TypeScript port of Engine.next_words (verified against the host C ABI when
// --lib is passed), and the re-ranked order uses the exact exported int8 forward
// pass; an optional float model shows the quantization delta. Recall@10 and empty
// pairs must stay equal to the baseline because reranking only reorders the top-10.
//
// Metrics are reported for three explicit denominators per mode:
//   all_pairs              : every evaluation pair (empty lists included)
//   nonempty_candidates    : pairs with at least one engine candidate
//   target_in_top_10       : pairs whose target is in the top-10 (rerankable set)
//
// Usage:
//   bun scripts/eval_nextword_reranker.ts --pack <dir> --heldout <heldout.tsv> \
//     --out <dir> [--model reranker-es.bin] [--float-model reranker-es.float.bin] \
//     [--lib libteclado_blood_host.so] [--lang es] [--label name] [--limit N]
import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
    buildCandidateFeatureTables,
    buildInput,
    createForwardScratch,
    emptyMetricCounts,
    engineCandidates,
    fail,
    forwardScores,
    loadModelFile,
    loadPack,
    metricBlock,
    modelParamCount,
    recordFoundMetric,
    recordMetric,
    rerankOrder,
    sha256Bytes,
    sha256Hex,
    type EngineCandidates,
    type MetricCounts,
    type Model,
} from "./nextword_reranker_lib";

const MAX_OUT_BYTES = 1 << 20;
const INITIAL_OUT_BYTES = 65_536;

interface Options {
    pack: string;
    heldout: string;
    out: string;
    model: string | null;
    floatModel: string | null;
    lib: string | null;
    lang: string;
    label: string;
    limit: number;
}

function parseArgs(): Options {
    const args = Bun.argv.slice(2);
    const values: Record<string, string> = {};
    const allowed = new Set(["pack", "heldout", "out", "model", "float-model", "lib", "lang", "label", "limit"]);
    for (let i = 0; i < args.length; i += 2) {
        const key = args[i];
        if (!key || !key.startsWith("--")) fail(`unexpected argument: ${key ?? "(none)"}`);
        const name = key.slice(2);
        if (!allowed.has(name)) fail(`unknown option: ${key}`);
        const value = args[i + 1];
        if (value === undefined) fail(`missing value for ${key}`);
        values[name] = value;
    }
    for (const required of ["pack", "heldout", "out"]) {
        if (!values[required]) fail(`missing --${required}`);
    }
    const limit = values.limit ? Number.parseInt(values.limit, 10) : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(limit) || limit <= 0) fail("--limit must be a positive integer");
    return {
        pack: values.pack,
        heldout: values.heldout,
        out: values.out,
        model: values.model ?? null,
        floatModel: values["float-model"] ?? null,
        lib: values.lib ?? null,
        lang: values.lang ?? "es",
        label: values.label ?? "es",
        limit,
    };
}

interface VariantAcc {
    all: MetricCounts;
    nonempty: MetricCounts;
    found: MetricCounts;
    changedTop1Nonempty: number;
    changedTop1Found: number;
}

function newVariant(): VariantAcc {
    return {
        all: emptyMetricCounts(),
        nonempty: emptyMetricCounts(),
        found: emptyMetricCounts(),
        changedTop1Nonempty: 0,
        changedTop1Found: 0,
    };
}

interface ModelEntry {
    label: "int8" | "float";
    path: string;
    model: Model;
    tables: ReturnType<typeof buildCandidateFeatureTables>;
    scratch: ReturnType<typeof createForwardScratch>;
    sizes: { ctx_rows: number; cand_rows: number; params: number };
    file: { name: string; size: number; sha256: string; format: string };
}

function readHeldout(
    path: string,
    limit: number,
    tokenize: (sentence: string) => string[],
): { text: string; sentences: Array<{ id: string; tokens: string[] }> } {
    const text = readFileSync(path, "utf8");
    const sentences: Array<{ id: string; tokens: string[] }> = [];
    for (const rawLine of text.split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0) continue;
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const sentence = parts.slice(2).join("\t");
        const tokens = tokenize(sentence);
        if (tokens.length < 2) continue;
        sentences.push({ id: parts[0], tokens });
        if (sentences.length >= limit) break;
    }
    if (sentences.length === 0) fail("no heldout sentences with at least two tokens");
    return { text, sentences };
}

interface FfiParity {
    enabled: boolean;
    api: string;
    lib_file: string | null;
    lib_sha256: string | null;
    queries_checked: number;
    unique_queries: number;
    mismatches: number;
    errors: number;
    samples: Array<{ prev: string; cur: string; ffi: string[]; ts: string[] }>;
}

function main(): void {
    const opts = parseArgs();
    const packDir = opts.pack;
    const paths = [join(packDir, "rules.json"), join(packDir, "lexicon.txt"), join(packDir, "ngrams.txt"), opts.heldout];
    if (opts.model) paths.push(opts.model);
    if (opts.floatModel) paths.push(opts.floatModel);
    if (opts.lib) paths.push(opts.lib);
    for (const path of paths) {
        if (!existsSync(path)) fail(`missing file: ${path}`);
    }
    const pack = loadPack(packDir);
    const held = readHeldout(opts.heldout, opts.limit, pack.tokenize);

    const models: ModelEntry[] = [];
    if (opts.model) {
        const loaded = loadModelFile(opts.model);
        if (!loaded.model.quantized) fail(`--model must be an int8 model: ${opts.model}`);
        models.push({
            label: "int8",
            path: opts.model,
            model: loaded.model,
            tables: buildCandidateFeatureTables(pack, loaded.model.candVocab),
            scratch: createForwardScratch(loaded.model),
            sizes: {
                ctx_rows: loaded.model.ctxVocab.length,
                cand_rows: loaded.model.candVocab.length,
                params: modelParamCount(loaded.model),
            },
            file: { name: basename(opts.model), size: loaded.size, sha256: loaded.sha256, format: "int8_rowwise" },
        });
    }
    if (opts.floatModel) {
        const loaded = loadModelFile(opts.floatModel);
        if (loaded.model.quantized) fail(`--float-model must be a float model: ${opts.floatModel}`);
        models.push({
            label: "float",
            path: opts.floatModel,
            model: loaded.model,
            tables: buildCandidateFeatureTables(pack, loaded.model.candVocab),
            scratch: createForwardScratch(loaded.model),
            sizes: {
                ctx_rows: loaded.model.ctxVocab.length,
                cand_rows: loaded.model.candVocab.length,
                params: modelParamCount(loaded.model),
            },
            file: { name: basename(opts.floatModel), size: loaded.size, sha256: loaded.sha256, format: "float32" },
        });
    }

    // Optional C ABI parity check of the TS candidate port.
    const parity: FfiParity = {
        enabled: opts.lib !== null,
        api: "teclado_blood_next_words",
        lib_file: opts.lib ? basename(opts.lib) : null,
        lib_sha256: opts.lib ? sha256Bytes(new Uint8Array(readFileSync(opts.lib))) : null,
        queries_checked: 0,
        unique_queries: 0,
        mismatches: 0,
        errors: 0,
        samples: [],
    };
    let queryFfi: ((prev: string, cur: string) => { candidates: string[]; error: boolean }) | null = null;
    let closeFfi: (() => void) | null = null;
    if (opts.lib) {
        const lib = dlopen(opts.lib, {
            blood_thread_enter: { args: [], returns: FFIType.i32 },
            blood_thread_leave: { args: [], returns: FFIType.void },
            blood_last_trap_code: { args: [], returns: FFIType.i32 },
            blood_last_trap_msg: { args: [], returns: FFIType.cstring },
            teclado_blood_init: { args: [FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i64 },
            teclado_blood_next_words: {
                args: [
                    FFIType.u64,
                    FFIType.ptr,
                    FFIType.u64,
                    FFIType.ptr,
                    FFIType.u64,
                    FFIType.ptr,
                    FFIType.u64,
                ],
                returns: FFIType.i64,
            },
            teclado_blood_close: { args: [FFIType.u64], returns: FFIType.void },
        });
        const encoder = new TextEncoder();
        const decoder = new TextDecoder();
        const dirBytes = encoder.encode(packDir);
        const handleBuf = new BigUint64Array(1);
        const enterRc = lib.symbols.blood_thread_enter();
        if (enterRc !== 0) fail(`blood_thread_enter returned ${enterRc}`);
        const initRc = lib.symbols.teclado_blood_init(ptr(dirBytes), BigInt(dirBytes.length), ptr(handleBuf));
        if (initRc !== 0n) {
            const msg = lib.symbols.blood_last_trap_msg();
            fail(`teclado_blood_init failed rc=${initRc} msg=${msg ?? ""}`);
        }
        const handle = handleBuf[0];
        const emptyBuf = new Uint8Array(1);
        let outBuf = new Uint8Array(INITIAL_OUT_BYTES);
        queryFfi = (prevText: string, curText: string) => {
            const prevBytes = encoder.encode(prevText);
            const curBytes = curText.length > 0 ? encoder.encode(curText) : null;
            for (;;) {
                const rc = lib.symbols.teclado_blood_next_words(
                    handle,
                    ptr(prevBytes),
                    BigInt(prevBytes.length),
                    curBytes ? ptr(curBytes) : ptr(emptyBuf),
                    BigInt(curBytes ? curBytes.length : 0),
                    ptr(outBuf),
                    BigInt(outBuf.length),
                );
                if (rc === -2n) {
                    if (outBuf.length >= MAX_OUT_BYTES) fail(`next_words output exceeds ${MAX_OUT_BYTES} bytes`);
                    outBuf = new Uint8Array(outBuf.length * 2);
                    continue;
                }
                if (rc === 0n) return { candidates: [], error: false };
                if (rc < 0n) return { candidates: [], error: true };
                const text = decoder.decode(outBuf.subarray(0, Number(rc)));
                const candidates: string[] = [];
                for (const line of text.split("\n")) {
                    if (!line) continue;
                    const fields = line.split("\t");
                    if (fields.length !== 2) fail("bad next_words wire line");
                    const origin = fields[1]!;
                    if (origin !== "p" && origin !== "u" && origin !== "l") fail("bad next_words origin");
                    candidates.push(fields[0]!);
                }
                return { candidates, error: false };
            }
        };
        closeFfi = () => {
            lib.symbols.teclado_blood_close(handle);
            lib.symbols.blood_thread_leave();
        };
    }
    const ffiCache = new Map<string, string[]>();

    function checkParity(prev: string, cur: string, cands: EngineCandidates | null): void {
        if (!queryFfi) return;
        const ts = cands ? cands.nexts : [];
        parity.queries_checked += 1;
        const key = `${prev}\t${cur}`;
        let ffiCands = ffiCache.get(key);
        if (ffiCands === undefined) {
            const res = queryFfi(prev, cur);
            parity.unique_queries += 1;
            if (res.error) {
                parity.errors += 1;
                ffiCands = [];
            } else {
                ffiCands = res.candidates;
            }
            ffiCache.set(key, ffiCands);
        }
        let same = ffiCands.length === ts.length;
        if (same) {
            for (let i = 0; i < ts.length; i++) {
                if (ffiCands[i] !== ts[i]) {
                    same = false;
                    break;
                }
            }
        }
        if (!same) {
            parity.mismatches += 1;
            if (parity.samples.length < 5) parity.samples.push({ prev, cur, ffi: ffiCands, ts });
        }
    }

    const modes = ["bigram", "trigram"] as const;
    type ModeName = (typeof modes)[number];
    const baseline: Record<ModeName, VariantAcc> = { bigram: newVariant(), trigram: newVariant() };
    const variantAcc: Record<ModeName, Record<string, VariantAcc>> = {
        bigram: {},
        trigram: {},
    };
    const diagnostics: Record<ModeName, { empty: number; uniqueTargets: Set<string>; candidateTotal: number; noContext: number; triHit: number; backoff: number }> = {
        bigram: { empty: 0, uniqueTargets: new Set<string>(), candidateTotal: 0, noContext: 0, triHit: 0, backoff: 0 },
        trigram: { empty: 0, uniqueTargets: new Set<string>(), candidateTotal: 0, noContext: 0, triHit: 0, backoff: 0 },
    };
    for (const mode of modes) {
        for (const m of models) variantAcc[mode][m.label] = newVariant();
    }

    function recordVariantAll(acc: VariantAcc, cands: string[], target: string): number {
        recordMetric(acc.all, cands, target);
        return recordMetric(acc.nonempty, cands, target);
    }

    function evaluatePair(mode: ModeName, prev2: string, prev1: string, target: string): void {
        const cands = engineCandidates(pack, prev2, prev1, mode);
        if (mode === "bigram") checkParity(prev1, "", cands);
        else checkParity(prev2, prev1, cands);
        const diag = diagnostics[mode];
        diag.uniqueTargets.add(target);
        const base = baseline[mode];
        if (!cands) {
            diag.empty += 1;
            if (mode === "trigram") diag.noContext += 1;
            recordMetric(base.all, [], target);
            for (const m of models) recordMetric(variantAcc[mode][m.label].all, [], target);
            return;
        }
        if (mode === "trigram") {
            if (cands.triHit) diag.triHit += 1;
            else if (cands.backoff) diag.backoff += 1;
        }
        diag.candidateTotal += cands.nexts.length;
        recordVariantAll(base, cands.nexts, target);
        const baseFoundIdx = recordFoundMetric(base.found, cands.nexts, target);
        if (models.length === 0) return;
        for (const m of models) {
            const input = buildInput(pack, { ctx: m.model.ctxVocab, ctxIndex: m.model.ctxIndex, cand: m.model.candVocab, candIndex: m.model.candIndex }, cands);
            const scores = forwardScores(m.model, m.tables, input, m.scratch);
            const order = rerankOrder(scores, cands.nexts.length);
            const reranked = order.map((idx) => cands.nexts[idx]);
            const acc = variantAcc[mode][m.label];
            const changed = reranked[0] !== cands.nexts[0];
            if (changed) acc.changedTop1Nonempty += 1;
            recordVariantAll(acc, reranked, target);
            if (baseFoundIdx >= 0) {
                recordFoundMetric(acc.found, reranked, target);
                if (changed) acc.changedTop1Found += 1;
            }
        }
    }

    for (const sentence of held.sentences) {
        const tokens = sentence.tokens;
        const lower = tokens.map((t) => t.toLowerCase());
        for (let i = 1; i < tokens.length; i++) {
            evaluatePair("bigram", "", tokens[i - 1], lower[i]);
        }
        for (let i = 2; i < tokens.length; i++) {
            evaluatePair("trigram", tokens[i - 2], tokens[i - 1], lower[i]);
        }
    }
    if (closeFfi) closeFfi();

    if (parity.enabled && (parity.mismatches > 0 || parity.errors > 0)) {
        fail(
            `FFI parity failed: queries=${parity.queries_checked} mismatches=${parity.mismatches} errors=${parity.errors} sample=${JSON.stringify(parity.samples[0] ?? null)}`,
        );
    }

    const invariants = {
        all_pairs_count_unchanged: { bigram: true, trigram: true } as Record<ModeName, boolean>,
        all_pairs_recall_at_10_unchanged: { bigram: true, trigram: true } as Record<ModeName, boolean>,
        nonempty_pairs_unchanged: { bigram: true, trigram: true } as Record<ModeName, boolean>,
        found_pairs_unchanged: { bigram: true, trigram: true } as Record<ModeName, boolean>,
        found_recall_at_10_100pct: { bigram: true, trigram: true } as Record<ModeName, boolean>,
    };
    for (const mode of modes) {
        if (baseline[mode].found.recall10 !== baseline[mode].found.pairs) invariants.found_recall_at_10_100pct[mode] = false;
        for (const m of models) {
            const acc = variantAcc[mode][m.label];
            if (acc.all.pairs !== baseline[mode].all.pairs) invariants.all_pairs_count_unchanged[mode] = false;
            if (acc.all.recall10 !== baseline[mode].all.recall10) invariants.all_pairs_recall_at_10_unchanged[mode] = false;
            if (acc.nonempty.pairs !== baseline[mode].nonempty.pairs) invariants.nonempty_pairs_unchanged[mode] = false;
            if (acc.found.pairs !== baseline[mode].found.pairs) invariants.found_pairs_unchanged[mode] = false;
            if (acc.found.recall10 !== acc.found.pairs) invariants.found_recall_at_10_100pct[mode] = false;
        }
    }
    for (const mode of modes) {
        for (const [key, ok] of Object.entries(invariants)) {
            if (!(ok as Record<ModeName, boolean>)[mode]) fail(`invariant ${key} failed for ${mode}`);
        }
    }

    const modeReport: Record<string, unknown> = {};
    for (const mode of modes) {
        const diag = diagnostics[mode];
        const base = baseline[mode];
        const nonEmpty = base.nonempty.pairs;
        const found = base.found.pairs;
        const variants: Record<string, unknown> = {};
        for (const m of models) {
            const acc = variantAcc[mode][m.label];
            variants[m.label] = {
                all_pairs: metricBlock(acc.all),
                nonempty_candidate_lists: metricBlock(acc.nonempty),
                target_in_top_10: metricBlock(acc.found),
                changed_top1_nonempty_pairs: acc.changedTop1Nonempty,
                changed_top1_found_pairs: acc.changedTop1Found,
            };
        }
        modeReport[mode] = {
            pairs: base.all.pairs,
            empty_pairs: diag.empty,
            empty_rate_pct: base.all.pairs === 0 ? 0 : (diag.empty / base.all.pairs) * 100,
            nonempty_pairs: nonEmpty,
            found_pairs: found,
            not_found_pairs: nonEmpty - found,
            found_rate_pct_of_all: base.all.pairs === 0 ? 0 : (found / base.all.pairs) * 100,
            found_rate_pct_of_nonempty: nonEmpty === 0 ? 0 : (found / nonEmpty) * 100,
            avg_candidates_nonempty: nonEmpty === 0 ? 0 : diag.candidateTotal / nonEmpty,
            unique_targets: diag.uniqueTargets.size,
            trigram_context_hit_pairs: mode === "trigram" ? diag.triHit : 0,
            fallback_pairs: mode === "trigram" ? diag.backoff : 0,
            no_context_pairs: mode === "bigram" ? diag.empty : diag.noContext,
            baseline: {
                all_pairs: metricBlock(base.all),
                nonempty_candidate_lists: metricBlock(base.nonempty),
                target_in_top_10: metricBlock(base.found),
            },
            variants,
        };
    }

    const modelInfo = models.map((m) => ({
        label: m.label,
        format: m.file.format,
        dim: m.model.dim,
        hidden: m.model.hidden,
        ctx_dim: m.model.ctxDim,
        cand_dim: m.model.candDim,
        ctx_vocab: m.sizes.ctx_rows,
        cand_vocab: m.sizes.cand_rows,
        params: m.sizes.params,
        file: { name: m.file.name, size: m.file.size, sha256: m.file.sha256 },
    }));

    const report = {
        schema_version: 1,
        label: opts.label,
        language: opts.lang,
        pack: {
            dir: opts.pack,
            ...pack.counts,
            max_suggestions: pack.maxSuggestions,
            hashes: pack.hashes,
        },
        heldout: {
            file: basename(opts.heldout),
            sha256: sha256Hex(held.text),
            sentences: held.sentences.length,
            tokens: held.sentences.reduce((sum, s) => sum + s.tokens.length, 0),
            truncated_by_limit: opts.limit !== Number.MAX_SAFE_INTEGER,
        },
        models: modelInfo,
        denominators: {
            all_pairs: "every evaluation pair, including empty candidate lists",
            nonempty_candidate_lists: "pairs whose engine candidate list is non-empty (previously labeled conditional_on_candidates)",
            target_in_top_10: "rerankable pairs whose lowercase target appears in the top-10 candidate list (previously missing)",
        },
        verification: {
            ffi_parity: parity,
            invariants,
            candidate_generation: "TS port of Engine.next_words (fold, dedupe max weight, weight desc then text asc, top max_suggestions)",
            matching: "exact lowercase token surface equality",
            forward_pass: "exported model pass in TS (nextword_reranker_lib.forwardScores)",
        },
        modes: modeReport,
    };
    mkdirSync(opts.out, { recursive: true });
    writeFileSync(join(opts.out, "metrics.json"), JSON.stringify(report, null, 2) + "\n", "utf8");

    type Block = ReturnType<typeof metricBlock>;
    type VariantReport = {
        all_pairs: Block;
        nonempty_candidate_lists: Block;
        target_in_top_10: Block;
        changed_top1_nonempty_pairs: number;
        changed_top1_found_pairs: number;
    };
    type ModeReport = {
        pairs: number;
        empty_pairs: number;
        empty_rate_pct: number;
        nonempty_pairs: number;
        found_pairs: number;
        not_found_pairs: number;
        baseline: { all_pairs: Block; nonempty_candidate_lists: Block; target_in_top_10: Block };
        variants: Record<string, VariantReport>;
    };
    const md: string[] = [];
    md.push(`# Next-word re-ranker evaluation: ${opts.label} (${opts.lang})`);
    md.push("");
    md.push(`- Pack: ${opts.pack} (lexicon ${pack.counts.lexicon_words} words, n-grams ${pack.counts.ngram_rows} rows, ${pack.counts.one_word_contexts} one-word and ${pack.counts.two_word_contexts} two-word contexts)`);
    md.push(`- Heldout: ${report.heldout.file} sha256 ${report.heldout.sha256} (${report.heldout.sentences} sentences, ${report.heldout.tokens} tokens)`);
    md.push(`- FFI parity: ${parity.enabled ? `${parity.queries_checked} queries checked (${parity.unique_queries} unique), mismatches ${parity.mismatches}, errors ${parity.errors}` : "not requested"}`);
    md.push("");
    const toBlockRows = (blk: Block): string =>
        `${blk.top1.toFixed(2)} | ${blk.top3.toFixed(2)} | ${blk.recall_at_5.toFixed(2)} | ${blk.recall_at_10.toFixed(2)} | ${blk.mrr.toFixed(4)}`;
    const toBlockRowsHits = (blk: Block): string =>
        `${blk.top1.toFixed(2)} (${blk.hits_top1}) | ${blk.top3.toFixed(2)} (${blk.hits_top3}) | ${blk.recall_at_5.toFixed(2)} (${blk.hits_recall_at_5}) | ${blk.recall_at_10.toFixed(2)} (${blk.hits_recall_at_10}) | ${blk.mrr.toFixed(4)}`;
    for (const mode of modes) {
        const m = modeReport[mode] as ModeReport;
        md.push(`## ${mode}`);
        md.push("");
        md.push(`- Denominators: all pairs ${m.pairs}; non-empty candidate lists ${m.nonempty_pairs}; target in top-10 (rerankable) ${m.found_pairs}; empty ${m.empty_pairs} (${m.empty_rate_pct.toFixed(2)}%); not found in candidates ${m.not_found_pairs}`);
        md.push("");
        md.push(`### All pairs (denominator = ${m.pairs})`);
        md.push("");
        md.push("| Model | top1 | top3 | recall@5 | recall@10 | MRR |");
        md.push("| --- | ---: | ---: | ---: | ---: | ---: |");
        md.push(`| baseline | ${toBlockRows(m.baseline.all_pairs)} |`);
        for (const [label, v] of Object.entries(m.variants)) {
            md.push(`| ${label} | ${toBlockRows(v.all_pairs)} |`);
        }
        md.push("");
        md.push(`### Non-empty candidate lists (denominator = ${m.nonempty_pairs})`);
        md.push("");
        md.push("| Model | top1 (hits) | top3 (hits) | recall@5 (hits) | recall@10 (hits) | MRR |");
        md.push("| --- | ---: | ---: | ---: | ---: | ---: |");
        md.push(`| baseline | ${toBlockRowsHits(m.baseline.nonempty_candidate_lists)} |`);
        for (const [label, v] of Object.entries(m.variants)) {
            md.push(`| ${label} | ${toBlockRowsHits(v.nonempty_candidate_lists)} |`);
        }
        md.push("");
        md.push(`### Target in top-10 / rerankable (denominator = ${m.found_pairs})`);
        md.push("");
        md.push("| Model | top1 (hits) | top3 (hits) | recall@5 (hits) | recall@10 (hits) | MRR |");
        md.push("| --- | ---: | ---: | ---: | ---: | ---: |");
        md.push(`| baseline | ${toBlockRowsHits(m.baseline.target_in_top_10)} |`);
        for (const [label, v] of Object.entries(m.variants)) {
            md.push(`| ${label} | ${toBlockRowsHits(v.target_in_top_10)} |`);
        }
        md.push("");
        for (const [label, v] of Object.entries(m.variants)) {
            const dAll = v.all_pairs.top1 - m.baseline.all_pairs.top1;
            const dAllMrr = v.all_pairs.mrr - m.baseline.all_pairs.mrr;
            const dNe = v.nonempty_candidate_lists.top1 - m.baseline.nonempty_candidate_lists.top1;
            const dNeMrr = v.nonempty_candidate_lists.mrr - m.baseline.nonempty_candidate_lists.mrr;
            const dFound = v.target_in_top_10.top1 - m.baseline.target_in_top_10.top1;
            const dFoundMrr = v.target_in_top_10.mrr - m.baseline.target_in_top_10.mrr;
            md.push(
                `- ${label}: all pairs top1 ${dAll >= 0 ? "+" : ""}${dAll.toFixed(4)} pp / MRR ${dAllMrr >= 0 ? "+" : ""}${dAllMrr.toFixed(5)}; non-empty top1 ${dNe >= 0 ? "+" : ""}${dNe.toFixed(2)} pp / MRR ${dNeMrr >= 0 ? "+" : ""}${dNeMrr.toFixed(4)} (top1 changed ${v.changed_top1_nonempty_pairs}); target-in-top-10 top1 ${dFound >= 0 ? "+" : ""}${dFound.toFixed(4)} pp / MRR ${dFoundMrr >= 0 ? "+" : ""}${dFoundMrr.toFixed(5)} (top1 changed ${v.changed_top1_found_pairs})`,
            );
        }
        md.push("");
    }
    md.push("Recall@10 and empty pairs are invariant because reranking only reorders the top-10 list; target-in-top-10 recall@10 is 100% by definition.");
    md.push("");
    writeFileSync(join(opts.out, "report.md"), md.join("\n"), "utf8");

    for (const mode of modes) {
        const m = modeReport[mode] as ModeReport;
        const b = m.baseline;
        console.log(
            `baseline ${mode}: all pairs=${m.pairs} top1=${b.all_pairs.top1.toFixed(4)} r@10=${b.all_pairs.recall_at_10.toFixed(2)} MRR=${b.all_pairs.mrr.toFixed(4)} | nonempty=${m.nonempty_pairs} top1=${b.nonempty_candidate_lists.top1.toFixed(2)} MRR=${b.nonempty_candidate_lists.mrr.toFixed(4)} | target_in_top10=${m.found_pairs} top1=${b.target_in_top_10.top1.toFixed(4)} MRR=${b.target_in_top_10.mrr.toFixed(4)}`,
        );
        for (const [label, v] of Object.entries(m.variants)) {
            console.log(
                `${label} ${mode}: all pairs top1=${v.all_pairs.top1.toFixed(4)} r@10=${v.all_pairs.recall_at_10.toFixed(2)} MRR=${v.all_pairs.mrr.toFixed(4)} | nonempty top1=${v.nonempty_candidate_lists.top1.toFixed(2)} MRR=${v.nonempty_candidate_lists.mrr.toFixed(4)} | target_in_top10 top1=${v.target_in_top_10.top1.toFixed(4)} MRR=${v.target_in_top_10.mrr.toFixed(4)} | changed_found=${v.changed_top1_found_pairs}`,
            );
        }
    }
    if (parity.enabled) console.log(`ffi parity: queries=${parity.queries_checked} unique=${parity.unique_queries} mismatches=${parity.mismatches} errors=${parity.errors}`);
    console.log(`output: ${join(opts.out, "metrics.json")}`);
}

try {
    main();
} catch (error) {
    console.error(`eval_nextword_reranker: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
