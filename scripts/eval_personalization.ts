// Offline deterministic evaluation of local-learning personalization over the C ABI.
//
// The versioned heldout TSV is split by a pure hash of `(id, sentence)` into a
// simulated history stream and an evaluation stream (disjoint normalized sentences).
// The history is fed to a personalized engine following the app's LearningPolicy:
// for every token `i >= 1` a bigram row `("", t[i-1], t[i], 1)` and, when
// `i >= 2`, a trigram row `(t[i-2], t[i-1], t[i], 1)`. Evaluation measures the same
// bigram/trigram next-word units as `eval_nextword.ts` for three arms:
//
//   clean                  fresh engine, no history
//   personalized           engine with the history learned, personalization enabled
//   disabled_after_history the same engine with `set_personalization(0)` (must equal clean)
//
// Usage (from teclado_blood_core/):
//   bun scripts/eval_personalization.ts --pack <dir> --heldout <tsv> \
//     --lib <libteclado_blood_host.so> --lang <es|en|ru> --label <name> --out <dir> \
//     [--history-permille 1..999]
//
// Outputs `metrics.json` and `report.md`; no timestamps or host paths, so two runs
// with the same inputs produce byte-identical files.

import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
    fail,
    feedHistoryLearn,
    makeTokenizer,
    parseHeldoutSentences,
    sha256Bytes,
    sha256Hex,
    splitHeldout,
    type FeedStats,
    type RulesJson,
} from "./eval_personalization_lib";

const MAX_OUT_BYTES = 1 << 20;
const INITIAL_OUT_BYTES = 65_536;
const KS = [1, 3, 5, 10] as const;
const LANGS = new Set(["es", "en", "ru"]);
const DEFAULT_HISTORY_PERMILLE = 500;

interface Options {
    pack: string;
    heldout: string;
    lib: string;
    lang: string;
    label: string;
    outDir: string;
    historyPermille: number;
}

function parseArgs(): Options {
    const args = Bun.argv.slice(2);
    const values: Record<string, string> = {};
    const allowed = new Set(["pack", "heldout", "lib", "lang", "label", "out", "history-permille"]);
    for (let i = 0; i < args.length; i += 2) {
        const key = args[i];
        if (!key || !key.startsWith("--")) fail(`unexpected argument: ${key ?? "(none)"}`);
        const name = key.slice(2);
        if (!allowed.has(name)) fail(`unknown option: ${key}`);
        const value = args[i + 1];
        if (value === undefined || value.startsWith("--")) fail(`missing value for ${key}`);
        values[name] = value;
    }
    for (const required of ["pack", "heldout", "lib", "lang", "label", "out"]) {
        if (!values[required]) fail(`missing --${required}`);
    }
    if (!LANGS.has(values.lang!)) fail(`unknown --lang: ${values.lang} (expected es, en or ru)`);
    let historyPermille = DEFAULT_HISTORY_PERMILLE;
    if (values["history-permille"] !== undefined) {
        const raw = values["history-permille"]!;
        if (!/^\d+$/.test(raw)) fail("--history-permille must be an integer in 1..999");
        historyPermille = Number.parseInt(raw, 10);
        if (historyPermille < 1 || historyPermille > 999) fail("--history-permille must be in 1..999");
    }
    return {
        pack: values.pack!,
        heldout: values.heldout!,
        lib: values.lib!,
        lang: values.lang!,
        label: values.label!,
        outDir: values.out!,
        historyPermille,
    };
}

interface Acc {
    pairs: number;
    empty: number;
    errors: number;
    hits: Record<string, number>;
    mrrSum: number;
    condPairs: number;
    condHits: Record<string, number>;
    condMrrSum: number;
    top1s: string[];
}

function newAcc(): Acc {
    const hits: Record<string, number> = {};
    const condHits: Record<string, number> = {};
    for (const k of KS) {
        hits[String(k)] = 0;
        condHits[String(k)] = 0;
    }
    return {
        pairs: 0,
        empty: 0,
        errors: 0,
        hits,
        mrrSum: 0,
        condPairs: 0,
        condHits,
        condMrrSum: 0,
        top1s: [],
    };
}

function pct(num: number, den: number): number {
    return den === 0 ? 0 : (num / den) * 100;
}

