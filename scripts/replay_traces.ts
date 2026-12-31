// Offline replay harness for `bloodboard-traces-v1` typing traces.
//
// Reads a trace exported by the app (or a synthetic fixture), measures the
// recorded chips (`--recorded`, no engine) and/or replays the app's engine
// requests for every prefix with a candidate host library and pack (`replay`,
// default), then compares both modes. Metrics are per word (letters to top1 /
// top3, saved keystrokes), per prefix bucket (0/1/2/3+), per request, pack and
// settings, plus chip acceptance, alterations, backspaces and a reproducible
// false-positive proxy.
//
// Privacy: outputs contain only counters, ratios, whitelisted enum/metadata
// strings (header app/abi, pack id+version, request/engine/kind names) and the
// user-supplied --label emitted verbatim. Raw words, chip labels, characters
// and field text from the trace never reach metrics.json or report.md.
//
// Usage (from teclado_blood_core/):
//   bun scripts/replay_traces.ts --traces <file.jsonl> --pack <pack_dir> \
//     --lib <libteclado_blood_host.so> --out <dir> [--lang es|en|ru] [--label <name>] \
//     [--recorded] [--user-words <file>] [--chips-out <file>]
//
// --user-words seeds the engine user dictionary via `teclado_blood_user_add`
// (one word per line; blank lines and lines starting with `#` are skipped)
// before replaying; metrics.json adds a privacy-safe `user_words` counter block
// (file basename/sha256, requested, added=1, noop=0, rejected=-1). --chips-out
// writes the raw replay probe (candidates and visible chips with origin and
// slot) to the given file only; keep it outside the repo, it is not privacy-safe.
//   bun scripts/replay_traces.ts --traces <file.jsonl> --pack <pack_dir> \
//     --out <dir> --recorded            # recorded chips only, no engine

import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
    alterationStats,
    backspaceStats,
    chipOriginOf,
    chipsStats,
    collectReplayProbe,
    compareModes,
    evaluateMode,
    extractEpisodes,
    falsePositiveProxy,
    parseTrace,
    type EngineAdapter,
    type ModeEvaluation,
    type NextWordItem,
    type ParseStats,
    type SuggestItem,
    type ParsedTrace,
} from "./replay_traces_lib";

const LANGS = new Set(["es", "en", "ru"]);
const MAX_OUT_BYTES = 1 << 20;
const INITIAL_OUT_BYTES = 65_536;

class ReplayError extends Error {}

function fail(message: string): never {
    throw new ReplayError(message);
}

interface Options {
    traces: string;
    pack: string;
    lib: string;
    outDir: string;
    lang: string;
    label: string;
    recorded: boolean;
    userWords: string | null;
    chipsOut: string | null;
}

function parseArgs(): Options {
    const args = Bun.argv.slice(2);
    const values: Record<string, string> = {};
    const allowed = new Set(["traces", "pack", "lib", "out", "lang", "label", "user-words", "chips-out"]);
    let recorded = false;
    for (let i = 0; i < args.length; i++) {
        const key = args[i]!;
        if (!key.startsWith("--")) fail(`unexpected argument: ${key}`);
        const name = key.slice(2);
        if (name === "recorded") {
            recorded = true;
            continue;
        }
        if (!allowed.has(name)) fail(`unknown option: ${key}`);
        const value = args[i + 1];
        if (value === undefined || value.startsWith("--")) fail(`missing value for ${key}`);
        values[name] = value;
        i += 1;
    }
    for (const required of ["traces", "pack", "out"]) {
        if (!values[required]) fail(`missing --${required}`);
    }
    if (!recorded && !values.lib) fail("missing --lib (required in replay mode; use --recorded for recorded chips only)");
    if (recorded && (values["user-words"] !== undefined || values["chips-out"] !== undefined)) {
        fail("--user-words and --chips-out require replay mode (remove --recorded)");
    }
    const lang = values.lang ?? "es";
    if (!LANGS.has(lang)) fail(`unsupported --lang: ${lang} (expected es, en or ru)`);
    return {
        traces: values.traces!,
        pack: values.pack!,
        lib: values.lib ?? "",
        outDir: values.out!,
        lang,
        label: values.label ?? `${basename(values.traces)}/${lang}`,
        recorded,
        userWords: values["user-words"] ?? null,
        chipsOut: values["chips-out"] ?? null,
    };
}

