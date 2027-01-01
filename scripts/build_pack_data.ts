// Deterministic per-pack builder: mines word frequencies and n-grams from the Tatoeba
// sentence export for the requested pack and merges them with the curated BloodBoard
// lexicon/n-grams for that pack.
//
// Usage (from teclado_blood_core/):
//   bun scripts/build_pack_data.ts <es|en|ru> <sentences.tsv> <output_dir>
//
// Source: Tatoeba sentence exports (CC BY 2.0 FR, https://tatoeba.org). The curated
// snapshots live in scripts/<pack>_curated_{lexicon,ngrams}.txt so rebuilding always
// starts from the same curated baseline, independently of the previously generated pack
// files. The pack's rules.json must already exist in <output_dir>; it defines word_chars
// and the fold table used for tokenization, key grouping and n-gram contexts.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";

const MAX_WORD_FREQ = 1_000_000_000_000_000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
// Matches the engine's per-context candidate window (NEXT_MAX_ROWS in engine.blood,
// collect_next_top): rows ranked beyond this per two-word context can never surface
// as next-word candidates, so they are excluded from the payload instead of spending
// the byte budget. One-word contexts also feed contextual prefix predictions
// (ctx_collect), which scans every row of the context, so the pack caps them at
// `maxRowsPerOneWordContext`; the per-pack cap bounds that scan and was picked from
// heldout, typing-goal and latency measurements documented in PACK_FORMAT.md.
const NGRAM_MAX_ROWS_PER_TWO_WORD_CONTEXT = 32;

interface LexEntry {
    word: string;
    freq: number;
}

interface NgramEntry {
    context: string;
    next: string;
    weight: number;
}

interface PrefixCheck {
    prefix: string;
    top: string;
}

interface PackConfig {
    id: string;
    curatedLexicon: string;
    curatedNgrams: string;
    curatedSupplement: LexEntry[];
    lexiconHeader: string;
    ngramHeader: string;
    minWordCount: number;
    minNgramCount: number;
    maxWordLen: number;
    maxMinedWords: number;
    maxRowsPerOneWordContext: number;
    allowedSingle: Set<string>;
    excludedWords: Set<string>;
    normalizeApostrophes: boolean;
    requiredWords: string[];
    absentWords: string[];
    prefixChecks: PrefixCheck[];
    probeWords: string[];
    probeGroups: string[][];
    minLexiconWords: number;
    minNgramRows: number;
}

const ES_LEXICON_HEADER =
    "# Spanish lexicon: word<TAB>frequency. Curated words from BloodBoard (CC0-1.0) plus\n" +
    "# word counts mined from Tatoeba Spanish sentences (CC BY 2.0 FR, https://tatoeba.org).\n";
const ES_NGRAM_HEADER =
    "# context<TAB>next<TAB>weight ; context is one or two folded words separated by a space.\n" +
    "# Curated BloodBoard entries followed by n-grams mined from Tatoeba Spanish sentences\n" +
    "# (CC BY 2.0 FR, https://tatoeba.org); curated contexts keep only their curated rows.\n";

