// Deterministic latency benchmark for the prediction engine C ABI.
//
// Measures per-call latencies (nearest-rank percentiles) of the engine
// operations the Android app issues on its engine thread: suggest_ex_ctx
// (typing prefixes, long/unknown/unicode/32-codepoint words, with and without
// context), next_words (trigram/bigram/unigram fallback), is_known, learn,
// user_add, set_personalization, plus the personalization replay cost and the
// first suggestion after a mutation. Scenarios switch the personalization
// layer: off, empty, replay (the app's realistic layer sizes: 156 user words
// and 2720 learned rows derived from the public heldout split in the repo) and
// full (the engine caps: 2000 user words and 10000 learned rows).
//
// Every op runs `--warmup` untimed calls and then `--iterations` timed calls
// over a deterministic spec pool (seeded). Timing covers only the FFI call;
// input encoding happens before and output hashing after the timed region;
// spec index for timed calls is `(warmup + i) % pool.length` so insert-style
// pools sized `warmup + iterations` exercise distinct inputs.
//
// Privacy: the JSON/MD outputs contain only aggregates, counters and SHA-256
// digests of the returned wire bytes; no input word, context or pack word is
// written. Inputs come from the public heldout split in the repo or are
// synthetic tokens derived from the pack alphabet.
//
// Usage (from teclado_blood_core/):
//   bun scripts/bench_latency.ts --pack packs/es \
//     --heldout eval/predictions/data/es/heldout.tsv \
//     --lib <libteclado_blood_host.so> --lang es \
//     --out <dir> --label baseline-es
//   Optional: --iterations N --warmup N --sample-words N --seed N \
//     --scenarios off,empty,replay[,full] --ops op1,op2,... --label NAME

import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { basename, join, resolve } from "node:path";
import {
  MAX_WORD_CHARS,
  MIN_CORRECTION_SCALARS,
  WORD_LONG_MIN_LETTERS,
  WORD_MAX_EDITS_LONG,
  WORD_MAX_EDITS_SHORT,
} from "./replay_traces_lib";

const ALL_OPS = [
  "suggest_ctx_typing_short",
  "suggest_ctx_typing_long",
  "suggest_ctx_typing_noctx",
  "suggest_ctx_known_long",
  "suggest_ctx_unknown_long",
  "suggest_ctx_unknown_long_want0",
  "suggest_ctx_unicode_long",
  "suggest_ctx_32cp",
  "next_words_ctx",
  "next_words_bare",
  "next_words_unknown_bare",
  "next_words_empty",
  "is_known_known",
  "is_known_unknown",
  "set_personalization",
  "learn_update",
  "learn_bigram_new",
  "learn_trigram_new",
  "user_add",
  "suggest_after_learn",
  "suggest_after_user_add",
] as const;

type OpName = (typeof ALL_OPS)[number];

const MUTATING_OPS: ReadonlySet<string> = new Set([
  "learn_update",
  "learn_bigram_new",
  "learn_trigram_new",
  "user_add",
  "suggest_after_learn",
  "suggest_after_user_add",
]);

const ALL_SCENARIOS = ["off", "empty", "replay", "full"] as const;
type ScenarioName = (typeof ALL_SCENARIOS)[number];

const DEFAULT_SCENARIOS: ScenarioName[] = ["off", "empty", "replay"];

interface ScenarioCfg {
    personalized: boolean;
    userWords: number;
    learnedRows: number;
}

const SCENARIO_CFG: Record<ScenarioName, ScenarioCfg> = {
    off: { personalized: false, userWords: 0, learnedRows: 0 },
    empty: { personalized: true, userWords: 0, learnedRows: 0 },
    replay: { personalized: true, userWords: 156, learnedRows: 2720 },
    full: { personalized: true, userWords: 2000, learnedRows: 10000 },
};

const OUT_CAP_BYTES = 65_536;
const MAX_USER_WORDS = 2000;

interface RulesJson {
    word_chars: string;
    fold: Array<{ from: string; to: string }>;
}

interface ManifestJson {
    id?: string;
    version?: string;
}

interface Options {
    pack: string;
    heldout: string;
    lib: string;
    lang: string;
    outDir: string;
    label: string;
    iterations: number;
    warmup: number;
    sampleWords: number;
    seed: number;
    scenarios: ScenarioName[];
    ops: OpName[];
}

class BenchError extends Error {}

function fail(message: string): never {
    throw new BenchError(message);
}

function parsePositiveInt(name: string, text: string): number {
    if (!/^\d+$/.test(text)) fail(`--${name} must be a non-negative integer`);
    const value = Number.parseInt(text, 10);
    if (!Number.isSafeInteger(value)) fail(`--${name} is out of range`);
    return value;
}

function parseList(name: string, text: string, allowed: readonly string[]): string[] {
    const out: string[] = [];
    for (const part of text.split(",")) {
        const item = part.trim();
        if (item === "") continue;
        if (!allowed.includes(item)) fail(`unknown --${name} item: ${item}`);
        if (!out.includes(item)) out.push(item);
    }
    if (out.length === 0) fail(`--${name} needs at least one item`);
    return out;
}