function metricBlock(acc: Acc, cond: boolean): Record<string, number> {
    const den = cond ? acc.condPairs : acc.pairs;
    const hits = cond ? acc.condHits : acc.hits;
    const mrrSum = cond ? acc.condMrrSum : acc.mrrSum;
    return {
        pairs: den,
        top1: pct(hits["1"]!, den),
        top3: pct(hits["3"]!, den),
        recall_at_5: pct(hits["5"]!, den),
        recall_at_10: pct(hits["10"]!, den),
        mrr: den === 0 ? 0 : mrrSum / den,
    };
}

function modeReport(acc: Acc): Record<string, unknown> {
    return {
        ...metricBlock(acc, false),
        empty_pairs: acc.empty,
        empty_rate_pct: pct(acc.empty, acc.pairs),
        error_pairs: acc.errors,
        conditional_on_candidates: metricBlock(acc, true),
    };
}

function combineAccs(accs: Acc[]): Acc {
    const out = newAcc();
    for (const acc of accs) {
        out.pairs += acc.pairs;
        out.empty += acc.empty;
        out.errors += acc.errors;
        out.mrrSum += acc.mrrSum;
        out.condPairs += acc.condPairs;
        out.condMrrSum += acc.condMrrSum;
        for (const k of KS) {
            out.hits[String(k)]! += acc.hits[String(k)]!;
            out.condHits[String(k)]! += acc.condHits[String(k)]!;
        }
        for (const t of acc.top1s) out.top1s.push(t);
    }
    return out;
}

interface ArmAccs {
    bigram: Acc;
    trigram: Acc;
}