const CONFIGS: Record<string, PackConfig> = {
    es: {
        id: "es",
        curatedLexicon: "es_curated_lexicon.txt",
        curatedNgrams: "es_curated_ngrams.txt",
        // Curated additions for the transcrip- family (absent from the Tatoeba Spanish
        // export): "transcripciones" sorts above "transcripción" so a 1-edit typo
        // "transcripcione" resolves to the plural form.
        curatedSupplement: [
            { word: "transcripción", freq: 900 },
            { word: "transcripciones", freq: 1200 },
            { word: "transcribir", freq: 700 },
        ],
        lexiconHeader: ES_LEXICON_HEADER,
        ngramHeader: ES_NGRAM_HEADER,
        minWordCount: 4,
        minNgramCount: 3,
        maxWordLen: 32,
        maxMinedWords: Number.POSITIVE_INFINITY,
        maxRowsPerOneWordContext: 1280,
        allowedSingle: new Set(["a", "e", "o", "u", "y"]),
        excludedWords: new Set<string>(),
        normalizeApostrophes: false,
        requiredWords: [
            "transcripciones",
            "transcripción",
            "transcribir",
            "salgo",
            "sale",
            "grabación",
            "escribiendo",
        ],
        absentWords: ["transcripcione"],
        prefixChecks: [{ prefix: "salg", top: "salgo" }],
        probeWords: [
            "transcripciones",
            "transcripción",
            "transcripcion",
            "transcribir",
            "transcribe",
            "transcribiendo",
            "transcripcione",
            "grabación",
            "grabaciones",
            "escribiendo",
        ],
        probeGroups: [
            ["transcripciones", "transcripción", "transcribir"],
            ["salg", "salgo", "sale"],
        ],
        minLexiconWords: 20_000,
        minNgramRows: 5_000,
    },
    en: {
        id: "en",
        curatedLexicon: "en_curated_lexicon.txt",
        curatedNgrams: "en_curated_ngrams.txt",
        curatedSupplement: [],
        lexiconHeader:
            "# English lexicon: word<TAB>frequency. Curated words from BloodBoard (CC0-1.0) plus\n" +
            "# word counts mined from Tatoeba English sentences (CC BY 2.0 FR, https://tatoeba.org).\n",
        ngramHeader:
            "# context<TAB>next<TAB>weight ; context is one or two folded words separated by a space.\n" +
            "# Curated BloodBoard entries followed by n-grams mined from Tatoeba English sentences\n" +
            "# (CC BY 2.0 FR, https://tatoeba.org); curated contexts keep only their curated rows.\n",
        minWordCount: 4,
        minNgramCount: 3,
        maxWordLen: 32,
        // Effectively uncapped: since packs 0.2.0 the full Tatoeba lexicon at
        // minWordCount 4 fits the byte budget, so no frequency cap trims it.
        maxMinedWords: 400_000,
        maxRowsPerOneWordContext: 192,
        allowedSingle: new Set(["a", "i"]),
        // Frequent missing-apostrophe spellings are left out of the mined lexicon so
        // autocorrection can restore the contraction instead of accepting the typo.
        excludedWords: new Set([
            "dont",
            "cant",
            "wont",
            "im",
            "doesnt",
            "didnt",
            "isnt",
            "arent",
            "wasnt",
            "werent",
            "couldnt",
            "shouldnt",
            "wouldnt",
            "havent",
            "hasnt",
            "hadnt",
            "thats",
            "theres",
            "whats",
            "youre",
            "theyre",
            "weve",
            "ive",
            "youve",
            "theyve",
        ]),
        normalizeApostrophes: true,
        requiredWords: [
            "don't",
            "it's",
            "i'm",
            "can't",
            "won't",
            "you're",
            "the",
            "and",
            "hello",
            "world",
        ],
        absentWords: ["dont", "cant", "wont"],
        prefixChecks: [
            { prefix: "hel", top: "hello" },
            { prefix: "wor", top: "world" },
        ],
        probeWords: [
            "don't",
            "it's",
            "i'm",
            "can't",
            "won't",
            "you're",
            "the",
            "hello",
            "world",
            "dont",
            "helllo",
        ],
        probeGroups: [
            ["don't", "it's", "can't"],
            ["the", "hello", "world"],
        ],
        minLexiconWords: 20_000,
        minNgramRows: 15_000,
    },
    ru: {
        id: "ru",
        curatedLexicon: "ru_curated_lexicon.txt",
        curatedNgrams: "ru_curated_ngrams.txt",
        curatedSupplement: [],
        lexiconHeader:
            "# Russian lexicon: word<TAB>frequency. Curated words from BloodBoard (CC0-1.0) plus\n" +
            "# word counts mined from Tatoeba Russian sentences (CC BY 2.0 FR, https://tatoeba.org).\n",
        ngramHeader:
            "# context<TAB>next<TAB>weight ; context is one or two folded words separated by a space.\n" +
            "# Curated BloodBoard entries followed by n-grams mined from Tatoeba Russian sentences\n" +
            "# (CC BY 2.0 FR, https://tatoeba.org); curated contexts keep only their curated rows.\n",
        minWordCount: 4,
        minNgramCount: 3,
        maxWordLen: 32,
        // Effectively uncapped: since packs 0.2.0 the full Tatoeba lexicon at
        // minWordCount 4 fits the byte budget, so no frequency cap trims it.
        maxMinedWords: 400_000,
        maxRowsPerOneWordContext: 192,
        allowedSingle: new Set(["а", "в", "и", "к", "о", "с", "у", "я"]),
        excludedWords: new Set<string>(),
        normalizeApostrophes: false,
        requiredWords: [
            "привет",
            "пожалуйста",
            "спасибо",
            "хорошо",
            "все",
            "всё",
            "в",
            "и",
            "с",
            "к",
            "о",
            "у",
            "я",
        ],
        absentWords: [],
        prefixChecks: [
            { prefix: "прив", top: "привет" },
            { prefix: "пожа", top: "пожалуйста" },
        ],
        probeWords: ["привет", "пожалуйста", "спасибо", "хорошо", "все", "всё", "ё"],
        probeGroups: [
            ["все", "всё", "ещё"],
            ["привет", "пожалуйста", "спасибо"],
        ],
        minLexiconWords: 20_000,
        minNgramRows: 15_000,
    },
};

