// Next-word evaluation harness over the C ABI (`teclado_blood_next_words`) using
// Bun FFI and a pack directory. Both evaluation units are computed per heldout
// sentence token stream:
//
//   bigram  : context (prev word, current = ""), target = next word
//             (engine one-word context fold(prev) -> next)
//   trigram : context (prev2, prev1), target = next word
//             (engine two-word context fold(prev2) fold(prev1), with backoff to
//              one-word context fold(prev1))
//
// Matching is exact lowercase surface equality between the target token and the
// returned candidate. No randomness and no timestamps: outputs are deterministic.
//
// Usage (from teclado_blood_core/):
//   bun scripts/eval_nextword.ts --pack <pack_dir> --heldout <heldout.tsv> \
//     --lib <libteclado_blood_host.so> --lang es --label <name> --out <dir>

import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MAX_OUT_BYTES = 1 << 20;
const INITIAL_OUT_BYTES = 65_536;
const KS = [1, 3, 5, 10] as const;

interface RulesJson {
    word_chars: string;
    fold: Array<{ from: string; to: string }>;
}

interface Options {
    pack: string;
    heldout: string;
    lib: string;
    lang: string;
    label: string;
    outDir: string;
    limit: number;
}

class EvalError extends Error {}

function fail(message: string): never {
    throw new EvalError(message);
}

function parseArgs(): Options {
    const args = Bun.argv.slice(2);
    const values: Record<string, string> = {};
    const allowed = new Set(["pack", "heldout", "lib", "lang", "label", "out", "limit"]);
    for (let i = 0; i < args.length; i += 2) {
        const key = args[i];
        if (!key || !key.startsWith("--")) fail(`unexpected argument: ${key ?? "(none)"}`);
        const name = key.slice(2);
        if (!allowed.has(name)) fail(`unknown option: ${key}`);
        const value = args[i + 1];
        if (value === undefined) fail(`missing value for ${key}`);
        values[name] = value;
    }
    for (const required of ["pack", "heldout", "lib", "out"]) {
        if (!values[required]) fail(`missing --${required}`);
    }
    const lang = values.lang ?? "es";
    const limit = values.limit ? Number.parseInt(values.limit, 10) : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(limit) || limit <= 0) fail("--limit must be a positive integer");
    return {
        pack: values.pack,
        heldout: values.heldout,
        lib: values.lib,
        lang,
        label: values.label ?? lang,
        outDir: values.out,
        limit,
    };
}