function parseArgs(): Options {
    const args = Bun.argv.slice(2);
    const values: Record<string, string> = {};
    const allowed = new Set([
        "pack",
        "heldout",
        "lib",
        "lang",
        "out",
        "label",
        "iterations",
        "warmup",
        "sample-words",
        "seed",
        "scenarios",
        "ops",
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
    for (const required of ["lib", "out"]) {
        if (!values[required]) fail(`missing --${required}`);
    }
    const lang = values["lang"] ?? "es";
    if (lang !== "es" && lang !== "en" && lang !== "ru") fail(`unsupported --lang: ${lang}`);
    const iterations = values["iterations"] !== undefined ? parsePositiveInt("iterations", values["iterations"]!) : 1000;
    if (iterations <= 0) fail("--iterations must be positive");
    const warmup = values["warmup"] !== undefined ? parsePositiveInt("warmup", values["warmup"]!) : 100;
    const sampleWords = values["sample-words"] !== undefined
        ? parsePositiveInt("sample-words", values["sample-words"]!)
        : 64;
    if (sampleWords <= 0) fail("--sample-words must be positive");
    const seed = values["seed"] !== undefined ? parsePositiveInt("seed", values["seed"]!) : 1;
    const label = values["label"] ?? `bench-${lang}`;
    if (!/^[A-Za-z0-9._-]+$/.test(label)) fail("--label must match [A-Za-z0-9._-]+");
    const scenarios = (values["scenarios"] !== undefined
        ? parseList("scenarios", values["scenarios"]!, ALL_SCENARIOS)
        : DEFAULT_SCENARIOS) as ScenarioName[];
    const ops = (values["ops"] !== undefined
        ? parseList("ops", values["ops"]!, ALL_OPS)
        : [...ALL_OPS]) as OpName[];
    return {
        pack: values["pack"] ?? "packs/es",
        heldout: values["heldout"] ?? `eval/predictions/data/${lang}/heldout.tsv`,
        lib: values["lib"]!,
        lang,
        outDir: values["out"]!,
        label,
        iterations,
        warmup,
        sampleWords,
        seed,
        scenarios,
        ops,
    };
}

function cpCount(text: string): number {
    return Array.from(text).length;
}

function round(value: number, digits: number): number {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

// Deterministic PRNG (mulberry32); same seed always yields the same stream.
function mulberry32(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function seedFor(seed: number, label: string): number {
    let h = (0x811c9dc5 ^ seed) >>> 0;
    for (let i = 0; i < label.length; i++) {
        h ^= label.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
}

function shuffledCopy<T>(items: T[], rng: () => number): T[] {
    const out = items.slice();
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        const tmp = out[i]!;
        out[i] = out[j]!;
        out[j] = tmp;
    }
    return out;
}

function sha256Bytes(bytes: Uint8Array): string {
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function nearestRank(sorted: Float64Array, pct: number): number {
    const n = sorted.length;
    if (n === 0) return 0;
    const rank = Math.ceil((pct / 100) * n);
    const idx = Math.min(n - 1, Math.max(0, rank - 1));
    return sorted[idx]!;
}

interface OpStats {
    n: number;
    min_us: number;
    p50_us: number;
    p90_us: number;
    p95_us: number;
    p99_us: number;
    max_us: number;
    mean_us: number;
    total_ms: number;
    over_1ms: number;
    over_5ms: number;
    over_10ms: number;
    over_50ms: number;
    errors: number;
    output_sha256: string;
}

function buildStats(latNs: Float64Array, errors: number, hashHex: string): OpStats {
    const sorted = latNs.slice();
    sorted.sort();
    const n = sorted.length;
    let sum = 0;
    let over1 = 0;
    let over5 = 0;
    let over10 = 0;
    let over50 = 0;
    for (let i = 0; i < n; i++) {
        const ns = sorted[i]!;
        sum += ns;
        if (ns >= 1_000_000) over1 += 1;
        if (ns >= 5_000_000) over5 += 1;
        if (ns >= 10_000_000) over10 += 1;
        if (ns >= 50_000_000) over50 += 1;
    }
    const us = (ns: number): number => round(ns / 1000, 3);
    return {
        n,
        min_us: us(sorted.length > 0 ? sorted[0]! : 0),
        p50_us: us(nearestRank(sorted, 50)),
        p90_us: us(nearestRank(sorted, 90)),
        p95_us: us(nearestRank(sorted, 95)),
        p99_us: us(nearestRank(sorted, 99)),
        max_us: us(sorted.length > 0 ? sorted[sorted.length - 1]! : 0),
        mean_us: us(n > 0 ? sum / n : 0),
        total_ms: round(sum / 1e6, 3),
        over_1ms: over1,
        over_5ms: over5,
        over_10ms: over10,
        over_50ms: over50,
        errors,
        output_sha256: hashHex,
    };
}

interface BytesRef {
    bytes: Uint8Array;
    len: number;
    blen: bigint;
    p: number;
}

interface SuggestSpec {
    word: BytesRef;
    prev1: BytesRef;
    prev2: BytesRef;
    maxEdits: number;
    want: number;
}

interface NextSpec {
    prev: BytesRef;
    current: BytesRef;
}

interface LearnSpec {
    prev2: BytesRef;
    prev1: BytesRef;
    next: BytesRef;
    delta: number;
}

interface ReplayEntry {
    prev2: string;
    prev1: string;
    next: string;
    delta: number;
}

interface ReplayData {
    userWords: string[];
    entries: ReplayEntry[];
}

interface ScenarioSetup {
    totalNs: number;
    clearNs: number;
    userStats: OpStats | null;
    learnStats: OpStats | null;
}

function foldBuilder(rules: RulesJson): (text: string) => string {
    const foldMap = new Map<string, string>();
    for (const pair of rules.fold) foldMap.set(pair.from, pair.to);
    return (text: string): string => {
        let out = "";
        for (const ch of text) out += foldMap.get(ch) ?? ch;
        return out;
    };
}

function tokenizeSentence(
    sentence: string,
    wordChars: Set<string>,
    normalizeApostrophes: boolean,
): string[] {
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
        if (clean.length > 0) trimmed.push(clean.toLowerCase());
    }
    return trimmed;
}

function main(): void {
    const opts = parseArgs();
    const packAbs = resolve(opts.pack);
    const rulesPath = join(packAbs, "rules.json");
    const lexiconPath = join(packAbs, "lexicon.txt");
    const ngramsPath = join(packAbs, "ngrams.txt");
    const manifestPath = join(packAbs, "manifest.json");
    for (const path of [rulesPath, lexiconPath, ngramsPath, opts.heldout, opts.lib]) {
        if (!existsSync(path)) fail(`missing file: ${path}`);
    }
    const rules = JSON.parse(readFileSync(rulesPath, "utf8")) as RulesJson;
    const foldText = foldBuilder(rules);
    const wordChars = new Set(Array.from(rules.word_chars.toLowerCase()));
    const normalizeApostrophes = opts.lang === "en";

    const lexiconWords: string[] = [];
    const lexiconKeys = new Set<string>();
    for (const rawLine of readFileSync(lexiconPath, "utf8").split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0 || line.startsWith("#")) continue;
        const word = line.split("\t")[0] ?? "";
        if (word.length === 0) continue;
        lexiconWords.push(word);
        lexiconKeys.add(foldText(word));
    }
    if (lexiconWords.length === 0) fail("empty lexicon");

    const heldoutText = readFileSync(opts.heldout, "utf8");
    const sentences: string[][] = [];
    for (const rawLine of heldoutText.split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0) continue;
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const tokens = tokenizeSentence(parts.slice(2).join("\t"), wordChars, normalizeApostrophes);
        if (tokens.length > 0) sentences.push(tokens);
    }
    if (sentences.length === 0) fail("heldout has no sentences");

    const cpCache = new Map<string, number>();
    const countCp = (word: string): number => {
        let c = cpCache.get(word);
        if (c === undefined) {
            c = cpCount(word);
            cpCache.set(word, c);
        }
        return c;
    };
    const usableToken = (word: string): boolean => {
        const c = countCp(word);
        return c >= 1 && c <= MAX_WORD_CHARS;
    };

    interface WordOcc {
        word: string;
        prev1: string;
        prev2: string;
    }
    const occByWord = new Map<string, WordOcc>();
    const uniqueWords: string[] = [];
    for (const sentence of sentences) {
        for (let i = 0; i < sentence.length; i++) {
            const word = sentence[i]!;
            if (!usableToken(word) || occByWord.has(word)) continue;
            const prev1 = i >= 1 && usableToken(sentence[i - 1]!) ? sentence[i - 1]! : "";
            const prev2 = i >= 2 && usableToken(sentence[i - 2]!) ? sentence[i - 2]! : "";
            occByWord.set(word, { word, prev1, prev2 });
            uniqueWords.push(word);
        }
    }
    if (uniqueWords.length < 8) fail("heldout has too few usable unique tokens");

    const alphabetChars = Array.from(new Set(Array.from(rules.word_chars.toLowerCase()))).filter(
        (ch) => ch !== "'" && ch !== "-",
    );
    if (alphabetChars.length === 0) fail("pack rules have no alphabet characters");

    // Deterministic synthetic tokens: valid pack letters, absent from the pack lexicon.
    const synthSeen = new Set<string>();
    function randomSynthWord(rng: () => number, minLen: number, maxLen: number): string {
        for (let attempt = 0; attempt < 100000; attempt++) {
            const len = minLen + Math.floor(rng() * (maxLen - minLen + 1));
            let out = "";
            for (let j = 0; j < len; j++) {
                out += alphabetChars[Math.floor(rng() * alphabetChars.length)]!;
            }
            const key = foldText(out);
            if (lexiconKeys.has(key) || synthSeen.has(key)) continue;
            synthSeen.add(key);
            return out;
        }
        fail("could not generate a synthetic word");
    }

    // --- Replay data (app layer sizes, built from the public heldout split) ----------

    function buildReplayData(maxUser: number, maxRows: number): ReplayData {
        const rng = mulberry32(seedFor(opts.seed, "replay-data"));
        const userWords: string[] = [];
        const userKeys = new Set<string>();
        const baseTokens = shuffledCopy(
            uniqueWords.filter((w) => {
                const c = countCp(w);
                return c >= 4 && c <= 24;
            }),
            rng,
        );
        for (const base of baseTokens) {
            if (userWords.length >= maxUser) break;
            for (let attempt = 0; attempt < 12; attempt++) {
                let cand = "";
                if (attempt < 8) {
                    const cps = Array.from(base).slice(0, MAX_WORD_CHARS - 2);
                    const ch1 = alphabetChars[Math.floor(rng() * alphabetChars.length)]!;
                    const ch2 = alphabetChars[Math.floor(rng() * alphabetChars.length)]!;
                    cand = cps.join("") + ch1 + ch2;
                } else {
                    let s = "";
                    const len = 6 + Math.floor(rng() * 7);
                    for (let j = 0; j < len; j++) {
                        s += alphabetChars[Math.floor(rng() * alphabetChars.length)]!;
                    }
                    cand = s;
                }
                const key = foldText(cand);
                if (lexiconKeys.has(key) || userKeys.has(key)) continue;
                userKeys.add(key);
                userWords.push(cand);
                break;
            }
        }
        let synthAttempt = 0;
        while (userWords.length < maxUser) {
            const len = 6 + Math.floor(rng() * 7);
            let cand = "";
            for (let j = 0; j < len; j++) {
                cand += alphabetChars[Math.floor(rng() * alphabetChars.length)]!;
            }
            const key = foldText(cand);
            synthAttempt += 1;
            if (lexiconKeys.has(key) || userKeys.has(key)) {
                if (synthAttempt > 100000) fail("could not fill replay user words");
                continue;
            }
            userKeys.add(key);
            userWords.push(cand);
        }

        interface RowAcc extends ReplayEntry {
            count: number;
        }
        const rows = new Map<string, RowAcc>();
        const addRow = (prev2: string, prev1: string, next: string): void => {
            if (rows.size >= maxRows) return;
            const key = `${foldText(prev2)}\u0000${foldText(prev1)}\u0000${foldText(next)}`;
            const existing = rows.get(key);
            if (existing !== undefined) {
                existing.count = Math.min(1_000_000, existing.count + 1);
                return;
            }
            rows.set(key, { prev2, prev1, next, delta: 1, count: 1 });
        };
        for (const sentence of sentences) {
            if (rows.size >= maxRows) break;
            const toks = sentence.filter((w) => usableToken(w));
            for (let i = 1; i < toks.length && rows.size < maxRows; i++) {
                addRow("", toks[i - 1]!, toks[i]!);
                if (i >= 2 && rows.size < maxRows) addRow(toks[i - 2]!, toks[i - 1]!, toks[i]!);
            }
        }
        while (rows.size < maxRows) {
            const a = randomSynthWord(rng, 3, 10);
            const b = randomSynthWord(rng, 3, 10);
            const c = randomSynthWord(rng, 3, 10);
            const key = `${a}\u0000${b}\u0000${c}`;
            if (rows.has(key)) continue;
            rows.set(key, { prev2: a, prev1: b, next: c, delta: 1, count: 1 });
        }
        const entries: ReplayEntry[] = [];
        for (const row of rows.values()) {
            entries.push({
                prev2: row.prev2,
                prev1: row.prev1,
                next: row.next,
                delta: Math.min(1_000_000, Math.max(1, row.count)),
            });
        }
        return { userWords, entries };
    }

    const replayData = buildReplayData(MAX_USER_WORDS, 10000);

    // --- Spec pool construction -----------------------------------------------------

    const shortCandidates = uniqueWords.filter((w) => {
        const c = countCp(w);
        return c >= 2 && c < WORD_LONG_MIN_LETTERS;
    });
    const longCandidates = uniqueWords.filter((w) => {
        const c = countCp(w);
        return c >= WORD_LONG_MIN_LETTERS && c <= MAX_WORD_CHARS;
    });
    const shortSelected = shuffledCopy(shortCandidates, mulberry32(seedFor(opts.seed, "select-short"))).slice(
        0,
        opts.sampleWords,
    );
    const longSelected = shuffledCopy(longCandidates, mulberry32(seedFor(opts.seed, "select-long"))).slice(
        0,
        opts.sampleWords,
    );
    if (shortSelected.length === 0) fail("heldout has no short candidate words");
    if (longSelected.length === 0) fail("heldout has no long candidate words");

    function makeUnknownLong(base: string): string {
        const cps = Array.from(base);
        const tried: string[] = [];
        if (cps.length < MAX_WORD_CHARS) tried.push(cps.join("") + cps[cps.length - 1]!);
        if (cps.length >= 2) {
            const swapped = cps.slice();
            const last = swapped[swapped.length - 1]!;
            swapped[swapped.length - 1] = swapped[swapped.length - 2]!;
            swapped[swapped.length - 2] = last;
            tried.push(swapped.join(""));
        }
        for (let k = 0; k < 8; k++) {
            const ch = alphabetChars[(k * 7 + 3) % alphabetChars.length]!;
            if (ch === cps[cps.length - 1]) continue;
            const replaced = cps.slice();
            replaced[replaced.length - 1] = ch;
            tried.push(replaced.join(""));
        }
        for (const cand of tried) {
            if (cand === base) continue;
            const cc = countCp(cand);
            if (cc < WORD_LONG_MIN_LETTERS || cc > MAX_WORD_CHARS) continue;
            if (!lexiconKeys.has(foldText(cand))) return cand;
        }
        const cur = cps.slice();
        for (let k = 0; k < alphabetChars.length * 2 && cur.length < MAX_WORD_CHARS; k++) {
            cur.push(alphabetChars[(k * 5) % alphabetChars.length]!);
            const cand = cur.join("");
            if (cand !== base && !lexiconKeys.has(foldText(cand))) return cand;
        }
        return cur.join("");
    }

    function makeWord32(base: string): string {
        const baseCps = Array.from(base);
        const cps: string[] = [];
        while (cps.length < MAX_WORD_CHARS) cps.push(baseCps[cps.length % baseCps.length]!);
        let cand = cps.join("");
        if (!lexiconKeys.has(foldText(cand))) return cand;
        for (const ch of alphabetChars) {
            cps[MAX_WORD_CHARS - 1] = ch;
            cand = cps.join("");
            if (!lexiconKeys.has(foldText(cand))) return cand;
        }
        return cand;
    }

    function hasNonAscii(text: string): boolean {
        for (const ch of text) {
            const cp = ch.codePointAt(0)!;
            if (cp > 0x7f) return true;
        }
        return false;
    }

    const emptyBytes = new Uint8Array(1);
    const emptyPtr = ptr(emptyBytes);
    const encoder = new TextEncoder();
    function mkBytes(text: string): BytesRef {
        if (text.length === 0) return { bytes: emptyBytes, len: 0, blen: 0n, p: emptyPtr };
        const bytes = encoder.encode(text);
        return { bytes, len: bytes.length, blen: BigInt(bytes.length), p: ptr(bytes) };
    }
    const suggestSpec = (
        word: string,
        prev1: string,
        prev2: string,
        maxEdits: number,
        want: boolean,
    ): SuggestSpec => ({
        word: mkBytes(word),
        prev1: mkBytes(prev1),
        prev2: mkBytes(prev2),
        maxEdits,
        want: want ? 1 : 0,
    });
    const policyMaxEdits = (word: string): number =>
        countCp(word) >= WORD_LONG_MIN_LETTERS ? WORD_MAX_EDITS_LONG : WORD_MAX_EDITS_SHORT;

    const typingShort: SuggestSpec[] = [];
    const typingLong: SuggestSpec[] = [];
    const typingNoCtx: SuggestSpec[] = [];
    for (const word of [...shortSelected, ...longSelected]) {
        const occ = occByWord.get(word)!;
        const cps = Array.from(word);
        for (let len = 1; len <= cps.length; len++) {
            const prefix = cps.slice(0, len).join("");
            const cp = len;
            const maxEdits = cp >= WORD_LONG_MIN_LETTERS ? WORD_MAX_EDITS_LONG : WORD_MAX_EDITS_SHORT;
            const want = cp >= MIN_CORRECTION_SCALARS;
            const spec = suggestSpec(prefix, occ.prev1, occ.prev2, maxEdits, want);
            if (cp >= WORD_LONG_MIN_LETTERS) typingLong.push(spec);
            else typingShort.push(spec);
            typingNoCtx.push(suggestSpec(prefix, "", "", maxEdits, want));
        }
    }
    if (typingShort.length === 0) fail("no short typing specs");
    if (typingLong.length === 0) fail("no long typing specs");

    const knownLongSelected = longSelected.filter((w) => lexiconKeys.has(foldText(w)));
    if (knownLongSelected.length === 0) fail("heldout has no known long words");
    const knownLong = knownLongSelected.map((word) => {
        const occ = occByWord.get(word)!;
        return suggestSpec(word, occ.prev1, occ.prev2, WORD_MAX_EDITS_LONG, true);
    });

    const unknownLong: SuggestSpec[] = [];
    const unknownLongWant0: SuggestSpec[] = [];
    for (const word of longSelected) {
        const occ = occByWord.get(word)!;
        const unknown = makeUnknownLong(word);
        unknownLong.push(suggestSpec(unknown, occ.prev1, occ.prev2, WORD_MAX_EDITS_LONG, true));
        unknownLongWant0.push(suggestSpec(unknown, occ.prev1, occ.prev2, WORD_MAX_EDITS_LONG, false));
    }

    interface UnicodeEntry {
        word: string;
        prev1: string;
        prev2: string;
    }
    const unicodeEntries: UnicodeEntry[] = [];
    const unicodeSeen = new Set<string>();
    for (const word of longSelected) {
        if (!hasNonAscii(word)) continue;
        if (unicodeSeen.has(word)) continue;
        unicodeSeen.add(word);
        const occ = occByWord.get(word)!;
        unicodeEntries.push({ word, prev1: occ.prev1, prev2: occ.prev2 });
    }
    if (unicodeEntries.length < 8) {
        const nonAscii = alphabetChars.filter((ch) => ch.codePointAt(0)! > 0x7f);
        const extras = nonAscii.length > 0 ? nonAscii : ["\u00e9", "\u00f1", "\u00fc"];
        let k = 0;
        for (const word of longSelected) {
            if (unicodeEntries.length >= Math.max(8, opts.sampleWords)) break;
            const cps = Array.from(word);
            const ch = extras[k % extras.length]!;
            k += 1;
            let cand: string;
            if (cps.length < MAX_WORD_CHARS) {
                cand = word + ch;
            } else {
                const replaced = cps.slice();
                replaced[replaced.length - 1] = ch;
                cand = replaced.join("");
            }
            if (unicodeSeen.has(cand)) continue;
            unicodeSeen.add(cand);
            const occ = occByWord.get(word)!;
            unicodeEntries.push({ word: cand, prev1: occ.prev1, prev2: occ.prev2 });
        }
    }
    const unicodeLong = unicodeEntries.map((entry) => {
        let word = entry.word;
        if (lexiconKeys.has(foldText(word))) word = makeUnknownLong(word);
        const maxEdits = policyMaxEdits(word);
        return suggestSpec(word, entry.prev1, entry.prev2, maxEdits, true);
    });

    const word32: SuggestSpec[] = longSelected.map((word) => {
        const occ = occByWord.get(word)!;
        return suggestSpec(makeWord32(word), occ.prev1, occ.prev2, WORD_MAX_EDITS_LONG, true);
    });

    const ctxPairs: Array<{ prev: string; current: string }> = [];
    const ctxPairSeen = new Set<string>();
    for (const sentence of sentences) {
        for (let i = 2; i < sentence.length; i++) {
            const prev = sentence[i - 2]!;
            const current = sentence[i - 1]!;
            if (!usableToken(prev) || !usableToken(current)) continue;
            const key = `${prev}\u0000${current}`;
            if (ctxPairSeen.has(key)) continue;
            ctxPairSeen.add(key);
            ctxPairs.push({ prev, current });
            if (ctxPairs.length >= 2048) break;
        }
        if (ctxPairs.length >= 2048) break;
    }
    if (ctxPairs.length === 0) fail("heldout has no two-word contexts");
    const nextCtx: NextSpec[] = ctxPairs.map((pair) => ({
        prev: mkBytes(pair.prev),
        current: mkBytes(pair.current),
    }));

    const bareWordsList: string[] = [];
    const bareSeen = new Set<string>();
    for (const sentence of sentences) {
        for (const word of sentence) {
            if (!usableToken(word) || bareSeen.has(word)) continue;
            bareSeen.add(word);
            bareWordsList.push(word);
            if (bareWordsList.length >= 2048) break;
        }
        if (bareWordsList.length >= 2048) break;
    }
    const bareShuffled = shuffledCopy(bareWordsList, mulberry32(seedFor(opts.seed, "bare-words")));
    const nextBare: NextSpec[] = bareShuffled.slice(0, 1024).map((word) => ({
        prev: mkBytes(""),
        current: mkBytes(word),
    }));
    const nextEmpty: NextSpec[] = [{ prev: mkBytes(""), current: mkBytes("") }];

    const synthRng = mulberry32(seedFor(opts.seed, "synthetic"));
    const nextUnknownBare: NextSpec[] = [];
    for (let i = 0; i < 64; i++) {
        nextUnknownBare.push({
            prev: mkBytes(""),
            current: mkBytes(randomSynthWord(synthRng, 4, 12)),
        });
    }

    const knownWordSample = shuffledCopy(
        lexiconWords,
        mulberry32(seedFor(opts.seed, "known-words")),
    ).slice(0, 256);
    const knownWords: BytesRef[] = knownWordSample.map((word) => mkBytes(word));
    const unknownWords: BytesRef[] = [];
    for (let i = 0; i < 64; i++) {
        unknownWords.push(mkBytes(randomSynthWord(synthRng, 4, 12)));
    }

    const need = opts.warmup + opts.iterations;
    const mutationOpsSelected = opts.ops.some((op) => MUTATING_OPS.has(op));
    let learnBigramPool: LearnSpec[] = [];
    let learnTrigramPool: LearnSpec[] = [];
    let userAddPool: BytesRef[] = [];
    let afterUserAddPool: BytesRef[] = [];
    let fixedUpdateLearn: LearnSpec | null = null;
    if (mutationOpsSelected) {
        const madeKeys = new Set<string>();
        for (let i = 0; i < need; i++) {
            let a = "";
            let b = "";
            let key = "";
            for (let attempt = 0; attempt < 1000; attempt++) {
                a = randomSynthWord(synthRng, 3, 9);
                b = randomSynthWord(synthRng, 3, 9);
                key = `\u0000${foldText(a)}\u0000${foldText(b)}`;
                if (!madeKeys.has(key)) break;
            }
            madeKeys.add(key);
            learnBigramPool.push({
                prev2: mkBytes(""),
                prev1: mkBytes(a),
                next: mkBytes(b),
                delta: 1,
            });
        }
        const triKeys = new Set<string>();
        for (let i = 0; i < need; i++) {
            let a = "";
            let b = "";
            let c = "";
            let key = "";
            for (let attempt = 0; attempt < 1000; attempt++) {
                a = randomSynthWord(synthRng, 3, 9);
                b = randomSynthWord(synthRng, 3, 9);
                c = randomSynthWord(synthRng, 3, 9);
                key = `${foldText(a)}\u0000${foldText(b)}\u0000${foldText(c)}`;
                if (!triKeys.has(key)) break;
            }
            triKeys.add(key);
            learnTrigramPool.push({
                prev2: mkBytes(a),
                prev1: mkBytes(b),
                next: mkBytes(c),
                delta: 1,
            });
        }
        for (let i = 0; i < need; i++) {
            userAddPool.push(mkBytes(randomSynthWord(synthRng, 6, 12)));
        }
        for (let i = 0; i < need; i++) {
            afterUserAddPool.push(mkBytes(randomSynthWord(synthRng, 6, 12)));
        }
        const fu = randomSynthWord(synthRng, 4, 8);
        const fv = randomSynthWord(synthRng, 4, 8);
        fixedUpdateLearn = {
            prev2: mkBytes(""),
            prev1: mkBytes(fu),
            next: mkBytes(fv),
            delta: 1,
        };
    }

    // --- Engine binding -------------------------------------------------------------

    const lib = dlopen(opts.lib, {
        blood_thread_enter: { args: [], returns: FFIType.i32 },
        blood_thread_leave: { args: [], returns: FFIType.void },
        blood_last_trap_code: { args: [], returns: FFIType.i32 },
        blood_last_trap_msg: { args: [], returns: FFIType.cstring },
        teclado_blood_init: { args: [FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i64 },
        teclado_blood_close: { args: [FFIType.u64], returns: FFIType.void },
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
        teclado_blood_is_known: {
            args: [FFIType.u64, FFIType.ptr, FFIType.u64],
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
        teclado_blood_learn_clear: { args: [FFIType.u64], returns: FFIType.i64 },
        teclado_blood_user_add: {
            args: [FFIType.u64, FFIType.ptr, FFIType.u64],
            returns: FFIType.i64,
        },
        teclado_blood_user_clear: { args: [FFIType.u64], returns: FFIType.i64 },
        teclado_blood_set_personalization: {
            args: [FFIType.u64, FFIType.u32],
            returns: FFIType.i64,
        },
    });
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
    const outBuf = new Uint8Array(OUT_CAP_BYTES);
    const outPtr = ptr(outBuf);
    const outCapBig = BigInt(outBuf.length);

    const suggestInvoke = (spec: SuggestSpec): bigint =>
        lib.symbols.teclado_blood_suggest_ex_ctx(
            handle,
            spec.word.p,
            spec.word.blen,
            spec.prev1.p,
            spec.prev1.blen,
            spec.prev2.p,
            spec.prev2.blen,
            spec.maxEdits,
            spec.want,
            outPtr,
            outCapBig,
        );
    const nextInvoke = (spec: NextSpec): bigint =>
        lib.symbols.teclado_blood_next_words(
            handle,
            spec.prev.p,
            spec.prev.blen,
            spec.current.p,
            spec.current.blen,
            outPtr,
            outCapBig,
        );
    const isKnownInvoke = (spec: BytesRef): bigint =>
        lib.symbols.teclado_blood_is_known(handle, spec.p, spec.blen);
    const learnInvoke = (spec: LearnSpec): bigint =>
        lib.symbols.teclado_blood_learn(
            handle,
            spec.prev2.p,
            spec.prev2.blen,
            spec.prev1.p,
            spec.prev1.blen,
            spec.next.p,
            spec.next.blen,
            spec.delta,
        );
    const userAddInvoke = (spec: BytesRef): bigint =>
        lib.symbols.teclado_blood_user_add(handle, spec.p, spec.blen);
    const setPersonalizationInvoke = (spec: number): bigint =>
        lib.symbols.teclado_blood_set_personalization(handle, spec);

    function setPersonalization(enabled: boolean): void {
        lib.symbols.teclado_blood_set_personalization(handle, enabled ? 1 : 0);
    }

    interface Recorder {
        add(rc: number, outLen: number, hasOutput: boolean): void;
        hex(): string;
    }
    function makeRecorder(): Recorder {
        const hasher = new Bun.CryptoHasher("sha256");
        const scratch = new Uint8Array(8);
        const view = new DataView(scratch.buffer);
        return {
            add(rc: number, outLen: number, hasOutput: boolean): void {
                view.setInt32(0, rc, true);
                view.setInt32(4, outLen, true);
                hasher.update(scratch);
                if (hasOutput && outLen > 0) hasher.update(outBuf.subarray(0, outLen));
            },
            hex(): string {
                return hasher.digest("hex");
            },
        };
    }

    function measureOp<T>(
        name: string,
        specs: T[],
        invoke: (spec: T) => bigint,
        hasOutput: boolean,
        pre?: (k: number) => void,
    ): OpStats {
        if (specs.length === 0) fail(`empty spec pool for ${name}`);
        const rec = makeRecorder();
        const checkRc = (raw: bigint): number => {
            const rc = Number(raw);
            if (rc === -2) fail(`${name}: output buffer too small`);
            return rc;
        };
        for (let i = 0; i < opts.warmup; i++) {
            const spec = specs[i % specs.length]!;
            if (pre) pre(i);
            checkRc(invoke(spec));
        }
        const lat = new Float64Array(opts.iterations);
        let errors = 0;
        for (let i = 0; i < opts.iterations; i++) {
            const spec = specs[(opts.warmup + i) % specs.length]!;
            if (pre) pre(opts.warmup + i);
            const t0 = Bun.nanoseconds();
            const raw = invoke(spec);
            const dt = Bun.nanoseconds() - t0;
            lat[i] = dt;
            const rc = checkRc(raw);
            if (rc < 0) errors += 1;
            const outLen = hasOutput && rc > 0 ? rc : 0;
            rec.add(rc, outLen, hasOutput);
        }
        return buildStats(lat, errors, rec.hex());
    }

    function applyScenario(name: ScenarioName, record: boolean): ScenarioSetup {
        const cfg = SCENARIO_CFG[name];
        setPersonalization(true);
        const tStart = Bun.nanoseconds();
        lib.symbols.teclado_blood_user_clear(handle);
        lib.symbols.teclado_blood_learn_clear(handle);
        const clearNs = Bun.nanoseconds() - tStart;
        const userWords = replayData.userWords.slice(0, cfg.userWords);
        const entries = replayData.entries.slice(0, cfg.learnedRows);
        let userStats: OpStats | null = null;
        let learnStats: OpStats | null = null;
        if (record && userWords.length > 0) {
            const lat = new Float64Array(userWords.length);
            const rec = makeRecorder();
            for (let i = 0; i < userWords.length; i++) {
                const bytes = encoder.encode(userWords[i]!);
                const blen = BigInt(bytes.length);
                const p = ptr(bytes);
                const st = Bun.nanoseconds();
                const raw = lib.symbols.teclado_blood_user_add(handle, p, blen);
                lat[i] = Bun.nanoseconds() - st;
                rec.add(Number(raw), 0, false);
            }
            userStats = buildStats(lat, 0, rec.hex());
        } else {
            for (const word of userWords) {
                const bytes = encoder.encode(word);
                lib.symbols.teclado_blood_user_add(handle, ptr(bytes), BigInt(bytes.length));
            }
        }
        if (record && entries.length > 0) {
            const lat = new Float64Array(entries.length);
            const rec = makeRecorder();
            for (let i = 0; i < entries.length; i++) {
                const entry = entries[i]!;
                const p2 = entry.prev2.length > 0 ? encoder.encode(entry.prev2) : null;
                const p1 = encoder.encode(entry.prev1);
                const nx = encoder.encode(entry.next);
                const p2len = BigInt(p2 !== null ? p2.length : 0);
                const p1len = BigInt(p1.length);
                const nxlen = BigInt(nx.length);
                const p2p = p2 !== null ? ptr(p2) : emptyPtr;
                const p1p = ptr(p1);
                const nxp = ptr(nx);
                const st = Bun.nanoseconds();
                const raw = lib.symbols.teclado_blood_learn(
                    handle,
                    p2p,
                    p2len,
                    p1p,
                    p1len,
                    nxp,
                    nxlen,
                    entry.delta,
                );
                lat[i] = Bun.nanoseconds() - st;
                rec.add(Number(raw), 0, false);
            }
            learnStats = buildStats(lat, 0, rec.hex());
        } else {
            for (const entry of entries) {
                const p2 = entry.prev2.length > 0 ? encoder.encode(entry.prev2) : null;
                const p1 = encoder.encode(entry.prev1);
                const nx = encoder.encode(entry.next);
                lib.symbols.teclado_blood_learn(
                    handle,
                    p2 !== null ? ptr(p2) : emptyPtr,
                    BigInt(p2 !== null ? p2.length : 0),
                    ptr(p1),
                    BigInt(p1.length),
                    ptr(nx),
                    BigInt(nx.length),
                    entry.delta,
                );
            }
        }
        const totalNs = Bun.nanoseconds() - tStart;
        setPersonalization(cfg.personalized);
        return { totalNs, clearNs, userStats, learnStats };
    }

    const selectedOps = ALL_OPS.filter((op) => opts.ops.includes(op));
    const readOps = selectedOps.filter((op) => !MUTATING_OPS.has(op));
    const mutationOps = selectedOps.filter((op) => MUTATING_OPS.has(op));

    function runReadOp(op: OpName): OpStats | null {
        switch (op) {
            case "suggest_ctx_typing_short":
                return measureOp(op, typingShort, suggestInvoke, true);
            case "suggest_ctx_typing_long":
                return measureOp(op, typingLong, suggestInvoke, true);
            case "suggest_ctx_typing_noctx":
                return measureOp(op, typingNoCtx, suggestInvoke, true);
            case "suggest_ctx_known_long":
                return measureOp(op, knownLong, suggestInvoke, true);
            case "suggest_ctx_unknown_long":
                return measureOp(op, unknownLong, suggestInvoke, true);
            case "suggest_ctx_unknown_long_want0":
                return measureOp(op, unknownLongWant0, suggestInvoke, true);
            case "suggest_ctx_unicode_long":
                if (unicodeLong.length === 0) fail("no unicode long specs");
                return measureOp(op, unicodeLong, suggestInvoke, true);
            case "suggest_ctx_32cp":
                return measureOp(op, word32, suggestInvoke, true);
            case "next_words_ctx":
                return measureOp(op, nextCtx, nextInvoke, true);
            case "next_words_bare":
                return measureOp(op, nextBare, nextInvoke, true);
            case "next_words_unknown_bare":
                return measureOp(op, nextUnknownBare, nextInvoke, true);
            case "next_words_empty":
                return measureOp(op, nextEmpty, nextInvoke, true);
            case "is_known_known":
                return measureOp(op, knownWords, isKnownInvoke, false);
            case "is_known_unknown":
                return measureOp(op, unknownWords, isKnownInvoke, false);
            case "set_personalization":
                return measureOp(op, [1, 0], setPersonalizationInvoke, false);
            default:
                fail(`not a read op: ${op}`);
        }
    }

    function runMutationOp(op: OpName, scenario: ScenarioName): OpStats | null {
        switch (op) {
            case "learn_update": {
                applyScenario(scenario, false);
                if (fixedUpdateLearn === null) fail("missing fixed learn spec");
                return measureOp(op, [fixedUpdateLearn], learnInvoke, false);
            }
            case "learn_bigram_new": {
                applyScenario(scenario, false);
                return measureOp(op, learnBigramPool, learnInvoke, false);
            }
            case "learn_trigram_new": {
                applyScenario(scenario, false);
                return measureOp(op, learnTrigramPool, learnInvoke, false);
            }
            case "user_add": {
                applyScenario(scenario, false);
                return measureOp(op, userAddPool, userAddInvoke, false);
            }
            case "suggest_after_learn": {
                applyScenario(scenario, false);
                if (fixedUpdateLearn === null) fail("missing fixed learn spec");
                const fixed = fixedUpdateLearn;
                return measureOp(op, [unknownLong[0]!], suggestInvoke, true, () => {
                    lib.symbols.teclado_blood_learn(
                        handle,
                        fixed.prev2.p,
                        fixed.prev2.blen,
                        fixed.prev1.p,
                        fixed.prev1.blen,
                        fixed.next.p,
                        fixed.next.blen,
                        fixed.delta,
                    );
                });
            }
            case "suggest_after_user_add": {
                applyScenario(scenario, false);
                return measureOp(op, [knownLong[0]!], suggestInvoke, true, (k) => {
                    const word = afterUserAddPool[k % afterUserAddPool.length]!;
                    lib.symbols.teclado_blood_user_add(handle, word.p, word.blen);
                });
            }
            default:
                fail(`not a mutation op: ${op}`);
        }
    }

    interface ScenarioOut {
        personalization: boolean;
        user_words: number;
        learned_rows: number;
        setup_ms: number;
        replay_clear_ms?: number;
        replay_total_ms?: number;
        ops: Record<string, OpStats>;
        skipped: Record<string, string>;
    }

    const scenarioResults: Record<string, ScenarioOut> = {};
    for (const scenario of opts.scenarios) {
        const cfg = SCENARIO_CFG[scenario];
        const setup = applyScenario(scenario, true);
        const out: ScenarioOut = {
            personalization: cfg.personalized,
            user_words: cfg.userWords,
            learned_rows: cfg.learnedRows,
            setup_ms: round(setup.totalNs / 1e6, 3),
            ops: {},
            skipped: {},
        };
        if (cfg.userWords > 0 || cfg.learnedRows > 0) {
            out.replay_clear_ms = round(setup.clearNs / 1e6, 3);
            out.replay_total_ms = round(setup.totalNs / 1e6, 3);
            if (setup.userStats !== null) out.ops["replay_user_add"] = setup.userStats;
            if (setup.learnStats !== null) out.ops["replay_learn"] = setup.learnStats;
        }
        for (const op of readOps) {
            const stats = runReadOp(op);
            if (stats !== null) out.ops[op] = stats;
            if (op === "set_personalization") setPersonalization(cfg.personalized);
        }
        if (mutationOps.length > 0) {
            if (!cfg.personalized) {
                for (const op of mutationOps) out.skipped[op] = "personalization off";
            } else {
                for (const op of mutationOps) {
                    const stats = runMutationOp(op, scenario);
                    if (stats !== null) out.ops[op] = stats;
                }
            }
        }
        scenarioResults[scenario] = out;
    }

    lib.symbols.teclado_blood_close(handle);
    lib.symbols.blood_thread_leave();

    // --- Output ---------------------------------------------------------------------

    const manifestPathOk = existsSync(manifestPath);
    let manifest: ManifestJson = {};
    if (manifestPathOk) {
        try {
            manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as ManifestJson;
        } catch {
            manifest = {};
        }
    }
    const enginePath = "src/engine.blood";
    const engineSha = existsSync(enginePath) ? sha256Bytes(readFileSync(enginePath)) : null;
    const libSha = sha256Bytes(readFileSync(opts.lib));
    const result = {
        schema: "bloodboard-latency-bench-v1",
        label: opts.label,
        generated_at: new Date().toISOString(),
        lang: opts.lang,
        pack: {
            dir: basename(opts.pack),
            id: manifest.id ?? null,
            version: manifest.version ?? null,
            manifest_sha256: manifestPathOk ? sha256Bytes(readFileSync(manifestPath)) : null,
            rules_sha256: sha256Bytes(readFileSync(rulesPath)),
            lexicon_sha256: sha256Bytes(readFileSync(lexiconPath)),
            ngrams_sha256: sha256Bytes(readFileSync(ngramsPath)),
            lexicon_words: lexiconWords.length,
        },
        heldout: {
            file: basename(opts.heldout),
            sha256: sha256Bytes(readFileSync(opts.heldout)),
            sentences: sentences.length,
        },
        lib: { file: basename(opts.lib), sha256: libSha },
        source: { engine_blood_sha256: engineSha },
        env: {
            bun: Bun.version,
            platform: process.platform,
            arch: process.arch,
            cpu: cpus()[0]?.model?.trim() ?? "unknown",
        },
        config: {
            iterations: opts.iterations,
            warmup: opts.warmup,
            sample_words: opts.sampleWords,
            seed: opts.seed,
            scenarios: opts.scenarios,
            ops: selectedOps,
            out_cap_bytes: OUT_CAP_BYTES,
            percentile: "nearest-rank",
            timing_unit: "us",
            timing_scope: "FFI call only; input encoding and output hashing outside",
            note:
                "Host measurement, not an Android device. Outputs contain only aggregates, " +
                "counters and SHA-256 digests of returned wire bytes; no input words are stored.",
        },
        scenarios: scenarioResults,
    };

    mkdirSync(opts.outDir, { recursive: true });
    const jsonPath = join(opts.outDir, `${opts.label}.json`);
    writeFileSync(jsonPath, JSON.stringify(result, null, 2) + "\n");

    const md: string[] = [];
    md.push(`# Latency benchmark ${opts.label}`, "");
    md.push(`- Generated: ${result.generated_at}`);
    md.push(`- Language: ${opts.lang}`);
    md.push(`- Pack: ${result.pack.dir} ${result.pack.id ?? "?"} ${result.pack.version ?? "?"} (manifest sha256 ${result.pack.manifest_sha256 ?? "n/a"})`);
    md.push(`- Lib: ${result.lib.file} sha256 ${libSha}`);
    md.push(`- Engine source: ${enginePath} sha256 ${engineSha ?? "n/a"}`);
    md.push(`- Heldout: ${result.heldout.file} sha256 ${result.heldout.sha256} (${result.heldout.sentences} sentences)`);
    md.push(`- Env: Bun ${result.env.bun}, ${result.env.platform}/${result.env.arch}, CPU ${result.env.cpu}`);
    md.push(
        `- Config: iterations=${opts.iterations} warmup=${opts.warmup} sample_words=${opts.sampleWords} seed=${opts.seed} ` +
            `scenarios=${opts.scenarios.join(",")}`,
    );
    md.push(
        `- Note: host measurement (not Android device); latencies in microseconds, nearest-rank percentiles; ` +
            `only the FFI call is timed; output sha256 is 16 hex chars (full digest in JSON). No input words are recorded.`,
    );
    md.push("");
    const hashShort = (hex: string): string => hex.slice(0, 16);
    for (const scenario of opts.scenarios) {
        const sc = scenarioResults[scenario]!;
        md.push(`## Scenario \`${scenario}\``, "");
        md.push(
            `- personalization=${sc.personalization} user_words=${sc.user_words} learned_rows=${sc.learned_rows} ` +
                `setup_ms=${sc.setup_ms}`,
        );
        if (sc.replay_total_ms !== undefined) {
            md.push(`- replay_total_ms=${sc.replay_total_ms} replay_clear_ms=${sc.replay_clear_ms ?? 0}`);
        }
        if (Object.keys(sc.skipped).length > 0) {
            md.push(`- skipped: ${Object.entries(sc.skipped).map(([k, v]) => `${k} (${v})`).join(", ")}`);
        }
        md.push("");
        md.push(
            "| op | n | p50 | p95 | p99 | max | mean | >1ms | >5ms | >10ms | >50ms | errors | out sha256 |",
        );
        md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |");
        for (const [op, stats] of Object.entries(sc.ops)) {
            md.push(
                `| ${op} | ${stats.n} | ${stats.p50_us} | ${stats.p95_us} | ${stats.p99_us} | ${stats.max_us} | ` +
                    `${stats.mean_us} | ${stats.over_1ms} | ${stats.over_5ms} | ${stats.over_10ms} | ` +
                    `${stats.over_50ms} | ${stats.errors} | ${hashShort(stats.output_sha256)} |`,
            );
        }
        md.push("");
    }
    const mdPath = join(opts.outDir, `${opts.label}.md`);
    writeFileSync(mdPath, md.join("\n") + "\n");
    console.log(`wrote ${jsonPath}`);
    console.log(`wrote ${mdPath}`);
}

try {
    main();
} catch (error) {
    if (error instanceof BenchError) {
        console.error(`bench_latency: ${error.message}`);
        process.exit(1);
    }
    throw error;
}