function cmpText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function fail(message: string): never {
    console.error(`build_pack_data: ${message}`);
    process.exit(1);
}

const args = process.argv.slice(2);
if (args.length !== 3) {
    fail("usage: bun scripts/build_pack_data.ts <es|en|ru> <sentences.tsv> <output_dir>");
}
const packId = args[0];
const config = CONFIGS[packId];
if (!config) fail(`unknown pack id: ${packId} (expected es, en or ru)`);
const inputPath = args[1];
const outDir = args[2];
const scriptDir = dirname(new URL(import.meta.url).pathname);
const curatedLexiconPath = join(scriptDir, config.curatedLexicon);
const curatedNgramsPath = join(scriptDir, config.curatedNgrams);
const rulesPath = join(outDir, "rules.json");

if (!existsSync(inputPath)) fail(`missing corpus file: ${inputPath}`);
if (!existsSync(rulesPath)) fail(`missing rules file: ${rulesPath}`);
if (!existsSync(curatedLexiconPath)) fail(`missing curated lexicon: ${curatedLexiconPath}`);
if (!existsSync(curatedNgramsPath)) fail(`missing curated ngrams: ${curatedNgramsPath}`);

interface RulesJson {
    word_chars: string;
    fold: Array<{ from: string; to: string }>;
}

const rules = JSON.parse(readFileSync(rulesPath, "utf8")) as RulesJson;
const lowerWordChars = new Set(Array.from(rules.word_chars));
const foldMap = new Map<string, string>();
for (const pair of rules.fold) foldMap.set(pair.from, pair.to);

function fold(text: string): string {
    let out = "";
    for (const ch of text) out += foldMap.get(ch) ?? ch;
    return out;
}

if (packId === "es" && (fold("ñ") !== "ñ" || fold("Ñ") !== "ñ")) {
    fail("es rules must keep ñ distinct from n in fold");
}

function isWordChar(ch: string): boolean {
    return lowerWordChars.has(ch.toLowerCase());
}

