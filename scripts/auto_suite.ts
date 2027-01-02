// Deterministic negative/valid `auto` suite for the BloodBoard core packs.
//
// Replaces the untracked K11a harness (`k11_harness.ts`) with a versioned,
// language-generic script over the C ABI (`teclado_blood_suggest_ex` and
// `teclado_blood_suggest_ex_ctx`). A fixed seed drives the same deterministic
// sample: 1-edit typos (500), 2-edit typos (300), valid exact words (200),
// valid words with accents stripped (200), ES-only valid words with tildes
// stripped (200), random 2/3-word concatenations (200) and the 1-edit set
// repeated under six previous-word contexts.
//
// Metrics per group: C coverage, original in top1/top3, auto fired, auto
// correct (auto text == original), autoBAD (auto text != original), auto with
// distance > 1, and the savings that a correct auto gives the user:
//   keystrokes_saved = OSA(input surface, auto text) per correct auto with a
//                      different surface (one key per edit, lower bound)
//   bits_saved       = keystrokes_saved * log2(alphabet_size) (uniform key
//                      uncertainty estimate over the language alphabet)
//   bad_auto_keystrokes = OSA(input, auto text) summed over autoBAD cases
//
// Valid words whose restored form keeps the same letters without diacritics
// (ES marks/Ñ, RU й/ё) count as correct restorations, not autoBAD.
//
// Usage (from teclado_blood_core/):
//   bun scripts/auto_suite.ts --lib <so> --pack <dir> --lang <es|en|ru> --out <dir>
//     [--history <heldout.tsv>] [--history-permille 1..999]
//
// With `--history`, the heldout TSV is split with the same deterministic rule and
// history feed as `eval_personalization.ts` (history stream only), learned into the
// engine after `set_personalization(1)` and before running the cases; the JSON gains
// a `personalization` block with the split hashes/counts. Without the flag the
// engine stays empty and the outputs are byte-identical to the clean run.
//
// Outputs `auto-suite.json` and `auto-suite.md` in <dir>; no timestamps or host
// paths are written, so two runs with the same inputs produce identical bytes.

import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
    feedHistoryLearn,
    makeTokenizer,
    parseHeldoutSentences,
    sha256Hex as sha256HistoryHex,
    splitHeldout,
} from "./eval_personalization_lib";

const SEED = 20261225;

const ALPHABETS: Record<string, string[]> = {
    es: [..."abcdefghijklmnñopqrstuvwxyz"],
    en: [..."abcdefghijklmnopqrstuvwxyz"],
    ru: [..."абвгдеёжзийклмнопрстуфхцчшщъыьэюя"],
};

const PREV_CONTEXTS: Record<string, string[]> = {
    es: ["el", "la", "un", "una", "de", "que"],
    en: ["the", "a", "an", "of", "to", "and"],
    ru: ["и", "в", "не", "на", "я", "что"],
};

const FIXED_WORDS: Record<string, string[]> = {
    es: [
        "buenosdias",
        "holamundo",
        "vamosalacasa",
        "porejemplo",
        "megustaelteclado",
        "porfavor",
        "cancion",
        "nino",
        "musica",
        "pinguino",
        "vion",
    ],
    en: ["helllo", "wrold", "dont", "doesnt", "hello"],
    ru: ["приветт", "пажалуйста", "всее", "всёе", "привет"],
};

const ONE_LENGTHS = [4, 5, 6, 7, 10];
const TWO_LENGTHS = [6, 7, 10];

interface RulesJson {
    word_chars: string;
    fold: Array<{ from: string; to: string }>;
    plural_rules?: Array<{ from: string; to: string }>;
}

interface Options {
    lib: string;
    pack: string;
    lang: string;
    outDir: string;
    history: string | null;
    historyPermille: number;
}

class SuiteError extends Error {}

function fail(message: string): never {
    throw new SuiteError(message);
}