function sha256Hex(text: string): string {
    return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

function sha256Bytes(bytes: Uint8Array): string {
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function cmpText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function main(): void {
    const opts = parseArgs();
    // The C ABI requires an absolute pack directory, while outputs record the
    // argument as given so a relative path keeps results free of host paths.
    const packAbs = resolve(opts.pack);
    const rulesPath = join(packAbs, "rules.json");
    const lexiconPath = join(packAbs, "lexicon.txt");
    const ngramsPath = join(packAbs, "ngrams.txt");
    for (const path of [rulesPath, lexiconPath, ngramsPath, opts.heldout, opts.lib]) {
        if (!existsSync(path)) fail(`missing file: ${path}`);
    }
    const rules = JSON.parse(readFileSync(rulesPath, "utf8")) as RulesJson;
    const wordChars = new Set(Array.from(rules.word_chars.toLowerCase()));
    const foldMap = new Map<string, string>();
    for (const pair of rules.fold) foldMap.set(pair.from, pair.to);
    const foldText = (text: string): string => {
        let out = "";
        for (const ch of text) out += foldMap.get(ch) ?? ch;
        return out;
    };
    const foldContext = (context: string): string =>
        context
            .split(" ")
            .map((tok) => foldText(tok))
            .join(" ");
    const normalizeApostrophes = opts.lang === "en";

    function tokenize(sentence: string): string[] {
        const tokens: string[] = [];
        let current = "";
        for (const raw of sentence) {
            const ch = normalizeApostrophes && raw === "\u2019" ? "'" : raw;
            if (wordChars.has(ch.toLowerCase())) {
                current += ch;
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
    }

    // Inventory of the pack under evaluation.
    const lexiconText = readFileSync(lexiconPath, "utf8");
    const lexiconWords = new Set<string>();
    for (const rawLine of lexiconText.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        const parts = line.split("\t");
        lexiconWords.add(parts[0].trim());
    }
    const ngramsText = readFileSync(ngramsPath, "utf8");
    const oneWordContexts = new Set<string>();
    const twoWordContexts = new Set<string>();
    const nextTokens = new Set<string>();
    const contextCandidates = new Map<string, Set<string>>();
    let ngramRows = 0;
    for (const rawLine of ngramsText.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        const parts = line.split("\t");
        if (parts.length !== 3) continue;
        const context = foldContext(parts[0].trim());
        const next = parts[1].trim();
        ngramRows += 1;
        nextTokens.add(next);
        if (context.includes(" ")) twoWordContexts.add(context);
        else oneWordContexts.add(context);
        let candidates = contextCandidates.get(context);
        if (!candidates) {
            candidates = new Set<string>();
            contextCandidates.set(context, candidates);
        }
        candidates.add(next);
    }
    let maxCandidatesPerContext = 0;
    let contextsOverTopLimit = 0;
    let uniqueCandidatesPerContextSum = 0;
    let returnedCandidatesPerContextSum = 0;
    const rulesMaxSuggestions = (rules as unknown as { max_suggestions?: number }).max_suggestions ?? 10;
    for (const candidates of contextCandidates.values()) {
        const count = candidates.size;
        if (count > maxCandidatesPerContext) maxCandidatesPerContext = count;
        if (count > rulesMaxSuggestions) contextsOverTopLimit += 1;
        uniqueCandidatesPerContextSum += count;
        returnedCandidatesPerContextSum += Math.min(count, rulesMaxSuggestions);
    }

    const heldoutText = readFileSync(opts.heldout, "utf8");
    const sentences: Array<{ id: string; tokens: string[] }> = [];
    for (const rawLine of heldoutText.split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0) continue;
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const sentence = parts.slice(2).join("\t");
        const tokens = tokenize(sentence);
        if (tokens.length < 2) continue;
        sentences.push({ id: parts[0], tokens });
        if (sentences.length >= opts.limit) break;
    }
    if (sentences.length === 0) fail("no heldout sentences with at least two tokens");

    interface ModeAcc {
        mode: string;
        pairs: number;
        empty: number;
        errors: number;
        hits: Record<string, number>;
        mrrSum: number;
        condPairs: number;
        condHits: Record<string, number>;
        condMrrSum: number;
        candidateTotal: number;
        trigramContextHit: number;
        fallbackUsed: number;
        noContext: number;
        contextPresent: number;
        targetInLexicon: number;
        uniqueTargets: Set<string>;
        emptyUniqueContexts: Set<string>;
    }

    const modes: Record<string, ModeAcc> = {};
    for (const mode of ["bigram", "trigram"]) {
        const hits: Record<string, number> = {};
        const condHits: Record<string, number> = {};
        for (const k of KS) {
            hits[String(k)] = 0;
            condHits[String(k)] = 0;
        }
        modes[mode] = {
            mode,
            pairs: 0,
            empty: 0,
            errors: 0,
            hits,
            mrrSum: 0,
            condPairs: 0,
            condHits,
            condMrrSum: 0,
            candidateTotal: 0,
            trigramContextHit: 0,
            fallbackUsed: 0,
            noContext: 0,
            contextPresent: 0,
            targetInLexicon: 0,
            uniqueTargets: new Set<string>(),
            emptyUniqueContexts: new Set<string>(),
        };
    }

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
    const dirBytes = encoder.encode(packAbs);
    const handleBuf = new BigUint64Array(1);
    const enterRc = lib.symbols.blood_thread_enter();
    if (enterRc !== 0) fail(`blood_thread_enter returned ${enterRc}`);
    const initRc = lib.symbols.teclado_blood_init(ptr(dirBytes), BigInt(dirBytes.length), ptr(handleBuf));
    if (initRc !== 0n) {
        const msg = lib.symbols.blood_last_trap_msg();
        fail(`teclado_blood_init failed rc=${initRc} trap=${lib.symbols.blood_last_trap_code()} msg=${msg ?? ""}`);
    }
    const handle = handleBuf[0];
    const emptyBuf = new Uint8Array(1);
    let outBuf = new Uint8Array(INITIAL_OUT_BYTES);

    function query(prevText: string, curText: string): { candidates: string[]; error: boolean } {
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

    for (const sentence of sentences) {
        const tokens = sentence.tokens;
        const lower = tokens.map((t) => t.toLowerCase());
        for (let i = 1; i < tokens.length; i++) {
            // bigram mode: context is previous word only.
            const acc = modes.bigram;
            const target = lower[i];
            const prev = tokens[i - 1];
            const prevKey = foldText(prev);
            const bigramHasContext = oneWordContexts.has(prevKey);
            if (bigramHasContext) acc.contextPresent += 1;
            else acc.noContext += 1;
            acc.pairs += 1;
            acc.uniqueTargets.add(target);
            if (lexiconWords.has(target)) acc.targetInLexicon += 1;
            const result = query(prev, "");
            if (result.error) {
                acc.errors += 1;
                continue;
            }
            const cands = result.candidates;
            acc.candidateTotal += cands.length;
            if (cands.length === 0) {
                acc.empty += 1;
                acc.emptyUniqueContexts.add(prevKey);
                continue;
            }
            acc.condPairs += 1;
            const idx = cands.indexOf(target);
            if (idx >= 0) {
                const rank = idx + 1;
                acc.mrrSum += 1 / rank;
                acc.condMrrSum += 1 / rank;
                for (const k of KS) {
                    if (rank <= k) {
                        acc.hits[String(k)] += 1;
                        acc.condHits[String(k)] += 1;
                    }
                }
            }
        }

        for (let i = 2; i < tokens.length; i++) {
            // trigram mode: two-word context with engine backoff to one-word context.
            const acc = modes.trigram;
            const target = lower[i];
            const prev2 = tokens[i - 2];
            const prev1 = tokens[i - 1];
            const triKey = `${foldText(prev2)} ${foldText(prev1)}`;
            const biKey = foldText(prev1);
            const triHit = twoWordContexts.has(triKey);
            const biHit = oneWordContexts.has(biKey);
            acc.pairs += 1;
            acc.uniqueTargets.add(target);
            if (lexiconWords.has(target)) acc.targetInLexicon += 1;
            if (triHit) acc.trigramContextHit += 1;
            else if (biHit) acc.fallbackUsed += 1;
            else acc.noContext += 1;
            if (triHit || biHit) acc.contextPresent += 1;
            const result = query(prev2, prev1);
            if (result.error) {
                acc.errors += 1;
                continue;
            }
            const cands = result.candidates;
            acc.candidateTotal += cands.length;
            if (cands.length === 0) {
                acc.empty += 1;
                acc.emptyUniqueContexts.add(triKey);
                continue;
            }
            acc.condPairs += 1;
            const idx = cands.indexOf(target);
            if (idx >= 0) {
                const rank = idx + 1;
                acc.mrrSum += 1 / rank;
                acc.condMrrSum += 1 / rank;
                for (const k of KS) {
                    if (rank <= k) {
                        acc.hits[String(k)] += 1;
                        acc.condHits[String(k)] += 1;
                    }
                }
            }
        }
    }

    lib.symbols.teclado_blood_close(handle);
    lib.symbols.blood_thread_leave();

    const pct = (num: number, den: number): number => (den === 0 ? 0 : (num / den) * 100);

    const metricBlock = (acc: ModeAcc, cond: boolean) => {
        const den = cond ? acc.condPairs : acc.pairs;
        const hits = cond ? acc.condHits : acc.hits;
        const mrrSum = cond ? acc.condMrrSum : acc.mrrSum;
        return {
            pairs: den,
            top1: pct(hits["1"], den),
            top3: pct(hits["3"], den),
            recall_at_5: pct(hits["5"], den),
            recall_at_10: pct(hits["10"], den),
            mrr: den === 0 ? 0 : mrrSum / den,
        };
    };

    const modeReport: Record<string, unknown> = {};
    for (const mode of ["bigram", "trigram"]) {
        const acc = modes[mode];
        modeReport[mode] = {
            ...metricBlock(acc, false),
            conditional_on_candidates: metricBlock(acc, true),
            empty_pairs: acc.empty,
            empty_rate_pct: pct(acc.empty, acc.pairs),
            error_pairs: acc.errors,
            avg_candidates_nonempty: acc.condPairs === 0 ? 0 : acc.candidateTotal / acc.condPairs,
            unique_targets: acc.uniqueTargets.size,
            target_in_lexicon_pairs: acc.targetInLexicon,
            target_in_lexicon_pct: pct(acc.targetInLexicon, acc.pairs),
            context_present_pairs: acc.contextPresent,
            context_present_pct: pct(acc.contextPresent, acc.pairs),
            trigram_context_hit_pairs: acc.trigramContextHit,
            fallback_pairs: acc.fallbackUsed,
            no_context_pairs: acc.noContext,
            empty_unique_contexts: acc.emptyUniqueContexts.size,
            empty_contexts_sample: Array.from(acc.emptyUniqueContexts).sort(cmpText).slice(0, 20),
        };
    }

    const report = {
        schema_version: 1,
        label: opts.label,
        language: opts.lang,
        pack: {
            dir: opts.pack,
            lexicon_words: lexiconWords.size,
            ngram_rows: ngramRows,
            one_word_contexts: oneWordContexts.size,
            two_word_contexts: twoWordContexts.size,
            distinct_next_tokens: nextTokens.size,
            next_tokens_in_lexicon: Array.from(nextTokens).filter((t) => lexiconWords.has(t)).length,
            max_suggestions: rulesMaxSuggestions,
            max_candidates_per_context: maxCandidatesPerContext,
            contexts_over_top_limit: contextsOverTopLimit,
            average_unique_candidates_per_context:
                contextCandidates.size === 0 ? 0 : uniqueCandidatesPerContextSum / contextCandidates.size,
            average_returned_candidates_per_present_context:
                contextCandidates.size === 0 ? 0 : returnedCandidatesPerContextSum / contextCandidates.size,
            lexicon_sha256: sha256Hex(lexiconText),
            ngrams_sha256: sha256Hex(ngramsText),
            rules_sha256: sha256Hex(readFileSync(rulesPath, "utf8")),
        },
        heldout: {
            file: opts.heldout.split("/").pop() ?? opts.heldout,
            sha256: sha256Hex(heldoutText),
            sentences: sentences.length,
            tokens: sentences.reduce((sum, s) => sum + s.tokens.length, 0),
            truncated_by_limit: opts.limit !== Number.MAX_SAFE_INTEGER,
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
        },
        modes: modeReport,
    };
    mkdirSync(opts.outDir, { recursive: true });
    writeFileSync(join(opts.outDir, "metrics.json"), JSON.stringify(report, null, 2) + "\n", "utf8");

    const md: string[] = [];
    md.push(`# Next-word evaluation: ${opts.label} (${opts.lang})`);
    md.push("");
    md.push(`- Pack: ${opts.pack} (lexicon ${lexiconWords.size} words, n-grams ${ngramRows} rows, ${oneWordContexts.size} one-word and ${twoWordContexts.size} two-word contexts, ${nextTokens.size} distinct next tokens)`);
    md.push(`- Heldout: ${report.heldout.file} sha256 ${report.heldout.sha256} (${report.heldout.sentences} sentences, ${report.heldout.tokens} tokens)`);
    md.push(`- Harness: ${report.harness.api} via bun:ffi; matching ${report.harness.matching}`);
    md.push("");
    md.push("| Mode | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty | top1 non-empty | top3 non-empty | MRR non-empty |");
    md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const mode of ["bigram", "trigram"]) {
        const acc = modes[mode];
        const m = metricBlock(acc, false);
        const c = metricBlock(acc, true);
        md.push(
            `| ${mode} | ${m.pairs} | ${m.top1.toFixed(2)} | ${m.top3.toFixed(2)} | ${m.recall_at_5.toFixed(2)} | ${m.recall_at_10.toFixed(2)} | ${m.mrr.toFixed(4)} | ${pct(acc.empty, acc.pairs).toFixed(2)}% | ${c.top1.toFixed(2)} | ${c.top3.toFixed(2)} | ${c.mrr.toFixed(4)} |`,
        );
    }
    md.push("");
    md.push("Percentages are over all pairs of the mode; numbers are deterministic for fixed inputs.");
    md.push("");
    writeFileSync(join(opts.outDir, "report.md"), md.join("\n"), "utf8");

    for (const mode of ["bigram", "trigram"]) {
        const acc = modes[mode];
        const m = metricBlock(acc, false);
        console.log(
            `${opts.label} ${mode}: pairs=${m.pairs} top1=${m.top1.toFixed(2)} top3=${m.top3.toFixed(2)} recall@5=${m.recall_at_5.toFixed(2)} recall@10=${m.recall_at_10.toFixed(2)} MRR=${m.mrr.toFixed(4)} empty=${pct(acc.empty, acc.pairs).toFixed(2)}% errors=${acc.errors}`,
        );
    }
    console.log(`output: ${join(opts.outDir, "metrics.json")}`);
}

try {
    main();
} catch (error) {
    console.error(`eval_nextword: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