function tokenize(sentence: string): string[] {
    const tokens: string[] = [];
    let current = "";
    for (const raw of sentence) {
        const ch = config.normalizeApostrophes && raw === "’" ? "'" : raw;
        if (isWordChar(ch)) {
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

function parseLexicon(text: string): LexEntry[] {
    const entries: LexEntry[] = [];
    for (const rawLine of text.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        const parts = line.split("\t");
        if (parts.length !== 2) fail(`bad curated lexicon line: ${line}`);
        const word = parts[0].trim();
        const freq = Number.parseInt(parts[1].trim(), 10);
        if (!Number.isSafeInteger(freq) || freq <= 0 || freq > MAX_WORD_FREQ) {
            fail(`bad curated lexicon frequency for ${word}`);
        }
        entries.push({ word, freq });
    }
    return entries;
}

function parseNgrams(text: string): NgramEntry[] {
    const entries: NgramEntry[] = [];
    for (const rawLine of text.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        const parts = line.split("\t");
        if (parts.length !== 3) fail(`bad curated ngram line: ${line}`);
        const weight = Number.parseInt(parts[2].trim(), 10);
        if (!Number.isSafeInteger(weight) || weight <= 0 || weight > MAX_WORD_FREQ) {
            fail(`bad curated ngram weight: ${line}`);
        }
        entries.push({
            context: parts[0].trim(),
            next: parts[1].trim(),
            weight,
        });
    }
    return entries;
}

// First pass: count tokens by lowercase surface. Only tokens that appear in lowercase
// somewhere in the corpus are eligible; proper-noun-only spellings are dropped.
const corpusText = readFileSync(inputPath, "utf8");
const lines = corpusText.split("\n");
const lowerCounts = new Map<string, number>();
let sentences = 0;
let totalTokens = 0;
let properOnlyTokens = 0;
for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const sentence = parts.slice(2).join("\t");
    sentences += 1;
    for (const token of tokenize(sentence)) {
        totalTokens += 1;
        const lower = token.toLowerCase();
        if (token === lower) {
            lowerCounts.set(lower, (lowerCounts.get(lower) ?? 0) + 1);
        } else {
            properOnlyTokens += 1;
        }
    }
}

const surfacesByKey = new Map<string, Map<string, number>>();
for (const [surface, count] of lowerCounts) {
    const key = fold(surface);
    let bucket = surfacesByKey.get(key);
    if (!bucket) {
        bucket = new Map<string, number>();
        surfacesByKey.set(key, bucket);
    }
    bucket.set(surface, count);
}

const curatedLexicon = parseLexicon(readFileSync(curatedLexiconPath, "utf8"));
const curatedAll = [...curatedLexicon, ...config.curatedSupplement];
const curatedKeys = new Set<string>();
const lexicon = new Map<string, LexEntry>();
for (const entry of curatedAll) {
    const key = fold(entry.word);
    curatedKeys.add(key);
    const corpusCount = lowerCounts.get(entry.word) ?? 0;
    const freq = Math.min(MAX_WORD_FREQ, entry.freq + corpusCount);
    lexicon.set(entry.word, { word: entry.word, freq });
}

const minedCandidates: LexEntry[] = [];
let droppedShortSingle = 0;
let droppedLowFreq = 0;
let droppedExcluded = 0;
for (const [key, bucket] of surfacesByKey) {
    if (curatedKeys.has(key)) continue;
    let best: string | null = null;
    let bestCount = 0;
    for (const [surface, count] of bucket) {
        if (config.excludedWords.has(surface)) {
            droppedExcluded += 1;
            continue;
        }
        const chars = Array.from(surface).length;
        if (chars > config.maxWordLen) continue;
        if (chars === 1 && !config.allowedSingle.has(surface)) {
            droppedShortSingle += 1;
            continue;
        }
        if (count < config.minWordCount) {
            droppedLowFreq += 1;
            continue;
        }
        if (
            best === null ||
            count > bestCount ||
            (count === bestCount && cmpText(surface, best) < 0)
        ) {
            best = surface;
            bestCount = count;
        }
    }
    if (best !== null) {
        minedCandidates.push({ word: best, freq: bestCount });
    }
}

let minedSkippedByCap = 0;
if (Number.isFinite(config.maxMinedWords) && minedCandidates.length > config.maxMinedWords) {
    minedCandidates.sort((a, b) => {
        if (a.freq !== b.freq) return b.freq - a.freq;
        return cmpText(a.word, b.word);
    });
    minedSkippedByCap = minedCandidates.length - config.maxMinedWords;
    minedCandidates.length = config.maxMinedWords;
}
for (const entry of minedCandidates) lexicon.set(entry.word, entry);

const lexEntries = Array.from(lexicon.values()).sort((a, b) => {
    const ka = fold(a.word);
    const kb = fold(b.word);
    const keyCmp = cmpText(ka, kb);
    if (keyCmp !== 0) return keyCmp;
    return cmpText(a.word, b.word);
});
const minedWords = lexEntries.filter((e) => !curatedKeys.has(fold(e.word))).length;

const lexText = config.lexiconHeader + lexEntries.map((e) => `${e.word}\t${e.freq}`).join("\n") + "\n";

// Second pass: mine n-grams over runs of accepted lowercase surfaces. Contexts already
// present in the curated n-grams are skipped so curated next-word behavior is preserved.
const finalSurfaceSet = new Set<string>(lexEntries.map((e) => e.word));
const curatedNgrams = parseNgrams(readFileSync(curatedNgramsPath, "utf8"));
const curatedContextKeys = new Set<string>();
for (const entry of curatedNgrams) {
    const normalized = entry.context
        .split(" ")
        .map((tok) => fold(tok))
        .join(" ");
    curatedContextKeys.add(normalized);
}

const ngramCounts = new Map<string, number>();
const bump = (context: string, next: string): void => {
    const key = `${context}\t${next}`;
    ngramCounts.set(key, (ngramCounts.get(key) ?? 0) + 1);
};

function processRun(run: string[]): void {
    for (let i = 0; i + 1 < run.length; i += 1) {
        bump(fold(run[i]), run[i + 1]);
    }
    for (let i = 1; i + 1 < run.length; i += 1) {
        bump(`${fold(run[i - 1])} ${fold(run[i])}`, run[i + 1]);
    }
}

for (const rawLine of lines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line.length === 0) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const sentence = parts.slice(2).join("\t");
    let run: string[] = [];
    for (const token of tokenize(sentence)) {
        const lower = token.toLowerCase();
        if (finalSurfaceSet.has(lower)) {
            run.push(lower);
        } else if (run.length > 0) {
            processRun(run);
            run = [];
        }
    }
    if (run.length > 0) processRun(run);
}

const thresholdCounts: string[] = [];
for (const threshold of [2, 3, 4, 5, 6]) {
    let entries = 0;
    let weightSum = 0;
    for (const [key, count] of ngramCounts) {
        if (count < threshold) continue;
        const context = key.split("\t")[0];
        if (curatedContextKeys.has(context)) continue;
        entries += 1;
        weightSum += count;
    }
    thresholdCounts.push(`count>=${threshold}: ${entries} entries (weight ${weightSum})`);
}

interface MinedNgram extends NgramEntry {}
const mined: MinedNgram[] = [];
let skippedCuratedContexts = 0;
for (const [key, count] of ngramCounts) {
    if (count < config.minNgramCount) continue;
    const tab = key.indexOf("\t");
    const context = key.slice(0, tab);
    const next = key.slice(tab + 1);
    if (curatedContextKeys.has(context)) {
        skippedCuratedContexts += 1;
        continue;
    }
    mined.push({ context, next, weight: count });
}
mined.sort((a, b) => {
    if (a.weight !== b.weight) return b.weight - a.weight;
    const ctxCmp = cmpText(a.context, b.context);
    if (ctxCmp !== 0) return ctxCmp;
    return cmpText(a.next, b.next);
});
// Drop tail rows beyond each context's cap before spending bytes (two-word cap
// fixed at NEXT_MAX_ROWS, one-word cap per pack).
const rowsPerContext = new Map<string, number>();
const keptByContextCap: MinedNgram[] = [];
let prunedBeyondTwoWordCap = 0;
let prunedBeyondOneWordCap = 0;
for (const entry of mined) {
    const isTwo = entry.context.includes(" ");
    const cap = isTwo ? NGRAM_MAX_ROWS_PER_TWO_WORD_CONTEXT : config.maxRowsPerOneWordContext;
    const seen = rowsPerContext.get(entry.context) ?? 0;
    if (seen >= cap) {
        if (isTwo) prunedBeyondTwoWordCap += 1;
        else prunedBeyondOneWordCap += 1;
        continue;
    }
    rowsPerContext.set(entry.context, seen + 1);
    keptByContextCap.push(entry);
}
// Fill the ngrams payload up to the 2 MiB file limit in weight order (ties by
// context/next), keeping curated rows untouched.
const curatedLines: string[] = curatedNgrams.map(
    (entry) => `${entry.context}\t${entry.next}\t${entry.weight}`,
);
const ngramRowBytes = (entry: NgramEntry): number =>
    Buffer.byteLength(`${entry.context}\t${entry.next}\t${entry.weight}`, "utf8") + 1;
let ngramBudgetUsed = Buffer.byteLength(config.ngramHeader, "utf8");
for (const line of curatedLines) ngramBudgetUsed += Buffer.byteLength(line, "utf8") + 1;
const minedLimited: MinedNgram[] = [];
for (const entry of keptByContextCap) {
    const bytes = ngramRowBytes(entry);
    if (ngramBudgetUsed + bytes > MAX_FILE_BYTES) break;
    ngramBudgetUsed += bytes;
    minedLimited.push(entry);
}
const rowsSkippedByBudget = keptByContextCap.length - minedLimited.length;
minedLimited.sort((a, b) => {
    const ctxCmp = cmpText(a.context, b.context);
    if (ctxCmp !== 0) return ctxCmp;
    return cmpText(a.next, b.next);
});

const ngramLines: string[] = curatedLines.slice();
for (const entry of minedLimited) {
    ngramLines.push(`${entry.context}\t${entry.next}\t${entry.weight}`);
}
const ngramText = config.ngramHeader + ngramLines.join("\n") + "\n";

// Refuse to write anything when the payloads would exceed the pack format limits so
// an oversized build never overwrites a previously valid pack.
const lexBytes = Buffer.byteLength(lexText, "utf8");
const ngramBytes = Buffer.byteLength(ngramText, "utf8");
const totalBytes = lexBytes + ngramBytes;
if (lexBytes > MAX_FILE_BYTES || ngramBytes > MAX_FILE_BYTES || totalBytes > MAX_TOTAL_BYTES) {
    fail(
        `byte budget exceeded before writing: lexicon=${lexBytes} bytes, ngrams=${ngramBytes} bytes, ` +
            `total=${totalBytes} bytes (max file ${MAX_FILE_BYTES}, max total ${MAX_TOTAL_BYTES})`,
    );
}

mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "lexicon.txt"), lexText, "utf8");
writeFileSync(join(outDir, "ngrams.txt"), ngramText, "utf8");