function parseArgs(): Options {
    const args = Bun.argv.slice(2);
    const values: Record<string, string> = {};
    const allowed = new Set(["lib", "pack", "lang", "out", "history", "history-permille"]);
    for (let i = 0; i < args.length; i += 2) {
        const key = args[i];
        if (!key || !key.startsWith("--")) fail(`unexpected argument: ${key ?? "(none)"}`);
        const name = key.slice(2);
        if (!allowed.has(name)) fail(`unknown option: ${key}`);
        const value = args[i + 1];
        if (value === undefined || value.startsWith("--")) fail(`missing value for ${key}`);
        values[name] = value;
    }
    for (const required of ["lib", "pack", "lang", "out"]) {
        if (!values[required]) fail(`missing --${required}`);
    }
    if (!ALPHABETS[values.lang]) fail(`unknown --lang: ${values.lang} (expected es, en or ru)`);
    let historyPermille = 500;
    if (values["history-permille"] !== undefined) {
        if (!values.history) fail("--history-permille requires --history");
        const raw = values["history-permille"]!;
        if (!/^\d+$/.test(raw)) fail("--history-permille must be an integer in 1..999");
        historyPermille = Number.parseInt(raw, 10);
        if (historyPermille < 1 || historyPermille > 999) fail("--history-permille must be in 1..999");
    }
    return {
        lib: values.lib,
        pack: values.pack,
        lang: values.lang,
        outDir: values.out,
        history: values.history ?? null,
        historyPermille,
    };
}