function sha256Text(text: string): string {
    return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

function sha256Bytes(bytes: Uint8Array): string {
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

interface RulesJson {
    word_chars: string;
}

interface ManifestJson {
    id: string;
    version: string;
}

interface EngineHandle {
    adapter: EngineAdapter;
    userAdd(word: string): number;
    close(): void;
    libSha256: string;
}

function openEngine(libPath: string, packAbs: string): EngineHandle {
    const lib = dlopen(libPath, {
        blood_thread_enter: { args: [], returns: FFIType.i32 },
        blood_thread_leave: { args: [], returns: FFIType.void },
        blood_last_trap_code: { args: [], returns: FFIType.i32 },
        blood_last_trap_msg: { args: [], returns: FFIType.cstring },
        teclado_blood_init: { args: [FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i64 },
        teclado_blood_suggest_ex_ctx: {
            args: [
                FFIType.u64,
                FFIType.ptr,
                FFIType.u64,
                FFIType.ptr,
                FFIType.u64,
                FFIType.ptr,
                FFIType.u64,
                FFIType.u32,
                FFIType.i32,
                FFIType.ptr,
                FFIType.u64,
            ],
            returns: FFIType.i64,
        },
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
        teclado_blood_user_add: {
            args: [FFIType.u64, FFIType.ptr, FFIType.u64],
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

    function suggestExCtx(
        word: string,
        prev1: string,
        prev2: string,
        maxEdits: number,
        wantCorrections: boolean,
    ): SuggestItem[] {
        const wb = encoder.encode(word);
        const p1 = encoder.encode(prev1);
        const p2 = encoder.encode(prev2);
        for (;;) {
            const rc = lib.symbols.teclado_blood_suggest_ex_ctx(
                handle,
                ptr(wb),
                BigInt(wb.length),
                p1.length > 0 ? ptr(p1) : ptr(emptyBuf),
                BigInt(p1.length),
                p2.length > 0 ? ptr(p2) : ptr(emptyBuf),
                BigInt(p2.length),
                maxEdits,
                wantCorrections ? 1 : 0,
                ptr(outBuf),
                BigInt(outBuf.length),
            );
            const rcN = Number(rc);
            if (rcN === -2) {
                if (outBuf.length >= MAX_OUT_BYTES) fail(`suggest_ex_ctx output exceeds ${MAX_OUT_BYTES} bytes`);
                outBuf = new Uint8Array(outBuf.length * 4);
                continue;
            }
            if (rcN < 0) fail(`suggest_ex_ctx rc=${rcN}`);
            if (rcN === 0) return [];
            const text = decoder.decode(outBuf.subarray(0, rcN));
            const items: SuggestItem[] = [];
            for (const line of text.split("\n")) {
                if (!line) continue;
                const fields = line.split("\t");
                if (fields.length !== 5) fail("bad suggest_ex_ctx wire line");
                const kind = fields[0]!;
                if (kind !== "C" && kind !== "S" && kind !== "P") fail(`unknown suggest kind: ${kind}`);
                const origin = fields[4]!;
                if (origin !== "p" && origin !== "u" && origin !== "l") fail("bad suggest_ex_ctx origin");
                items.push({
                    kind,
                    text: fields[1]!,
                    score: Number(fields[2]!),
                    auto: fields[3] === "1",
                    origin: chipOriginOf(origin),
                });
            }
            return items;
        }
    }

    function nextWords(prev: string, current: string): NextWordItem[] {
        const pb = encoder.encode(prev);
        const cb = encoder.encode(current);
        for (;;) {
            const rc = lib.symbols.teclado_blood_next_words(
                handle,
                pb.length > 0 ? ptr(pb) : ptr(emptyBuf),
                BigInt(pb.length),
                cb.length > 0 ? ptr(cb) : ptr(emptyBuf),
                BigInt(cb.length),
                ptr(outBuf),
                BigInt(outBuf.length),
            );
            const rcN = Number(rc);
            if (rcN === -2) {
                if (outBuf.length >= MAX_OUT_BYTES) fail(`next_words output exceeds ${MAX_OUT_BYTES} bytes`);
                outBuf = new Uint8Array(outBuf.length * 2);
                continue;
            }
            if (rcN === 0) return [];
            if (rcN < 0) fail(`next_words rc=${rcN}`);
            const text = decoder.decode(outBuf.subarray(0, rcN));
            const words: NextWordItem[] = [];
            for (const line of text.split("\n")) {
                if (!line) continue;
                const fields = line.split("\t");
                if (fields.length !== 2) fail("bad next_words wire line");
                const origin = fields[1]!;
                if (origin !== "p" && origin !== "u" && origin !== "l") fail("bad next_words origin");
                words.push({ text: fields[0]!, origin: chipOriginOf(origin) });
            }
            return words;
        }
    }

    function userAdd(word: string): number {
        const wb = encoder.encode(word);
        if (wb.length === 0) return -1;
        return Number(lib.symbols.teclado_blood_user_add(handle, ptr(wb), BigInt(wb.length)));
    }

    const suggestCache = new Map<string, SuggestItem[]>();
    const nextCache = new Map<string, NextWordItem[]>();
    const adapter: EngineAdapter = {
        suggestExCtx(word, prev1, prev2, maxEdits, wantCorrections) {
            const key = `${word}\u0000${prev1}\u0000${prev2}\u0000${maxEdits}\u0000${wantCorrections ? 1 : 0}`;
            let cached = suggestCache.get(key);
            if (cached === undefined) {
                cached = suggestExCtx(word, prev1, prev2, maxEdits, wantCorrections);
                suggestCache.set(key, cached);
            }
            return cached;
        },
        nextWords(prev, current) {
            const key = `${prev}\u0000${current}`;
            let cached = nextCache.get(key);
            if (cached === undefined) {
                cached = nextWords(prev, current);
                nextCache.set(key, cached);
            }
            return cached;
        },
    };
    return {
        adapter,
        userAdd,
        libSha256: sha256Bytes(readFileSync(libPath)),
        close() {
            lib.symbols.teclado_blood_close(handle);
            lib.symbols.blood_thread_leave();
        },
    };
}

function fixed2(value: number): string {
    return value.toFixed(2);
}

function fixed4(value: number): string {
    return value.toFixed(4);
}

function wordRow(name: string, agg: ModeEvaluation["overall"]): string {
    return `| ${name} | ${agg.words} | ${agg.top1_reached_words} | ${fixed2(agg.top1_reached_pct)} | ${fixed2(agg.mean_letters_top1_all)} | ${fixed2(agg.mean_letters_top1_reached)} | ${fixed2(agg.mean_saved_top1_reached)} | ${agg.top3_reached_words} | ${fixed2(agg.top3_reached_pct)} | ${fixed2(agg.mean_letters_top3_all)} | ${fixed2(agg.mean_saved_top3_reached)} | ${agg.no_hit_words} | ${agg.empty_candidate_words} |`;
}

function unitRow(name: string, agg: ModeEvaluation["buckets"][string]): string {
    return `| ${name} | ${agg.pairs} | ${fixed2(agg.top1_pct)} | ${fixed2(agg.top3_pct)} | ${fixed2(agg.recall_at_5_pct)} | ${fixed2(agg.recall_at_10_pct)} | ${fixed4(agg.mrr)} | ${agg.empty_pairs} | ${fixed2(agg.empty_pct)} | ${agg.no_hit_pairs} | ${agg.avg_candidates.toFixed(3)} | ${agg.conditional.pairs} | ${fixed2(agg.conditional.top1_pct)} | ${fixed2(agg.conditional.top3_pct)} |`;
}

function main(): void {
    const opts = parseArgs();
    const packAbs = resolve(opts.pack);
    const tracesAbs = resolve(opts.traces);
    const tracesPath = existsSync(tracesAbs) && statSync(tracesAbs).isFile() ? tracesAbs : "";
    if (tracesPath === "") fail(`missing trace file: ${opts.traces}`);
    const rulesPath = join(packAbs, "rules.json");
    const manifestPath = join(packAbs, "manifest.json");
    const lexiconPath = join(packAbs, "lexicon.txt");
    const ngramsPath = join(packAbs, "ngrams.txt");
    for (const path of [rulesPath, manifestPath, lexiconPath, ngramsPath]) {
        if (!existsSync(path)) fail(`missing pack file: ${path}`);
    }
    if (!opts.recorded && !existsSync(opts.lib)) fail(`missing library: ${opts.lib}`);

    const rules = JSON.parse(readFileSync(rulesPath, "utf8")) as RulesJson;
    if (typeof rules.word_chars !== "string" || rules.word_chars.length === 0) {
        fail("pack rules.json has no word_chars");
    }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as ManifestJson;
    if (typeof manifest.id !== "string" || typeof manifest.version !== "string") {
        fail("pack manifest.json has no id/version");
    }

    const tracesText = readFileSync(tracesPath, "utf8");
    let parsed: ParsedTrace;
    try {
        parsed = parseTrace(tracesText);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        fail(`invalid trace: ${message}`);
    }

    let engine: EngineHandle | null = null;
    try {
        if (!opts.recorded) engine = openEngine(opts.lib, packAbs);
        let userWordsBlock: {
            file: string;
            sha256: string;
            requested: number;
            added: number;
            noop: number;
            rejected: number;
        } | null = null;
        if (engine !== null && opts.userWords !== null) {
            const userWordsPath = resolve(opts.userWords);
            if (!existsSync(userWordsPath)) fail(`missing user words file: ${opts.userWords}`);
            const userWordsText = readFileSync(userWordsPath, "utf8");
            let requested = 0;
            let added = 0;
            let noop = 0;
            let rejected = 0;
            for (const rawLine of userWordsText.split("\n")) {
                const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
                if (line === "" || line.startsWith("#")) continue;
                requested += 1;
                const rc = engine.userAdd(line);
                if (rc === 1) added += 1;
                else if (rc === 0) noop += 1;
                else rejected += 1;
            }
            userWordsBlock = {
                file: basename(userWordsPath),
                sha256: sha256Text(userWordsText),
                requested,
                added,
                noop,
                rejected,
            };
        }
        const extraction = extractEpisodes(parsed, rules.word_chars);
        const recordedEval = evaluateMode(extraction, "recorded", null);
        const replayEval = engine !== null ? evaluateMode(extraction, "replay", engine.adapter) : null;
        const comparison = engine !== null ? compareModes(extraction, engine.adapter) : null;
        const chips = chipsStats(extraction);
        const alterations = alterationStats(extraction);
        const falsePositives = falsePositiveProxy(extraction, engine !== null ? engine.adapter : null);
        const backspaces = backspaceStats(extraction);

        const episodes = extraction.episodes;
        const usable = episodes.filter(
            (ep) => ep.completed && !ep.inactive && !ep.truncated_word && ep.final !== "",
        );
        const counts = {
            trace_lines: parsed.stats.lines,
            blank_lines: parsed.stats.blank_lines,
            corrupt_lines: parsed.stats.corrupt_lines,
            invalid_events: parsed.stats.invalid_events,
            unknown_actions: parsed.stats.unknown_actions,
            ignored_lines: parsed.stats.ignored_lines,
            events: parsed.stats.events,
            fields: {
                segments: extraction.segments,
                segments_with_stop: extraction.segments_with_stop,
                implicit_segments: extraction.implicit_segments,
                boundary_orphans: extraction.boundary_orphans,
                harness_commits: extraction.harness_commits,
                direct_commits: extraction.direct_commits,
                add_word_taps: extraction.add_word_taps,
                backspaces_total: extraction.backspaces_total,
            },
            events_by_action: extraction.events_by_action,
            events_by_request: extraction.events_by_request,
            packs_seen: extraction.packs_seen,
            engines_seen: extraction.engines_seen,
            words: {
                episodes_total: episodes.length,
                episodes_usable: usable.length,
                excluded_inactive: episodes.filter((ep) => ep.inactive).length,
                excluded_truncated: episodes.filter((ep) => ep.truncated_word).length,
                excluded_incomplete: episodes.filter((ep) => !ep.completed).length,
                excluded_empty_final: episodes.filter((ep) => ep.completed && !ep.inactive && !ep.truncated_word && ep.final === "").length,
                zero_letter_words: usable.filter((ep) => ep.zero_letter).length,
                altered_by_boundary_words: usable.filter((ep) => ep.altered_by_boundary).length,
            },
        };

        const traceStats: ParseStats = parsed.stats;
        const report = {
            schema_version: 1,
            label: opts.label,
            language: opts.lang,
            mode: engine !== null ? "replay" : "recorded",
            trace_format: parsed.header.format,
            pack: {
                dir: basename(packAbs),
                id: manifest.id,
                version: manifest.version,
                manifest_sha256: sha256Text(readFileSync(manifestPath, "utf8")),
                rules_sha256: sha256Text(readFileSync(rulesPath, "utf8")),
                lexicon_sha256: sha256Text(readFileSync(lexiconPath, "utf8")),
                ngrams_sha256: sha256Text(readFileSync(ngramsPath, "utf8")),
                word_chars_count: Array.from(rules.word_chars).length,
            },
            harness: {
                lib: engine !== null ? basename(opts.lib) : null,
                lib_sha256: engine !== null ? engine.libSha256 : null,
                api: engine !== null ? "teclado_blood_suggest_ex_ctx + teclado_blood_next_words" : null,
            },
            trace: {
                file: basename(tracesPath),
                sha256: sha256Text(tracesText),
                header: parsed.header,
                counts,
                trace_lines: traceStats.lines,
            },
            evaluation: {
                recorded: recordedEval,
                replay: replayEval,
            },
            recorded_vs_replay: comparison,
            chips,
            alterations,
            false_positives: falsePositives,
            backspaces,
            ...(userWordsBlock !== null ? { user_words: userWordsBlock } : {}),
        };

        mkdirSync(opts.outDir, { recursive: true });
        writeFileSync(join(opts.outDir, "metrics.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
        if (opts.chipsOut !== null && engine !== null) {
            const chipsPath = resolve(opts.chipsOut);
            mkdirSync(dirname(chipsPath), { recursive: true });
            const probe = {
                schema_version: 1,
                label: opts.label,
                language: opts.lang,
                trace_format: parsed.header.format,
                pack: { id: manifest.id, version: manifest.version },
                user_words: userWordsBlock,
                episodes: collectReplayProbe(extraction, engine.adapter),
            };
            writeFileSync(chipsPath, JSON.stringify(probe, null, 2) + "\n", "utf8");
            console.log(`chips: ${chipsPath}`);
        }

        const md: string[] = [];
        md.push(`# Trace replay evaluation: ${opts.label} (${opts.lang})`);
        md.push("");
        md.push(
            `- Mode: ${report.mode}${engine !== null ? `; lib ${report.harness.lib} sha256 ${report.harness.lib_sha256}` : "; no engine"}`,
        );
        md.push(
            `- Pack: ${report.pack.id} ${report.pack.version} (dir ${report.pack.dir}, manifest ${report.pack.manifest_sha256}, lexicon ${report.pack.lexicon_sha256}, ngrams ${report.pack.ngrams_sha256}, rules ${report.pack.rules_sha256})`,
        );
        if (userWordsBlock !== null) {
            md.push(
                `- User words: ${userWordsBlock.file} sha256 ${userWordsBlock.sha256}; requested ${userWordsBlock.requested}, added ${userWordsBlock.added}, noop ${userWordsBlock.noop}, rejected ${userWordsBlock.rejected}`,
            );
        }
        md.push(
            `- Trace: ${report.trace.file} sha256 ${report.trace.sha256}; format ${report.trace.header.format}, app ${report.trace.header.app} (${report.trace.header.app_code}), api ${report.trace.header.android_api}, abi ${report.trace.header.abi}`,
        );
        md.push(
            `- Lines: ${counts.trace_lines} total, ${counts.blank_lines} blank, ${counts.corrupt_lines} corrupt, ${counts.invalid_events} invalid events, ${counts.unknown_actions} unknown actions, ${counts.ignored_lines} ignored, ${counts.events} events`,
        );
        md.push(
            `- Fields: ${counts.fields.segments} segments (${counts.fields.segments_with_stop} with STOP, ${counts.fields.implicit_segments} implicit); harness commits ${counts.fields.harness_commits}, direct commits ${counts.fields.direct_commits}; ADD_WORD taps ${counts.fields.add_word_taps}; BACKSPACE ${counts.fields.backspaces_total}`,
        );
        md.push(
            `- Words: ${counts.words.episodes_total} episodes, ${counts.words.episodes_usable} usable (excluded inactive ${counts.words.excluded_inactive}, truncated ${counts.words.excluded_truncated}, incomplete ${counts.words.excluded_incomplete}, empty final ${counts.words.excluded_empty_final}; zero-letter ${counts.words.zero_letter_words})`,
        );
        md.push(
            `- Packs seen: ${extraction.packs_seen.join(", ") || "(none)"}; engines seen: ${extraction.engines_seen.join(", ") || "(none)"}`,
        );
        md.push("");
        md.push("## Per-word metrics");
        md.push("");
        md.push(
            "| Mode | Words | top1 reached | top1 % | mean letters top1 (all) | mean letters top1 (reached) | mean saved top1 (reached) | top3 reached | top3 % | mean letters top3 (all) | mean saved top3 (reached) | no hit | empty candidates |",
        );
        md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
        md.push(wordRow("recorded", recordedEval.overall));
        if (replayEval !== null) md.push(wordRow("replay", replayEval.overall));
        md.push("");
        const evaluations: Array<[string, ModeEvaluation]> = [["recorded", recordedEval]];
        if (replayEval !== null) evaluations.push(["replay", replayEval]);
        for (const [name, evaluation] of evaluations) {
            md.push(`## Prefix buckets (${name})`);
            md.push("");
            md.push(
                "| Bucket (letters) | Pairs | top1 % | top3 % | recall@5 % | recall@10 % | MRR | empty | empty % | no hit | avg candidates | non-empty pairs | top1 % (non-empty) | top3 % (non-empty) |",
            );
            md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
            for (const bucket of ["0", "1", "2", "3+"]) {
                md.push(unitRow(bucket, evaluation.buckets[bucket]!));
            }
            md.push("");
            md.push(`## By request (${name})`);
            md.push("");
            md.push(
                "| Request | Pairs | top1 % | top3 % | recall@5 % | recall@10 % | MRR | empty | empty % | no hit | avg candidates | non-empty pairs | top1 % (non-empty) | top3 % (non-empty) |",
            );
            md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
            for (const key of Object.keys(evaluation.by_request).sort()) {
                md.push(unitRow(key, evaluation.by_request[key]!));
            }
            md.push("");
            md.push(`## By pack and settings (${name})`);
            md.push("");
            md.push(
                "| Group | Words | top1 reached | top1 % | mean letters top1 (all) | mean letters top1 (reached) | mean saved top1 (reached) | top3 reached | top3 % | mean letters top3 (all) | mean saved top3 (reached) | no hit | empty candidates |",
            );
            md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
            for (const key of Object.keys(evaluation.by_settings).sort()) {
                md.push(wordRow(`settings:${key}`, evaluation.by_settings[key]!));
            }
            for (const key of Object.keys(evaluation.by_pack).sort()) {
                md.push(wordRow(`pack:${key}`, evaluation.by_pack[key]!));
            }
            md.push("");
        }
        if (comparison !== null) {
            md.push("## Recorded vs replay");
            md.push("");
            md.push(`- Words compared: ${comparison.words_compared}`);
            md.push(
                `- top1 reached: both ${comparison.top1_both_reached}, agree letters ${comparison.top1_agree_letters}, diverge letters ${comparison.top1_diverge_letters}, replay only ${comparison.top1_replay_only}, recorded only ${comparison.top1_recorded_only}, neither ${comparison.top1_neither}`,
            );
            md.push(
                `- top3 reached: both ${comparison.top3_both_reached}, agree letters ${comparison.top3_agree_letters}, diverge letters ${comparison.top3_diverge_letters}`,
            );
            md.push(
                `- Shared recorded snapshots: ${comparison.shared_recorded_snapshots}; same top1 ${comparison.snapshot_top1_same}, same visible top3 set ${comparison.snapshot_top3_set_same}, same visible list (slots [1,0,2]) ${comparison.snapshot_visible_list_same}`,
            );
            md.push("");
        }
        md.push("## Chips, alterations, false positives, backspaces");
        md.push("");
        md.push(
            `- Chip taps: ${chips.taps} (accepted ${chips.accepted}, ignored ${chips.ignored}, acceptance ${fixed2(chips.acceptance_pct)}%; at 0 letters ${chips.taps_at_0_letters}); ADD_WORD taps ${chips.add_word_taps}`,
        );
        for (const kind of Object.keys(chips.by_kind).sort()) {
            const row = chips.by_kind[kind]!;
            md.push(
                `  - ${kind}: taps ${row.taps}, accepted ${row.accepted}, ignored ${row.ignored}, acceptance ${fixed2(row.acceptance_pct)}%`,
            );
        }
        md.push(
            `- Alterations: ${alterations.altered_words}/${alterations.words_with_typed} words with typed text changed (${fixed2(alterations.altered_pct)}%): by chip CORRECTION ${alterations.by_chip_correction}, SPLIT ${alterations.by_chip_split}, PREFIX ${alterations.by_chip_prefix}, boundary autocorrect ${alterations.by_boundary_autocorrect}, unexplained ${alterations.unexplained}; unchanged ${alterations.unchanged_words}; 0-letter NEXT_WORD accepts ${alterations.next_word_0_letter_accepts}`,
        );
        md.push(
            `- False-positive proxy: recorded words changed at boundary without an accepted chip with autocorrect=true ${falsePositives.recorded_boundary_autocorrect_words}/${usable.length} (${fixed2(falsePositives.recorded_boundary_autocorrect_pct)}%); replay autocorrect would change unchanged words ${falsePositives.replay_auto_would_change_words}/${falsePositives.replay_checked_unchanged_words} (${fixed2(falsePositives.replay_auto_would_change_pct)}%)`,
        );
        md.push(
            `- Backspaces: total ${backspaces.backspaces_total} = completed words ${backspaces.backspaces_in_completed_words} + incomplete words ${backspaces.backspaces_in_incomplete_words} + outside words ${backspaces.backspaces_outside_words}; usable words with backspace ${backspaces.words_with_backspace}/${usable.length} (${fixed2(backspaces.words_with_backspace_pct)}%), mean per usable word ${backspaces.mean_backspaces_per_word.toFixed(3)}`,
        );
        md.push("");
        md.push(
            "Definitions: letters count code points of the typed prefix; visible chips are ordered by strip slot [1,0,2] (centre, left, right), the strip mirrors the app's buildWordChips + placeInSlots (max 3; NEXT_WORD prefers right with left fallback, other kinds prefer left with right fallback); a word is top1/top3 reached at the first unit whose visible chips have the final word at the centre/among the visible chips; saved keystrokes = final word length minus letters reached (0 if not reached); a 0-letter unit is added only for ForNextWord context chips (BOUNDARY/COMMIT/SELECTION with request ForNextWord feed the context). Recorded mode uses only the visible chips stored in the trace (the trace does not keep the full engine candidate list): in v2 those are the chips of RESULT events with outcome ok, attached to the most recent unclaimed unit with the same request and prefix (composition if non-empty else word) or, for ForNextWord, to the pending next-word context; chips on LETTER/BOUNDARY/COMMIT/CHIP/ADD_WORD snapshots are never candidates and non-ok RESULTs attach nothing; v1 has no RESULT and keeps its chips on LETTER events; replay mode calls suggest_ex_ctx (ForWord: max_edits 2 for 7+ scalars else 1, want_corrections from 2 scalars) and next_words (ForNextWord: prev=prev2, current=prev1) and rebuilds visible chips with the app rules. JSON null in optional fields is treated like the app's TraceRecorder.load: absent/default (chips -> empty list), not an invalid event. Chip-closed episodes take flags from the CHIP/last unit. The algorithm reports top1/top3 over visible chips; recorded-vs-replay snapshot counters compare visible chips only (same centre, same visible set, same ordered visible list). The false-positive proxy counts recorded words changed at the boundary without an accepted chip only when autocorrect=true (other unexplained changes stay in alterations.unexplained). Backspace groups reconcile with total (completed + incomplete + outside). Only counters, ratios, whitelisted labels and the user-supplied --label are reported; raw trace text is never written.",
        );
        md.push("");
        writeFileSync(join(opts.outDir, "report.md"), md.join("\n"), "utf8");

        const active = replayEval ?? recordedEval;
        console.log(
            `${opts.label} ${opts.lang} ${report.mode}: words=${active.overall.words} top1=${fixed2(active.overall.top1_reached_pct)}% top3=${fixed2(active.overall.top3_reached_pct)}% mean_letters_top1=${fixed2(active.overall.mean_letters_top1_all)} mean_saved_top1=${fixed2(active.overall.mean_saved_top1_reached)} chips=${chips.accepted}/${chips.taps} altered=${alterations.altered_words}/${alterations.words_with_typed}`,
        );
        console.log(`output: ${join(opts.outDir, "metrics.json")}`);
    } catch (error) {
        if (error instanceof ReplayError) throw error;
        const message = error instanceof Error ? error.message : String(error);
        fail(message);
    } finally {
        if (engine !== null) engine.close();
    }
}

try {
    main();
} catch (error) {
    console.error(`replay_traces: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