console.log(`build_pack_data stats (${config.id})`);
console.log(`corpus: ${inputPath}`);
console.log(`sentences: ${sentences}`);
console.log(`tokens: ${totalTokens} (uppercase-containing: ${properOnlyTokens})`);
console.log(`lowercase forms: ${lowerCounts.size}`);
console.log(`folded keys: ${surfacesByKey.size}`);
console.log(
    `min word count: ${config.minWordCount}; dropped single-letter: ${droppedShortSingle}; dropped low-freq surfaces: ${droppedLowFreq}; dropped excluded: ${droppedExcluded}`,
);
console.log(
    `lexicon: curated ${curatedLexicon.length} + supplement ${config.curatedSupplement.length}, mined ${minedWords} (cap skipped ${minedSkippedByCap}), total ${lexEntries.length}`,
);
console.log(`lexicon file: ${lexBytes} bytes (limit ${MAX_FILE_BYTES})`);
console.log(`ngram raw contexts: ${ngramCounts.size}; skipped curated-context rows: ${skippedCuratedContexts}`);
for (const line of thresholdCounts) console.log(`ngram threshold table: ${line}`);
console.log(
    `ngrams: curated ${curatedNgrams.length}, mined ${minedLimited.length} (candidates ${mined.length}, pruned beyond ${NGRAM_MAX_ROWS_PER_TWO_WORD_CONTEXT}/two-word-context ${prunedBeyondTwoWordCap}, beyond ${config.maxRowsPerOneWordContext}/one-word-context ${prunedBeyondOneWordCap}, skipped by byte budget ${rowsSkippedByBudget}), total ${ngramLines.length}`,
);
console.log(`ngrams file: ${ngramBytes} bytes (limit ${MAX_FILE_BYTES})`);