function main(): void {
    const opts = parseArgs();
    const packAbs = resolve(opts.pack);
    const rulesPath = join(packAbs, "rules.json");
    const manifestPath = join(packAbs, "manifest.json");
    const lexiconPath = join(packAbs, "lexicon.txt");
    const ngramsPath = join(packAbs, "ngrams.txt");
    for (const path of [rulesPath, manifestPath, lexiconPath, ngramsPath, opts.heldout, opts.lib]) {
        if (!existsSync(path)) fail(`missing file: ${path}`);
    }
    const rulesText = readFileSync(rulesPath, "utf8");
    const rules = JSON.parse(rulesText) as RulesJson;
    const wordChars = new Set(Array.from(rules.word_chars.toLowerCase()));
    const tokenize = makeTokenizer(wordChars, opts.lang === "en");
    const manifestText = readFileSync(manifestPath, "utf8");
    let manifestId = "";
    let manifestVersion = "";
    try {
        const parsed = JSON.parse(manifestText) as { id?: string; version?: string };
        manifestId = parsed.id ?? "";
        manifestVersion = parsed.version ?? "";
    } catch {
        fail("manifest.json is not valid JSON");
    }

    const heldoutText = readFileSync(opts.heldout, "utf8");
    const sentences = parseHeldoutSentences(heldoutText, tokenize);
    if (sentences.length === 0) fail("no heldout sentences with at least two tokens");
    const split = splitHeldout(sentences, opts.historyPermille);
    const evaluation = split.evaluation;
    if (evaluation.length === 0) fail("evaluation stream is empty; lower --history-permille");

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
        teclado_blood_learn: {
            args: [
                FFIType.u64,
                FFIType.ptr,
                FFIType.u64,
                FFIType.ptr,
                FFIType.u64,
                FFIType.ptr,
                FFIType.u64,
                FFIType.u32,
            ],
            returns: FFIType.i64,
        },
        teclado_blood_set_personalization: {
            args: [FFIType.u64, FFIType.u32],
            returns: FFIType.i64,
        },
        teclado_blood_close: { args: [FFIType.u64], returns: FFIType.void },
    });
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const dirBytes = encoder.encode(packAbs);
    const enterRc = lib.symbols.blood_thread_enter();
    if (enterRc !== 0) fail(`blood_thread_enter returned ${enterRc}`);

    function openEngine(): bigint {
        const handleBuf = new BigUint64Array(1);
        const rc = lib.symbols.teclado_blood_init(ptr(dirBytes), BigInt(dirBytes.length), ptr(handleBuf));
        if (rc !== 0n) {
            const msg = lib.symbols.blood_last_trap_msg();
            fail(`teclado_blood_init failed rc=${rc} trap=${lib.symbols.blood_last_trap_code()} msg=${msg ?? ""}`);
        }
        return handleBuf[0]!;
    }

    const emptyBuf = new Uint8Array(1);
    let outBuf = new Uint8Array(INITIAL_OUT_BYTES);

    function query(handle: bigint, prevText: string, curText: string): { candidates: string[]; error: boolean } {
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
    }

    function encodeToken(token: string): Uint8Array {
        return encoder.encode(token);
    }

    function makeLearn(handle: bigint) {
        return (prev2: string, prev1: string, next: string, delta: number): number => {
            const p2 = encodeToken(prev2);
            const p1 = encodeToken(prev1);
            const nx = encodeToken(next);
            const rc = lib.symbols.teclado_blood_learn(
                handle,
                p2.length > 0 ? ptr(p2) : ptr(emptyBuf),
                BigInt(p2.length),
                ptr(p1),
                BigInt(p1.length),
                ptr(nx),
                BigInt(nx.length),
                delta,
            );
            return Number(rc);
        };
    }

    function evaluateArm(handle: bigint): ArmAccs {
        const arm: ArmAccs = { bigram: newAcc(), trigram: newAcc() };
        const record = (acc: Acc, result: { candidates: string[]; error: boolean }, target: string): void => {
            acc.pairs += 1;
            if (result.error) {
                acc.errors += 1;
                acc.top1s.push("");
                return;
            }
            const cands = result.candidates;
            if (cands.length === 0) {
                acc.empty += 1;
                acc.top1s.push("");
                return;
            }
            acc.top1s.push(cands[0]!);
            acc.condPairs += 1;
            const idx = cands.indexOf(target);
            if (idx >= 0) {
                const rank = idx + 1;
                acc.mrrSum += 1 / rank;
                acc.condMrrSum += 1 / rank;
                for (const k of KS) {
                    if (rank <= k) {
                        acc.hits[String(k)]! += 1;
                        acc.condHits[String(k)]! += 1;
                    }
                }
            }
        };
        for (const sentence of evaluation) {
            const tokens = sentence.tokens;
            const lower = tokens.map((t) => t.toLowerCase());
            for (let i = 1; i < tokens.length; i++) {
                record(arm.bigram, query(handle, tokens[i - 1]!, ""), lower[i]!);
            }
            for (let i = 2; i < tokens.length; i++) {
                record(arm.trigram, query(handle, tokens[i - 2]!, tokens[i - 1]!), lower[i]!);
            }
        }
        return arm;
    }

    // Arm 1: clean engine (no learned rows).
    const cleanHandle = openEngine();
    const clean = evaluateArm(cleanHandle);
    lib.symbols.teclado_blood_close(cleanHandle);

    // Arm 2: personalized engine fed with the history stream.
    const persHandle = openEngine();
    if (lib.symbols.teclado_blood_set_personalization(persHandle, 1) !== 0n) {
        fail("teclado_blood_set_personalization(1) failed");
    }
    // Tokens rejected by the core validation (over 32 scalars / 128 bytes) are
    // counted and skipped; the engine state is exactly what the app can record.
    const feed: FeedStats = feedHistoryLearn(makeLearn(persHandle), split.history);
    const personalized = evaluateArm(persHandle);

    // Arm 3: negative check, same engine with personalization disabled.
    if (lib.symbols.teclado_blood_set_personalization(persHandle, 0) !== 0n) {
        fail("teclado_blood_set_personalization(0) failed");
    }
    const disabled = evaluateArm(persHandle);
    lib.symbols.teclado_blood_close(persHandle);
    lib.symbols.blood_thread_leave();

    const cleanCombined = combineAccs([clean.bigram, clean.trigram]);
    const persCombined = combineAccs([personalized.bigram, personalized.trigram]);
    const disabledCombined = combineAccs([disabled.bigram, disabled.trigram]);

    const armJson = (arm: ArmAccs, combined: Acc): Record<string, unknown> => ({
        bigram: modeReport(arm.bigram),
        trigram: modeReport(arm.trigram),
        combined: modeReport(combined),
    });

    const metricKeys = ["top1", "top3", "recall_at_5", "recall_at_10", "mrr", "empty_rate_pct"] as const;

    function deltaBlock(base: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
        const absolute: Record<string, number> = {};
        const relativePct: Record<string, number | null> = {};
        for (const key of metricKeys) {
            const a = base[key] as number;
            const b = next[key] as number;
            absolute[key] = b - a;
            relativePct[key] = a === 0 ? null : ((b - a) / a) * 100;
        }
        return { absolute, relative_pct: relativePct };
    }

    function top1Changes(a: Acc, b: Acc): Record<string, unknown> {
        if (a.top1s.length !== b.top1s.length) fail("arm pair counts diverge; cannot compare top1");
        let changed = 0;
        for (let i = 0; i < a.top1s.length; i++) {
            if (a.top1s[i] !== b.top1s[i]) changed += 1;
        }
        return {
            pairs: a.top1s.length,
            changed,
            changed_pct: pct(changed, a.top1s.length),
        };
    }

    function sameAccs(a: ArmAccs, b: ArmAccs): boolean {
        const aa = [a.bigram, a.trigram];
        const bb = [b.bigram, b.trigram];
        for (let m = 0; m < 2; m++) {
            const x = aa[m]!;
            const y = bb[m]!;
            if (
                x.pairs !== y.pairs ||
                x.empty !== y.empty ||
                x.errors !== y.errors ||
                x.mrrSum !== y.mrrSum ||
                x.condPairs !== y.condPairs ||
                x.condMrrSum !== y.condMrrSum ||
                x.top1s.length !== y.top1s.length
            ) {
                return false;
            }
            for (const k of KS) {
                if (x.hits[String(k)] !== y.hits[String(k)]) return false;
                if (x.condHits[String(k)] !== y.condHits[String(k)]) return false;
            }
            for (let i = 0; i < x.top1s.length; i++) {
                if (x.top1s[i] !== y.top1s[i]) return false;
            }
        }
        return true;
    }

    const negativeOk = sameAccs(clean, disabled);
    if (!negativeOk) {
        fail("negative check failed: set_personalization(0) with history differs from the clean arm");
    }

    const cleanJson = armJson(clean, cleanCombined);
    const persJson = armJson(personalized, persCombined);
    const disabledJson = armJson(disabled, disabledCombined);

    const report = {
        schema_version: 1,
        label: opts.label,
        language: opts.lang,
        pack: {
            dir: opts.pack,
            id: manifestId,
            version: manifestVersion,
            manifest_sha256: sha256Hex(manifestText),
            rules_sha256: sha256Hex(rulesText),
            lexicon_sha256: sha256Hex(readFileSync(lexiconPath, "utf8")),
            ngrams_sha256: sha256Hex(readFileSync(ngramsPath, "utf8")),
        },
        heldout: {
            file: opts.heldout.split("/").pop() ?? opts.heldout,
            sha256: sha256Hex(heldoutText),
            sentences: sentences.length,
            tokens: sentences.reduce((sum, s) => sum + s.tokens.length, 0),
        },
        split: split.stats,
        feed: {
            ...feed,
            policy: "for i>=1 learn(\"\", t[i-1], t[i], 1); for i>=2 learn(t[i-2], t[i-1], t[i], 1)",
        },
        harness: {
            lib: opts.lib.split("/").pop() ?? opts.lib,
            lib_sha256: sha256Bytes(readFileSync(opts.lib)),
            api: "teclado_blood_next_words",
            matching: "exact lowercase token surface equality",
            units: {
                bigram: "for i>=1: next_words(prev=t[i-1], current=\"\") predicts t[i]",
                trigram: "for i>=2: next_words(prev=t[i-2], current=t[i-1]) predicts t[i]; engine backoff to fold(t[i-1])",
            },
            params: {
                history_permille: opts.historyPermille,
                history_learning_delta: 1,
            },
        },
        arms: {
            clean: cleanJson,
            personalized: persJson,
            disabled_after_history: disabledJson,
        },
        checks: {
            negative_personalization_off_equals_clean: negativeOk,
        },
        deltas: {
            personalized_vs_clean: {
                bigram: deltaBlock(cleanJson.bigram as Record<string, unknown>, persJson.bigram as Record<string, unknown>),
                trigram: deltaBlock(
                    cleanJson.trigram as Record<string, unknown>,
                    persJson.trigram as Record<string, unknown>,
                ),
                combined: deltaBlock(
                    cleanJson.combined as Record<string, unknown>,
                    persJson.combined as Record<string, unknown>,
                ),
            },
            top1_changed: {
                bigram: top1Changes(clean.bigram, personalized.bigram),
                trigram: top1Changes(clean.trigram, personalized.trigram),
                combined: top1Changes(cleanCombined, persCombined),
            },
        },
    };

    mkdirSync(opts.outDir, { recursive: true });
    writeFileSync(join(opts.outDir, "metrics.json"), JSON.stringify(report, null, 2) + "\n", "utf8");

    const md: string[] = [];
    md.push(`# Personalization evaluation: ${opts.label} (${opts.lang})`);
    md.push("");
    md.push(
        `- Pack: ${opts.pack} (${manifestId} ${manifestVersion}); manifest sha256 ${report.pack.manifest_sha256}; lexicon sha256 ${report.pack.lexicon_sha256}; ngrams sha256 ${report.pack.ngrams_sha256}`,
    );
    md.push(`- Heldout: ${report.heldout.file} sha256 ${report.heldout.sha256} (${report.heldout.sentences} sentences, ${report.heldout.tokens} tokens)`);
    md.push(`- Lib: ${report.harness.lib} sha256 ${report.harness.lib_sha256}; api ${report.harness.api}; matching ${report.harness.matching}`);
    md.push(`- Split (history_permille ${opts.historyPermille}): ${split.stats.rule}`);
    md.push(
        `  history ${split.stats.history_sentences} sentences / ${split.stats.history_tokens} tokens sha256 ${split.stats.history_sha256}; evaluation ${split.stats.evaluation_sentences} sentences / ${split.stats.evaluation_tokens} tokens sha256 ${split.stats.evaluation_sha256}; input ${split.stats.input_sentences}, duplicate normalized dropped ${split.stats.duplicate_normalized_dropped}, overlap ${split.stats.overlap_normalized} (disjoint ${split.stats.disjoint})`,
    );
    md.push(
        `- History feed: ${feed.calls} learn calls (${feed.bigram_calls} bigram, ${feed.trigram_calls} trigram), accepted ${feed.accepted}, rejected ${feed.rejected}`,
    );
    md.push("");
    md.push("| Arm | Unit | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty |");
    md.push("| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    const row = (armName: string, unit: string, m: Record<string, unknown>): string =>
        `| ${armName} | ${unit} | ${m.pairs} | ${(m.top1 as number).toFixed(2)} | ${(m.top3 as number).toFixed(2)} | ${(m.recall_at_5 as number).toFixed(2)} | ${(m.recall_at_10 as number).toFixed(2)} | ${(m.mrr as number).toFixed(4)} | ${(m.empty_rate_pct as number).toFixed(2)}% |`;
    for (const [armName, armData] of [
        ["clean", cleanJson],
        ["personalized", persJson],
        ["disabled_after_history", disabledJson],
    ] as Array<[string, Record<string, unknown>]>) {
        for (const unit of ["bigram", "trigram", "combined"]) {
            md.push(row(armName, unit, armData[unit] as Record<string, unknown>));
        }
    }
    md.push("");
    md.push("| Unit | Δ top1 | Δ top3 | Δ recall@5 | Δ recall@10 | Δ MRR | Δ empty | top1 changed |");
    md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const unit of ["bigram", "trigram", "combined"]) {
        const d = (report.deltas.personalized_vs_clean as Record<string, unknown>)[unit] as {
            absolute: Record<string, number>;
        };
        const tc = (report.deltas.top1_changed as Record<string, unknown>)[unit] as {
            changed: number;
            pairs: number;
            changed_pct: number;
        };
        md.push(
            `| ${unit} | ${d.absolute.top1!.toFixed(2)} | ${d.absolute.top3!.toFixed(2)} | ${d.absolute.recall_at_5!.toFixed(2)} | ${d.absolute.recall_at_10!.toFixed(2)} | ${d.absolute.mrr!.toFixed(4)} | ${d.absolute.empty_rate_pct!.toFixed(2)} | ${tc.changed}/${tc.pairs} (${tc.changed_pct.toFixed(2)}%) |`,
        );
    }
    md.push("");
    md.push(`Negative check (set_personalization(0) with history equals clean): ${negativeOk ? "pass" : "FAIL"}.`);
    md.push("");
    md.push("Deltas are personalized minus clean (absolute percentage points; MRR absolute). Numbers are deterministic for fixed inputs.");
    md.push("");
    writeFileSync(join(opts.outDir, "report.md"), md.join("\n"), "utf8");

    for (const unit of ["bigram", "trigram", "combined"]) {
        const c = cleanJson[unit] as Record<string, unknown>;
        const p = persJson[unit] as Record<string, unknown>;
        console.log(
            `${opts.label} ${unit}: clean top1=${(c.top1 as number).toFixed(2)} top3=${(c.top3 as number).toFixed(2)} r@10=${(c.recall_at_10 as number).toFixed(2)} MRR=${(c.mrr as number).toFixed(4)} | personalized top1=${(p.top1 as number).toFixed(2)} top3=${(p.top3 as number).toFixed(2)} r@10=${(p.recall_at_10 as number).toFixed(2)} MRR=${(p.mrr as number).toFixed(4)}`,
        );
    }
    console.log(`negative_check=${negativeOk ? "pass" : "fail"} output=${join(opts.outDir, "metrics.json")}`);
}

try {
    main();
} catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`eval_personalization: ${message}`);
    process.exit(1);
}