function sha256Hex(text: string): string {
    return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

function sha256Bytes(bytes: Uint8Array): string {
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function osa(xs: string[], ys: string[]): number {
    const n = xs.length;
    const m = ys.length;
    const d: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
    for (let i = 0; i <= n; i++) d[i]![0] = i;
    for (let j = 0; j <= m; j++) d[0]![j] = j;
    for (let i = 1; i <= n; i++) {
        for (let j = 1; j <= m; j++) {
            const cost = xs[i - 1] === ys[j - 1] ? 0 : 1;
            let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
            if (i > 1 && j > 1 && xs[i - 1] === ys[j - 2] && xs[i - 2] === ys[j - 1]) {
                v = Math.min(v, d[i - 2]![j - 2]! + 1);
            }
            d[i]![j] = v;
        }
    }
    return d[n]![m]!;
}

interface Item {
    kind: string;
    text: string;
    score: number;
    auto: boolean;
    origin: string;
}

interface CaseRec {
    input: string;
    original: string;
    kind: string;
    baseLen: number;
    c: Array<{ text: string; rc: number; freq: number; ctx: number; auto: boolean; dist: number }>;
    top1: string;
    originalInTop3: boolean;
    auto: boolean;
    autoText: string;
    autoCorrect: boolean;
    autoFalse: boolean;
}

interface Summary {
    total: number;
    cNonEmpty: number;
    origTop1: number;
    origTop3: number;
    auto: number;
    autoCorrect: number;
    autoFalse: number;
    autoFalseRatePct: number;
    autoRatePct: number;
    autoDistGt1: number;
    autoKeystrokesSaved: number;
    autoBitsSaved: number;
    badAutoKeystrokes: number;
}

function main(): void {
    const opts = parseArgs();
    const packAbs = resolve(opts.pack);
    const rulesPath = join(packAbs, "rules.json");
    const lexiconPath = join(packAbs, "lexicon.txt");
    const ngramsPath = join(packAbs, "ngrams.txt");
    const rulesText = readFileSync(rulesPath, "utf8");
    const lexiconText = readFileSync(lexiconPath, "utf8");
    const ngramsText = readFileSync(ngramsPath, "utf8");
    const rules = JSON.parse(rulesText) as RulesJson;
    const foldMap = new Map<string, string>();
    for (const pair of rules.fold) foldMap.set(pair.from, pair.to);
    const foldText = (text: string): string => {
        let out = "";
        for (const ch of text) out += foldMap.get(ch) ?? ch;
        return out;
    };
    const foldChars = (text: string): string[] => [...foldText(text)];
    const alphabet = ALPHABETS[opts.lang]!;
    const bitsPerKeystroke = Math.log2(alphabet.length);
    const pluralRules = rules.plural_rules ?? [];

    const lib = dlopen(opts.lib, {
        blood_thread_enter: { args: [], returns: FFIType.i32 },
        blood_thread_leave: { args: [], returns: FFIType.void },
        teclado_blood_init: { args: [FFIType.ptr, FFIType.u64, FFIType.ptr], returns: FFIType.i64 },
        teclado_blood_suggest_ex: {
            args: [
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
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const dirBytes = encoder.encode(packAbs);
    const handleBuf = new BigUint64Array(1);
    const enterRc = lib.symbols.blood_thread_enter();
    if (enterRc !== 0) fail(`blood_thread_enter returned ${enterRc}`);
    const initRc = lib.symbols.teclado_blood_init(ptr(dirBytes), BigInt(dirBytes.length), ptr(handleBuf));
    if (initRc !== 0n) fail(`teclado_blood_init failed rc=${initRc}`);
    const handle = handleBuf[0];
    const emptyBuf = new Uint8Array(1);
    let personalization: Record<string, unknown> | null = null;
    if (opts.history) {
        if (!existsSync(opts.history)) fail(`missing history file: ${opts.history}`);
        const historyText = readFileSync(opts.history, "utf8");
        const tokenize = makeTokenizer(new Set(Array.from(rules.word_chars.toLowerCase())), opts.lang === "en");
        const historySentences = parseHeldoutSentences(historyText, tokenize);
        if (historySentences.length === 0) fail("no history sentences with at least two tokens");
        const split = splitHeldout(historySentences, opts.historyPermille);
        if (lib.symbols.teclado_blood_set_personalization(handle, 1) !== 0n) {
            fail("teclado_blood_set_personalization(1) failed");
        }
        const feed = feedHistoryLearn((prev2, prev1, next, delta) => {
            const p2 = encoder.encode(prev2);
            const p1 = encoder.encode(prev1);
            const nx = encoder.encode(next);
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
        }, split.history);
        personalization = {
            history_file: opts.history.split("/").pop() ?? opts.history,
            history_sha256: sha256HistoryHex(historyText),
            split: split.stats,
            feed,
        };
    }
    let outBuf = new Uint8Array(65_536);

    function decodeItems(rc: number | bigint): Item[] {
        const text = decoder.decode(outBuf.subarray(0, Number(rc)));
        const items: Item[] = [];
        for (const line of text.split("\n")) {
            if (!line) continue;
            const f = line.split("\t");
            if (f.length !== 5) fail(`bad wire line: ${line}`);
            const origin = f[4]!;
            if (origin !== "p" && origin !== "u" && origin !== "l") fail("bad wire origin");
            items.push({ kind: f[0]!, text: f[1]!, score: Number(f[2]!), auto: f[3] === "1", origin });
        }
        return items;
    }

    function suggestEx(word: string, prev: string, maxEdits: number, want: boolean): Item[] {
        const wb = encoder.encode(word);
        const pb = encoder.encode(prev);
        for (let attempt = 0; attempt < 4; attempt++) {
            const rc = lib.symbols.teclado_blood_suggest_ex(
                handle,
                ptr(wb),
                BigInt(wb.length),
                pb.length > 0 ? ptr(pb) : ptr(emptyBuf),
                BigInt(pb.length),
                maxEdits,
                want ? 1 : 0,
                ptr(outBuf),
                BigInt(outBuf.length),
            );
            const rcN = Number(rc);
            if (rcN === -2) {
                outBuf = new Uint8Array(outBuf.length * 4);
                continue;
            }
            if (rcN < 0) fail(`suggest_ex rc=${rcN} word=${word}`);
            return decodeItems(rc);
        }
        fail("suggest_ex buffer growth exhausted");
    }

    function suggestExCtx(word: string, prev1: string, prev2: string, maxEdits: number, want: boolean): Item[] {
        const wb = encoder.encode(word);
        const p1 = encoder.encode(prev1);
        const p2 = encoder.encode(prev2);
        for (let attempt = 0; attempt < 4; attempt++) {
            const rc = lib.symbols.teclado_blood_suggest_ex_ctx(
                handle,
                ptr(wb),
                BigInt(wb.length),
                p1.length > 0 ? ptr(p1) : ptr(emptyBuf),
                BigInt(p1.length),
                p2.length > 0 ? ptr(p2) : ptr(emptyBuf),
                BigInt(p2.length),
                maxEdits,
                want ? 1 : 0,
                ptr(outBuf),
                BigInt(outBuf.length),
            );
            const rcN = Number(rc);
            if (rcN === -2) {
                outBuf = new Uint8Array(outBuf.length * 4);
                continue;
            }
            if (rcN < 0) fail(`suggest_ex_ctx rc=${rcN} word=${word}`);
            return decodeItems(rc);
        }
        fail("suggest_ex_ctx buffer growth exhausted");
    }

    // Engine correction budget: 4+ scalars get up to two edits (auto still gated at distance <= 1).
    function maxEditsFor(word: string): number {
        return [...word].length >= 4 ? 2 : 1;
    }

    function decodeScore(score: number): { rc: number; freq: number; ctx: number } {
        const rc = 100 - Math.floor(score / 1_000_000_000_000);
        const rem = score % 1_000_000_000_000;
        const freq = Math.floor(rem / 1000);
        const ctx = rem % 1000;
        return { rc, freq, ctx };
    }

    const lexWord: string[] = [];
    const lexFreq: number[] = [];
    const lexKeySet = new Set<string>();
    for (const rawLine of lexiconText.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        const parts = line.split("\t");
        if (parts.length !== 2) continue;
        const word = parts[0]!.trim();
        const freq = Number.parseInt(parts[1]!.trim(), 10);
        if (!Number.isFinite(freq)) continue;
        lexWord.push(word);
        lexFreq.push(freq);
        lexKeySet.add(foldText(word));
    }
    if (lexWord.length === 0) fail("empty lexicon");
    const pluralStems = (key: string): string[] => {
        const out: string[] = [];
        for (const rule of pluralRules) {
            if (key.endsWith(rule.from)) {
                const stem = key.slice(0, key.length - rule.from.length) + rule.to;
                if (stem.length > 0 && !out.includes(stem)) out.push(stem);
            }
        }
        return out;
    };
    const isKnown = (word: string): boolean => {
        const key = foldText(word);
        if (lexKeySet.has(key)) return true;
        return pluralStems(key).some((stem) => lexKeySet.has(stem));
    };

    const rng = mulberry32(SEED);
    const randInt = (n: number): number => Math.floor(rng() * n);

    function shuffle<T>(xs: T[]): T[] {
        for (let i = xs.length - 1; i > 0; i--) {
            const j = randInt(i + 1);
            const t = xs[i]!;
            xs[i] = xs[j]!;
            xs[j] = t;
        }
        return xs;
    }

    function mutateOnce(s: string): string {
        const cs = [...s];
        const len = cs.length;
        for (let tries = 0; tries < 20; tries++) {
            const type = randInt(4);
            if (type === 0) {
                const pos = randInt(len);
                let ch = alphabet[randInt(alphabet.length)]!;
                if (ch === cs[pos]) ch = alphabet[(alphabet.indexOf(ch) + 1) % alphabet.length]!;
                const r = cs.slice();
                r[pos] = ch;
                return r.join("");
            } else if (type === 1) {
                const pos = randInt(len);
                const r = cs.slice();
                r.splice(pos, 1);
                return r.join("");
            } else if (type === 2) {
                if (len < 2) continue;
                const pos = randInt(len - 1);
                if (cs[pos] === cs[pos + 1]) continue;
                const r = cs.slice();
                const t = r[pos]!;
                r[pos] = r[pos + 1]!;
                r[pos + 1] = t;
                return r.join("");
            } else {
                const pos = randInt(len + 1);
                const ch = alphabet[randInt(alphabet.length)]!;
                const r = cs.slice();
                r.splice(pos, 0, ch);
                return r.join("");
            }
        }
        const r = cs.slice();
        r[0] = alphabet[(alphabet.indexOf(r[0]!) + 1) % alphabet.length]!;
        return r.join("");
    }

    function editTypeOf(input: string, original: string): string {
        const a = [...foldText(input)];
        const b = [...foldText(original)];
        if (a.length === b.length) {
            let diffs = 0;
            for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diffs++;
            if (diffs === 0) return "accent";
            if (diffs === 1) return "sub";
            return diffs === 2 ? "maybe-trans" : "multi";
        }
        return Math.abs(a.length - b.length) === 1 ? "indel" : "multi";
    }

    function sampleByLength(len: number, n: number): string[] {
        const pool: string[] = [];
        for (let i = 0; i < lexWord.length; i++) {
            if ([...lexWord[i]!].length === len) pool.push(lexWord[i]!);
        }
        shuffle(pool);
        const out: string[] = [];
        for (let i = 0; i < n; i++) out.push(pool[i % pool.length]!);
        return out;
    }

    function runCase(
        input: string,
        original: string,
        kind: string,
        baseLen: number,
        prev: string,
        want: boolean,
        contextual: boolean,
    ): CaseRec {
        const items = contextual
            ? suggestExCtx(input, prev, "", maxEditsFor(input), want)
            : suggestEx(input, prev, maxEditsFor(input), want);
        const cItems = items.filter((it) => it.kind === "C");
        const c = cItems.map((it) => {
            const d = decodeScore(it.score);
            return {
                text: it.text,
                rc: d.rc,
                freq: d.freq,
                ctx: d.ctx,
                auto: it.auto,
                dist: osa(foldChars(input), foldChars(it.text)),
            };
        });
        const top1 = cItems[0]?.text ?? "";
        const auto = cItems.some((it) => it.auto);
        const autoText = cItems.find((it) => it.auto)?.text ?? "";
        return {
            input,
            original,
            kind,
            baseLen,
            c,
            top1,
            originalInTop3: cItems.some((it) => it.text === original),
            auto,
            autoText,
            autoCorrect: auto && autoText === original,
            autoFalse: auto && autoText !== original,
        };
    }

    function summarize(recs: CaseRec[]): Summary {
        const s: Summary = {
            total: recs.length,
            cNonEmpty: 0,
            origTop1: 0,
            origTop3: 0,
            auto: 0,
            autoCorrect: 0,
            autoFalse: 0,
            autoFalseRatePct: 0,
            autoRatePct: 0,
            autoDistGt1: 0,
            autoKeystrokesSaved: 0,
            autoBitsSaved: 0,
            badAutoKeystrokes: 0,
        };
        for (const r of recs) {
            if (r.c.length > 0) s.cNonEmpty++;
            if (r.c.length > 0 && r.c[0]!.text === r.original) s.origTop1++;
            if (r.originalInTop3) s.origTop3++;
            if (r.auto) {
                s.auto++;
                const autoItem = r.c.find((x) => x.auto);
                if (autoItem && autoItem.dist > 1) s.autoDistGt1++;
                const pressed = osa([...r.input], [...r.autoText]);
                if (r.autoCorrect) {
                    s.autoCorrect++;
                    if (r.autoText !== r.input) s.autoKeystrokesSaved += pressed;
                }
                if (r.autoFalse) {
                    s.autoFalse++;
                    s.badAutoKeystrokes += pressed;
                }
            }
        }
        s.autoFalseRatePct = s.total === 0 ? 0 : (s.autoFalse / s.total) * 100;
        s.autoRatePct = s.total === 0 ? 0 : (s.auto / s.total) * 100;
        s.autoBitsSaved = Number((s.autoKeystrokesSaved * bitsPerKeystroke).toFixed(4));
        return s;
    }

    function badSamples(recs: CaseRec[]): Array<{ input: string; original: string; autoText: string }> {
        return recs
            .filter((r) => r.autoFalse)
            .slice(0, 30)
            .map((r) => ({ input: r.input, original: r.original, autoText: r.autoText }));
    }

    // 1-edit and 2-edit datasets.
    const oneCases: CaseRec[] = [];
    for (const len of ONE_LENGTHS) {
        for (const original of sampleByLength(len, 100)) {
            const input = mutateOnce(original);
            oneCases.push(runCase(input, original, editTypeOf(input, original), len, "", true, false));
        }
    }
    const twoCases: CaseRec[] = [];
    for (const len of TWO_LENGTHS) {
        for (const original of sampleByLength(len, 100)) {
            let input = mutateOnce(original);
            for (let k = 0; k < 5; k++) {
                input = mutateOnce(input);
                if (input !== original) break;
            }
            twoCases.push(runCase(input, original, "two-edit", len, "", true, false));
        }
    }

    // Valid lexicon words (exact, accent-stripped, ES tildes-stripped).
    const validPool: string[] = [];
    for (let i = 0; i < lexWord.length; i++) {
        if ([...lexWord[i]!].length >= 3) validPool.push(lexWord[i]!);
    }
    shuffle(validPool);
    const validOrig = validPool.slice(0, 200);
    if (validOrig.length < 200) fail(`valid pool too small: ${validOrig.length}`);
    const stripMarks = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "");
    const stripTildes = (s: string): string => {
        const map: Record<string, string> = { á: "a", é: "e", í: "i", ó: "o", ú: "u", ü: "u" };
        let out = "";
        for (const ch of s) out += map[ch] ?? ch;
        return out;
    };
    const validExact = validOrig.map((w) => runCase(w, w, "valid-exact", [...w].length, "", true, false));
    const validStripped = validOrig.map((w) => {
        const input = stripMarks(w);
        const rec = runCase(input, w, "valid-stripped", [...input].length, "", true, false);
        // Restoring marks with the same letters is not an autoBAD change.
        rec.autoFalse = rec.auto && stripMarks(rec.autoText) !== stripMarks(rec.input);
        return rec;
    });
    let validTildes: CaseRec[] | null = null;
    if (opts.lang === "es") {
        validTildes = validOrig.map((w) => {
            const input = stripTildes(w);
            const rec = runCase(input, w, "valid-tildes", [...input].length, "", true, false);
            rec.autoFalse = rec.auto && stripMarks(rec.autoText) !== stripMarks(rec.input);
            return rec;
        });
    }

    // 1-edit set under previous-word contexts (legacy suggest_ex and ctx ABI).
    const context: Record<string, Summary> = {};
    const contextCtx: Record<string, Summary> = {};
    for (const prev of PREV_CONTEXTS[opts.lang]!) {
        const plain: CaseRec[] = [];
        const contextual: CaseRec[] = [];
        for (const base of oneCases) {
            plain.push(runCase(base.input, base.original, base.kind, base.baseLen, prev, true, false));
            contextual.push(runCase(base.input, base.original, base.kind, base.baseLen, prev, true, true));
        }
        context[prev] = summarize(plain);
        contextCtx[prev] = summarize(contextual);
    }

    // Random 2/3-word splits (never auto, known check, exact expected split).
    const splitWords: string[] = [];
    for (let i = 0; i < lexWord.length; i++) {
        const w = lexWord[i]!;
        const l = [...w].length;
        if (l >= 2 && l <= 10 && lexFreq[i]! >= 500) splitWords.push(w);
    }
    if (splitWords.length === 0) fail("no lexicon words suitable for split sampling");
    interface SplitRec {
        input: string;
        expected: string;
        first: string;
        count: number;
        exact: boolean;
        anyAuto: boolean;
        knows: boolean;
        sAuto: boolean;
    }
    const splitRecs: SplitRec[] = [];
    let guard = 0;
    while (splitRecs.length < 200 && guard < 1_000_000) {
        guard++;
        const parts = 2 + randInt(2);
        const ws: string[] = [];
        for (let i = 0; i < parts; i++) ws.push(splitWords[randInt(splitWords.length)]!);
        const input = ws.join("");
        const l = [...input].length;
        if (l < 5 || l > 24) continue;
        if (lexKeySet.has(foldText(input)) || isKnown(input)) continue;
        const items = suggestEx(input, "", maxEditsFor(input), true);
        const sItems = items.filter((it) => it.kind === "S");
        const expected = ws.join(" ");
        const first = sItems[0]?.text ?? "";
        splitRecs.push({
            input,
            expected,
            first,
            count: sItems.length,
            exact: first === expected,
            anyAuto: items.some((it) => it.auto),
            knows: lexKeySet.has(foldText(input)) || isKnown(input),
            sAuto: sItems.some((it) => it.auto),
        });
    }
    if (splitRecs.length < 200) fail(`split sampling produced only ${splitRecs.length} cases`);

    // Fixed informational probes (ES keeps the K11a list for comparability).
    const fixed: Record<string, unknown> = {};
    for (const word of FIXED_WORDS[opts.lang]!) {
        const items = suggestEx(word, "", maxEditsFor(word), true);
        fixed[word] = items.map((it) => ({ kind: it.kind, text: it.text, auto: it.auto }));
    }
    if (opts.lang === "es") {
        for (const word of ["cancion", "nino", "musica", "pinguino"]) {
            const c = suggestEx(word, "", maxEditsFor(word), true).filter((it) => it.kind === "C");
            fixed[`${word}_top1`] = c[0]?.text ?? "";
            fixed[`${word}_auto`] = c[0]?.auto ?? false;
        }
        const vionByPrev: Record<string, unknown> = {};
        for (const prev of ["", "un", "el", "la"]) {
            const items = suggestEx("vion", prev, 1, true);
            vionByPrev[prev] = items
                .filter((it) => it.kind === "C")
                .map((it) => ({ text: it.text, auto: it.auto }));
        }
        fixed.vionByPrev = vionByPrev;
    }

    lib.symbols.teclado_blood_close(handle);
    lib.symbols.blood_thread_leave();

    const oneOverall = summarize(oneCases);
    const twoOverall = summarize(twoCases);
    const validExactSummary = summarize(validExact);
    const validStrippedSummary = summarize(validStripped);
    const validTildesSummary = validTildes ? summarize(validTildes) : null;
    const splitFailures = splitRecs.filter((r) => !r.exact);
    const totalCases =
        oneCases.length +
        twoCases.length +
        validExact.length +
        validStripped.length +
        (validTildes?.length ?? 0) +
        splitRecs.length;

    const result = {
        schema_version: 1,
        seed: SEED,
        language: opts.lang,
        alphabet_size: alphabet.length,
        bits_per_keystroke: bitsPerKeystroke,
        lib_sha256: sha256Bytes(readFileSync(opts.lib)),
        pack: {
            lexicon_sha256: sha256Hex(lexiconText),
            rules_sha256: sha256Hex(rulesText),
            ngrams_sha256: sha256Hex(ngramsText),
            lexicon_words: lexWord.length,
        },
        definitions: {
            api: "teclado_blood_suggest_ex (context/contextCtx blocks use prev; contextCtx uses teclado_blood_suggest_ex_ctx)",
            autoCorrect: "auto fired and auto text equals the original word",
            autoFalse: "auto fired and auto text differs from the original word",
            validMarks: "for validStripped/validTildes, auto restoring marks with identical NFD-stripped letters is allowed",
            keystrokes_saved: "OSA distance on raw surfaces between input and accepted auto text, summed over correct autos",
            bits_saved: "keystrokes_saved * log2(alphabet_size)",
            bad_auto_keystrokes: "OSA distance on raw surfaces between input and wrong auto text, summed over autoBAD cases",
            contextual_block: "1-edit set with prev1=context and empty prev2 via suggest_ex_ctx",
        },
        datasets: {
            oneEdit: {
                overall: oneOverall,
                perBase: Object.fromEntries(
                    ONE_LENGTHS.map((len) => [String(len), summarize(oneCases.filter((r) => r.baseLen === len))]),
                ),
                badAutos: badSamples(oneCases),
            },
            twoEdit: {
                overall: twoOverall,
                perBase: Object.fromEntries(
                    TWO_LENGTHS.map((len) => [String(len), summarize(twoCases.filter((r) => r.baseLen === len))]),
                ),
                badAutos: badSamples(twoCases),
            },
            validExact: { overall: validExactSummary, badAutos: badSamples(validExact) },
            validStripped: { overall: validStrippedSummary, badAutos: badSamples(validStripped) },
            validTildes: validTildes
                ? { overall: validTildesSummary, badAutos: badSamples(validTildes) }
                : null,
            context,
            contextCtx,
            splits: {
                total: splitRecs.length,
                exact: splitRecs.filter((r) => r.exact).length,
                sGenerated: splitRecs.filter((r) => r.count > 0).length,
                noAuto: splitRecs.filter((r) => !r.anyAuto).length,
                neverAuto: splitRecs.filter((r) => !r.sAuto).length,
                noneKnown: splitRecs.filter((r) => !r.knows).length,
                failures: splitFailures,
            },
            case_counts: {
                oneEdit: oneCases.length,
                twoEdit: twoCases.length,
                validExact: validExact.length,
                validStripped: validStripped.length,
                validTildes: validTildes?.length ?? 0,
                splits: splitRecs.length,
                contextVariant: Object.values(context).reduce((sum, s) => sum + s.total, 0),
                contextCtxVariant: Object.values(contextCtx).reduce((sum, s) => sum + s.total, 0),
                unique_cases: totalCases,
                generated_assertions:
                    oneCases.length +
                    twoCases.length +
                    validExact.length +
                    validStripped.length +
                    (validTildes?.length ?? 0) +
                    splitRecs.length +
                    Object.values(context).reduce((sum, s) => sum + s.total, 0) +
                    Object.values(contextCtx).reduce((sum, s) => sum + s.total, 0),
            },
        },
        fixed,
        ...(personalization ? { personalization } : {}),
    };

    mkdirSync(opts.outDir, { recursive: true });
    const jsonText = JSON.stringify(result, null, 2) + "\n";
    writeFileSync(join(opts.outDir, "auto-suite.json"), jsonText, "utf8");

    const md: string[] = [];
    md.push(`# Negative/valid auto suite (${opts.lang})`);
    md.push("");
    md.push(`- Seed: ${SEED}; cases: ${totalCases} generated (+ ${Object.values(context).reduce((sum, s) => sum + s.total, 0)} legacy context and ${Object.values(contextCtx).reduce((sum, s) => sum + s.total, 0)} ctx variants)`);
    md.push(`- Pack lexicon ${lexWord.length} words; lexicon sha256 ${sha256Hex(lexiconText)}; rules sha256 ${sha256Hex(rulesText)}`);
    md.push(`- Lib sha256 ${sha256Bytes(readFileSync(opts.lib))}`);
    md.push(`- Alphabet size ${alphabet.length}, log2 ${bitsPerKeystroke.toFixed(4)} bits per saved keystroke`);
    md.push("");
    md.push("| Group | Cases | C non-empty | orig top1 | orig top3 | auto | auto correct | autoBAD | autoBAD % | dist>1 | keystrokes saved | bits saved | bad-auto keystrokes |");
    md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    const row = (name: string, s: Summary): string =>
        `| ${name} | ${s.total} | ${s.cNonEmpty} | ${s.origTop1} | ${s.origTop3} | ${s.auto} | ${s.autoCorrect} | ${s.autoFalse} | ${s.autoFalseRatePct.toFixed(2)}% | ${s.autoDistGt1} | ${s.autoKeystrokesSaved} | ${s.autoBitsSaved.toFixed(2)} | ${s.badAutoKeystrokes} |`;
    md.push(row("oneEdit", oneOverall));
    md.push(row("twoEdit", twoOverall));
    md.push(row("validExact", validExactSummary));
    md.push(row("validStripped", validStrippedSummary));
    if (validTildesSummary) md.push(row("validTildes", validTildesSummary));
    md.push("");
    md.push(
        `- Splits: exact ${result.datasets.splits.exact}/${result.datasets.splits.total}, generated ${result.datasets.splits.sGenerated}, noAuto ${result.datasets.splits.noAuto}, neverAuto ${result.datasets.splits.neverAuto}, noneKnown ${result.datasets.splits.noneKnown}`,
    );
    md.push("");
    md.push("| Context (suggest_ex) | Cases | auto | autoBAD | keystrokes saved | bits saved |");
    md.push("| --- | ---: | ---: | ---: | ---: | ---: |");
    for (const prev of PREV_CONTEXTS[opts.lang]!) {
        const s = context[prev]!;
        md.push(`| ${prev} | ${s.total} | ${s.auto} | ${s.autoFalse} | ${s.autoKeystrokesSaved} | ${s.autoBitsSaved.toFixed(2)} |`);
    }
    md.push("");
    md.push("| Context (suggest_ex_ctx) | Cases | auto | autoBAD | keystrokes saved | bits saved |");
    md.push("| --- | ---: | ---: | ---: | ---: | ---: |");
    for (const prev of PREV_CONTEXTS[opts.lang]!) {
        const s = contextCtx[prev]!;
        md.push(`| ${prev} | ${s.total} | ${s.auto} | ${s.autoFalse} | ${s.autoKeystrokesSaved} | ${s.autoBitsSaved.toFixed(2)} |`);
    }
    md.push("");
    if (personalization) {
        const p = personalization as {
            history_file: string;
            history_sha256: string;
            split: { history_permille: number; history_sentences: number; evaluation_sentences: number; history_sha256: string; evaluation_sha256: string; overlap_normalized: number };
            feed: { calls: number; accepted: number; rejected: number };
        };
        md.push(
            `- Personalization history: ${p.history_file} sha256 ${p.history_sha256}; permille ${p.split.history_permille}; history ${p.split.history_sentences} sentences sha256 ${p.split.history_sha256}; evaluation ${p.split.evaluation_sentences} sentences sha256 ${p.split.evaluation_sha256}; overlap ${p.split.overlap_normalized}; learn calls ${p.feed.calls} accepted ${p.feed.accepted} rejected ${p.feed.rejected}`,
        );
        md.push("");
    }
    writeFileSync(join(opts.outDir, "auto-suite.md"), md.join("\n"), "utf8");

    console.log(`auto_suite (${opts.lang}) seed=${SEED} lexicon=${lexWord.length}`);
    console.log(
        `oneEdit n=${oneOverall.total} auto=${oneOverall.auto} autoOK=${oneOverall.autoCorrect} autoBAD=${oneOverall.autoFalse} (${oneOverall.autoFalseRatePct.toFixed(2)}%) keysSaved=${oneOverall.autoKeystrokesSaved} bitsSaved=${oneOverall.autoBitsSaved.toFixed(2)}`,
    );
    console.log(
        `twoEdit n=${twoOverall.total} auto=${twoOverall.auto} autoOK=${twoOverall.autoCorrect} autoBAD=${twoOverall.autoFalse} (${twoOverall.autoFalseRatePct.toFixed(2)}%) keysSaved=${twoOverall.autoKeystrokesSaved} bitsSaved=${twoOverall.autoBitsSaved.toFixed(2)}`,
    );
    console.log(
        `validExact auto=${validExactSummary.auto} badAuto=${validExactSummary.autoFalse}; validStripped auto=${validStrippedSummary.auto} allowed=${validStrippedSummary.autoCorrect} badAuto=${validStrippedSummary.autoFalse}` +
            (validTildesSummary
                ? `; validTildes auto=${validTildesSummary.auto} allowed=${validTildesSummary.autoCorrect} badAuto=${validTildesSummary.autoFalse}`
                : ""),
    );
    console.log(
        `splits exact=${result.datasets.splits.exact}/${result.datasets.splits.total} sGen=${result.datasets.splits.sGenerated} noAuto=${result.datasets.splits.noAuto} neverAuto=${result.datasets.splits.neverAuto} noneKnown=${result.datasets.splits.noneKnown} failures=${splitFailures.length}`,
    );
    console.log(`output: ${join(opts.outDir, "auto-suite.json")}`);
}

try {
    main();
} catch (error) {
    console.error(`auto_suite: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