const top20 = lexEntries
    .slice()
    .sort((a, b) => (b.freq !== a.freq ? b.freq - a.freq : cmpText(a.word, b.word)))
    .slice(0, 20)
    .map((e) => `${e.word}=${e.freq}`);
console.log(`top20: ${top20.join(", ")}`);

const exact = new Map<string, number>();
for (const e of lexEntries) exact.set(e.word, e.freq);
for (const probe of config.probeWords) {
    console.log(`corpus count ${probe}: lowercase=${lowerCounts.get(probe) ?? 0}`);
}
for (const word of config.requiredWords) {
    const freq = exact.get(word);
    console.log(`check word ${word}: ${freq !== undefined ? `present (${freq})` : "MISSING"}`);
}
for (const check of config.prefixChecks) {
    const candidates = lexEntries
        .filter((e) => fold(e.word).startsWith(fold(check.prefix)))
        .sort((a, b) => (b.freq !== a.freq ? b.freq - a.freq : cmpText(a.word, b.word)))
        .slice(0, 10)
        .map((e) => `${e.word}=${e.freq}`);
    console.log(`check prefix ${check.prefix}: ${candidates.length} candidates [${candidates.join(", ")}]`);
}
for (const word of config.absentWords) {
    console.log(`check word ${word}: ${exact.has(word) ? "PRESENT (unexpected)" : "absent"}`);
}
for (const group of config.probeGroups) {
    const shown = group
        .map((w) => `${w}=${exact.get(w)?.toString() ?? "absent"}`)
        .join(", ");
    console.log(`check group: ${shown}`);
}

const missing: string[] = [];
for (const word of config.requiredWords) if (!exact.has(word)) missing.push(word);
for (const word of config.absentWords) if (exact.has(word)) missing.push(`${word}-present`);
for (const check of config.prefixChecks) {
    const hasPrefix = lexEntries.some((e) => fold(e.word).startsWith(fold(check.prefix)));
    if (!hasPrefix) missing.push(`prefix-${check.prefix}`);
    else if (!exact.has(check.top)) missing.push(`prefix-${check.prefix}-top`);
}
if (lexEntries.length < config.minLexiconWords) missing.push(`lexicon-size-${lexEntries.length}`);
if (ngramLines.length < config.minNgramRows) missing.push(`ngram-size-${ngramLines.length}`);
if (lexBytes > MAX_FILE_BYTES) missing.push(`lexicon-bytes-${lexBytes}`);
if (ngramBytes > MAX_FILE_BYTES) missing.push(`ngram-bytes-${ngramBytes}`);
if (lexBytes + ngramBytes > MAX_TOTAL_BYTES) missing.push("total-bytes-over-4MiB");
if (missing.length > 0) {
    fail(`checks failed: ${missing.join(", ")}`);
}
console.log("checks: OK");
