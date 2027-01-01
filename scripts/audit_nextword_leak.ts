// Leakage audit for the deterministic next-word split and the train-only pack.
// Reports split overlap (exact sentences and 5-token shingles), vocabulary
// overlap, n-gram rows exclusive to the shipped pack that match heldout pairs,
// and residual contribution of the curated BloodBoard snapshots.
//
// Usage (from teclado_blood_core/):
//   bun scripts/audit_nextword_leak.ts --train <train.tsv> --heldout <heldout.tsv> \
//     --pack-train <dir> --pack-shipped <dir> --curated-dir <scripts_dir> \
//     --lang <es|en|ru> --out <dir>

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CURATED_SUPPLEMENT: Record<string, string[]> = {
    es: ["transcripción", "transcripciones", "transcribir"],
    en: [],
    ru: [],
};
// Matches the minNgramCount used by build_pack_data.ts for every pack.
const MIN_NGRAM_COUNT = 3;

interface RulesJson {
    word_chars: string;
    fold: Array<{ from: string; to: string }>;
}

interface Options {
    train: string;
    heldout: string;
    packTrain: string;
    packShipped: string;
    curatedDir: string;
    lang: string;
    outDir: string;
}

class AuditError extends Error {}

function fail(message: string): never {
    throw new AuditError(message);
}

function parseArgs(): Options {
    const args = Bun.argv.slice(2);
    const values: Record<string, string> = {};
    const allowed = new Set(["train", "heldout", "pack-train", "pack-shipped", "curated-dir", "lang", "out"]);
    for (let i = 0; i < args.length; i += 2) {
        const key = args[i];
        if (!key || !key.startsWith("--")) fail(`unexpected argument: ${key ?? "(none)"}`);
        const name = key.slice(2);
        if (!allowed.has(name)) fail(`unknown option: ${key}`);
        const value = args[i + 1];
        if (value === undefined) fail(`missing value for ${key}`);
        values[name] = value;
    }
    for (const required of ["train", "heldout", "pack-train", "pack-shipped", "curated-dir", "out"]) {
        if (!values[required]) fail(`missing --${required}`);
    }
    const lang = values.lang ?? "es";
    if (!["es", "en", "ru"].includes(lang)) fail(`unknown --lang: ${lang} (expected es, en or ru)`);
    return {
        train: values.train,
        heldout: values.heldout,
        packTrain: values["pack-train"],
        packShipped: values["pack-shipped"],
        curatedDir: values["curated-dir"],
        lang,
        outDir: values.out,
    };
}

function sha256Hex(text: string): string {
    return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

function pct(num: number, den: number): number {
    return den === 0 ? 0 : (num / den) * 100;
}

function main(): void {
    const opts = parseArgs();
    const rulesPath = join(opts.packTrain, "rules.json");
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

    function readSentences(path: string): Array<{ id: string; tokens: string[] }> {
        const out: Array<{ id: string; tokens: string[] }> = [];
        for (const rawLine of readFileSync(path, "utf8").split("\n")) {
            const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
            if (line.length === 0) continue;
            const parts = line.split("\t");
            if (parts.length < 3) continue;
            const tokens = tokenize(parts.slice(2).join("\t"));
            if (tokens.length >= 2) out.push({ id: parts[0], tokens });
        }
        return out;
    }

    const trainSentences = readSentences(opts.train);
    const heldoutSentences = readSentences(opts.heldout);

    // Exact sentence overlap (normalized text as emitted by the splitter).
    const trainSentenceTexts = new Set<string>();
    for (const rawLine of readFileSync(opts.train, "utf8").split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        const parts = line.split("\t");
        if (parts.length >= 3) trainSentenceTexts.add(parts.slice(2).join("\t"));
    }
    let exactHeldoutInTrain = 0;
    for (const rawLine of readFileSync(opts.heldout, "utf8").split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        const parts = line.split("\t");
        if (parts.length >= 3 && trainSentenceTexts.has(parts.slice(2).join("\t"))) exactHeldoutInTrain += 1;
    }

    // 5-token shingle overlap (near-duplicate sentences). Only heldout shingles are
    // stored; the train pass checks membership.
    const heldoutShingles = new Set<string>();
    const SHINGLE = 5;
    for (let s = 0; s < heldoutSentences.length; s++) {
        const lower = heldoutSentences[s].tokens.map((t) => t.toLowerCase());
        for (let i = 0; i + SHINGLE <= lower.length; i++) {
            heldoutShingles.add(lower.slice(i, i + SHINGLE).join("\u0001"));
        }
    }
    const sharedShingles = new Set<string>();
    for (const sentence of trainSentences) {
        const lower = sentence.tokens.map((t) => t.toLowerCase());
        for (let i = 0; i + SHINGLE <= lower.length; i++) {
            const shingle = lower.slice(i, i + SHINGLE).join("\u0001");
            if (heldoutShingles.has(shingle)) sharedShingles.add(shingle);
        }
    }
    // Every heldout sentence sharing at least one shingle counts, not only the
    // first owner of each shingle.
    const heldoutWithSharedShingle = new Set<number>();
    for (let s = 0; s < heldoutSentences.length; s++) {
        const lower = heldoutSentences[s].tokens.map((t) => t.toLowerCase());
        for (let i = 0; i + SHINGLE <= lower.length; i++) {
            if (sharedShingles.has(lower.slice(i, i + SHINGLE).join("\u0001"))) {
                heldoutWithSharedShingle.add(s);
                break;
            }
        }
    }

    // Token vocabularies.
    const trainLowerTokens = new Set<string>();
    for (const sentence of trainSentences) for (const tok of sentence.tokens) trainLowerTokens.add(tok.toLowerCase());
    const heldoutLowerTokens = new Set<string>();
    for (const sentence of heldoutSentences) for (const tok of sentence.tokens) heldoutLowerTokens.add(tok.toLowerCase());
    const heldoutOnlyTokens: string[] = [];
    for (const tok of heldoutLowerTokens) if (!trainLowerTokens.has(tok)) heldoutOnlyTokens.push(tok);
    heldoutOnlyTokens.sort();
    const heldoutTokensInTrainCorpus = heldoutLowerTokens.size - heldoutOnlyTokens.length;

    // Pack payloads.
    interface PackData {
        lexicon: Set<string>;
        rows: Map<string, number>;
        oneWordContexts: Set<string>;
        twoWordContexts: Set<string>;
        nextTokens: Set<string>;
    }
    function loadPack(dir: string): PackData {
        const lexicon = new Set<string>();
        for (const rawLine of readFileSync(join(dir, "lexicon.txt"), "utf8").split("\n")) {
            const line = rawLine.trim();
            if (line.length === 0 || line.startsWith("#")) continue;
            const parts = line.split("\t");
            lexicon.add(parts[0].trim());
        }
        const rows = new Map<string, number>();
        const oneWordContexts = new Set<string>();
        const twoWordContexts = new Set<string>();
        const nextTokens = new Set<string>();
        for (const rawLine of readFileSync(join(dir, "ngrams.txt"), "utf8").split("\n")) {
            const line = rawLine.trim();
            if (line.length === 0 || line.startsWith("#")) continue;
            const parts = line.split("\t");
            if (parts.length !== 3) continue;
            const context = foldContext(parts[0].trim());
            const next = parts[1].trim();
            const weight = Number.parseInt(parts[2].trim(), 10);
            rows.set(`${context}\t${next}`, weight);
            if (context.includes(" ")) twoWordContexts.add(context);
            else oneWordContexts.add(context);
            nextTokens.add(next);
        }
        return { lexicon, rows, oneWordContexts, twoWordContexts, nextTokens };
    }
    const trainPack = loadPack(opts.packTrain);
    const shippedPack = loadPack(opts.packShipped);

    // Curated snapshots.
    const curatedLexicon = new Set<string>();
    for (const rawLine of readFileSync(join(opts.curatedDir, `${opts.lang}_curated_lexicon.txt`), "utf8").split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        curatedLexicon.add(line.split("\t")[0].trim());
    }
    for (const word of CURATED_SUPPLEMENT[opts.lang] ?? []) curatedLexicon.add(word);
    const curatedRows = new Map<string, number>();
    const curatedContexts = new Set<string>();
    for (const rawLine of readFileSync(join(opts.curatedDir, `${opts.lang}_curated_ngrams.txt`), "utf8").split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0 || line.startsWith("#")) continue;
        const parts = line.split("\t");
        if (parts.length !== 3) continue;
        const context = foldContext(parts[0].trim());
        const next = parts[1].trim();
        const weight = Number.parseInt(parts[2].trim(), 10);
        curatedRows.set(`${context}\t${next}`, weight);
        curatedContexts.add(context);
    }

    const lexiconOverlap = {
        train_only_pack_words: trainPack.lexicon.size,
        shipped_pack_words: shippedPack.lexicon.size,
        shared_words: 0,
        only_in_train_pack: [] as string[],
        only_in_shipped_pack: [] as string[],
        heldout_only_tokens: heldoutOnlyTokens.length,
        heldout_only_tokens_in_train_pack_lexicon: [] as string[],
        heldout_only_tokens_in_shipped_pack_lexicon: [] as string[],
        curated_lexicon_words: curatedLexicon.size,
        curated_lexicon_in_heldout_tokens: [] as string[],
        curated_lexicon_in_heldout_only_tokens: [] as string[],
    };
    for (const word of trainPack.lexicon) {
        if (shippedPack.lexicon.has(word)) lexiconOverlap.shared_words += 1;
        else lexiconOverlap.only_in_train_pack.push(word);
    }
    for (const word of shippedPack.lexicon) if (!trainPack.lexicon.has(word)) lexiconOverlap.only_in_shipped_pack.push(word);
    lexiconOverlap.only_in_train_pack.sort();
    lexiconOverlap.only_in_shipped_pack.sort();
    for (const tok of heldoutOnlyTokens) {
        if (trainPack.lexicon.has(tok)) lexiconOverlap.heldout_only_tokens_in_train_pack_lexicon.push(tok);
        if (shippedPack.lexicon.has(tok)) lexiconOverlap.heldout_only_tokens_in_shipped_pack_lexicon.push(tok);
    }
    for (const word of curatedLexicon) {
        if (heldoutLowerTokens.has(word)) lexiconOverlap.curated_lexicon_in_heldout_tokens.push(word);
        if (heldoutOnlyTokens.includes(word)) lexiconOverlap.curated_lexicon_in_heldout_only_tokens.push(word);
    }
    lexiconOverlap.curated_lexicon_in_heldout_tokens.sort();
    lexiconOverlap.curated_lexicon_in_heldout_only_tokens.sort();

    // Row-level overlap between packs.
    let rowsShared = 0;
    let rowsOnlyTrain = 0;
    let rowsOnlyShipped = 0;
    for (const key of trainPack.rows.keys()) {
        if (shippedPack.rows.has(key)) rowsShared += 1;
        else rowsOnlyTrain += 1;
    }
    for (const key of shippedPack.rows.keys()) if (!trainPack.rows.has(key)) rowsOnlyShipped += 1;

    interface PairStats {
        pairs: number;
        train_row: number;
        shipped_row: number;
        shipped_only_row: number;
        train_only_row: number;
        curated_row_match: number;
        curated_context_override: number;
        shipped_row_pairs: Set<string>;
        train_row_pairs: Set<string>;
        shipped_only_pairs: Set<string>;
        shipped_only_pair_counts: Map<string, number>;
        curated_matched_pairs: Set<string>;
        curated_override_pairs: Set<string>;
    }
    const bigram: PairStats = {
        pairs: 0,
        train_row: 0,
        shipped_row: 0,
        shipped_only_row: 0,
        train_only_row: 0,
        curated_row_match: 0,
        curated_context_override: 0,
        shipped_row_pairs: new Set<string>(),
        train_row_pairs: new Set<string>(),
        shipped_only_pairs: new Set<string>(),
        shipped_only_pair_counts: new Map<string, number>(),
        curated_matched_pairs: new Set<string>(),
        curated_override_pairs: new Set<string>(),
    };
    const trigram: PairStats = {
        pairs: 0,
        train_row: 0,
        shipped_row: 0,
        shipped_only_row: 0,
        train_only_row: 0,
        curated_row_match: 0,
        curated_context_override: 0,
        shipped_row_pairs: new Set<string>(),
        train_row_pairs: new Set<string>(),
        shipped_only_pairs: new Set<string>(),
        shipped_only_pair_counts: new Map<string, number>(),
        curated_matched_pairs: new Set<string>(),
        curated_override_pairs: new Set<string>(),
    };

    function recordPair(stats: PairStats, context: string, target: string): void {
        const key = `${context}\t${target}`;
        stats.pairs += 1;
        const hasTrain = trainPack.rows.has(key);
        const hasShipped = shippedPack.rows.has(key);
        if (hasTrain) {
            stats.train_row += 1;
            stats.train_row_pairs.add(key);
        } else if (hasShipped) {
            stats.shipped_only_row += 1;
            stats.shipped_only_pairs.add(key);
            stats.shipped_only_pair_counts.set(key, (stats.shipped_only_pair_counts.get(key) ?? 0) + 1);
        }
        if (hasTrain && !hasShipped) stats.train_only_row += 1;
        if (hasShipped) {
            stats.shipped_row += 1;
            stats.shipped_row_pairs.add(key);
        }
        const curatedMatch = curatedRows.has(key);
        if (curatedMatch) {
            stats.curated_row_match += 1;
            stats.curated_matched_pairs.add(key);
        }
        if (curatedContexts.has(context)) {
            stats.curated_context_override += 1;
            stats.curated_override_pairs.add(key);
        }
    }

    for (const sentence of heldoutSentences) {
        const lower = sentence.tokens.map((t) => t.toLowerCase());
        const folded = sentence.tokens.map((t) => foldText(t));
        for (let i = 1; i < sentence.tokens.length; i++) {
            recordPair(bigram, folded[i - 1], lower[i]);
        }
        for (let i = 2; i < sentence.tokens.length; i++) {
            recordPair(trigram, `${folded[i - 2]} ${folded[i - 1]}`, lower[i]);
        }
    }

    // Count occurrences of shipped-only heldout pairs in train.tsv using the same
    // run/mining rules as build_pack_data.ts. A pair with train_count < MIN_NGRAM_COUNT
    // could not have been mined from train, so its shipped row is direct heldout
    // leakage; train_count >= MIN_NGRAM_COUNT is the payload budget/pruning effect.
    const targetShippedOnlyKeys = new Set<string>();
    for (const key of bigram.shipped_only_pairs) targetShippedOnlyKeys.add(key);
    for (const key of trigram.shipped_only_pairs) targetShippedOnlyKeys.add(key);
    const trainCounts = new Map<string, number>();
    const bumpTrainCount = (key: string): void => {
        if (targetShippedOnlyKeys.has(key)) trainCounts.set(key, (trainCounts.get(key) ?? 0) + 1);
    };
    const finalSurfaceSet = trainPack.lexicon;
    for (const rawLine of readFileSync(opts.train, "utf8").split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0) continue;
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const sentence = parts.slice(2).join("\t");
        let run: string[] = [];
        const flush = (): void => {
            for (let i = 0; i + 1 < run.length; i++) bumpTrainCount(`${foldText(run[i])}\t${run[i + 1]}`);
            for (let i = 1; i + 1 < run.length; i++) {
                bumpTrainCount(`${foldText(run[i - 1])} ${foldText(run[i])}\t${run[i + 1]}`);
            }
            run = [];
        };
        for (const token of tokenize(sentence)) {
            const lower = token.toLowerCase();
            if (finalSurfaceSet.has(lower)) run.push(lower);
            else if (run.length > 0) flush();
        }
        if (run.length > 0) flush();
    }

    function classifyShippedOnly(stats: PairStats) {
        let directUnique = 0;
        let directOcc = 0;
        let capUnique = 0;
        let capOcc = 0;
        const directSamples: Array<{
            context: string;
            next: string;
            train_count: number;
            heldout_occurrences: number;
        }> = [];
        for (const key of stats.shipped_only_pairs) {
            const sep = key.indexOf("\t");
            const context = key.slice(0, sep);
            const next = key.slice(sep + 1);
            const trainCount = trainCounts.get(key) ?? 0;
            const occ = stats.shipped_only_pair_counts.get(key) ?? 0;
            if (trainCount < MIN_NGRAM_COUNT) {
                directUnique += 1;
                directOcc += occ;
                directSamples.push({ context, next, train_count: trainCount, heldout_occurrences: occ });
            } else {
                capUnique += 1;
                capOcc += occ;
            }
        }
        directSamples.sort((a, b) => {
            const ac = `${a.context}\t${a.next}`;
            const bc = `${b.context}\t${b.next}`;
            return ac < bc ? -1 : ac > bc ? 1 : 0;
        });
        return {
            upper_bound_note:
                "shipped_only_row_present is an upper bound: the train-only pack keeps only rows that fit its 2 MiB payload under the shared pruning rules, so pairs mined from train with count >= min count can still be absent from the pack",
            min_ngram_count: MIN_NGRAM_COUNT,
            shipped_only_unique_pairs: stats.shipped_only_pairs.size,
            shipped_only_occurrences: stats.shipped_only_row,
            direct_leak_unique_pairs: directUnique,
            direct_leak_occurrences: directOcc,
            direct_leak_occurrences_pct: pct(directOcc, stats.pairs),
            truncation_cap_effect_unique_pairs: capUnique,
            truncation_cap_effect_occurrences: capOcc,
            truncation_cap_effect_occurrences_pct: pct(capOcc, stats.pairs),
            direct_leak_samples: directSamples.slice(0, 20),
        };
    }

    const summarizePairs = (stats: PairStats) => ({
        pairs: stats.pairs,
        train_pack_row_present: stats.train_row,
        train_pack_row_present_pct: pct(stats.train_row, stats.pairs),
        shipped_pack_row_present: stats.shipped_row,
        shipped_pack_row_present_pct: pct(stats.shipped_row, stats.pairs),
        shipped_only_row_present: stats.shipped_only_row,
        shipped_only_row_present_pct: pct(stats.shipped_only_row, stats.pairs),
        train_only_row_present: stats.train_only_row,
        unique_pairs: stats.shipped_row_pairs.size > stats.train_row_pairs.size ? stats.shipped_row_pairs.size : stats.train_row_pairs.size,
        unique_pairs_in_train_pack: stats.train_row_pairs.size,
        unique_pairs_in_shipped_pack: stats.shipped_row_pairs.size,
        unique_shipped_only_pairs: stats.shipped_only_pairs.size,
        curated_row_match_pairs: stats.curated_row_match,
        curated_row_match_pairs_pct: pct(stats.curated_row_match, stats.pairs),
        curated_context_override_pairs: stats.curated_context_override,
        curated_context_override_pairs_pct: pct(stats.curated_context_override, stats.pairs),
        unique_curated_matched_pairs: stats.curated_matched_pairs.size,
        unique_curated_override_pairs: stats.curated_override_pairs.size,
        shipped_only_classification: classifyShippedOnly(stats),
    });

    const report = {
        schema_version: 1,
        language: opts.lang,
        inputs: {
            train_sha256: sha256Hex(readFileSync(opts.train, "utf8")),
            heldout_sha256: sha256Hex(readFileSync(opts.heldout, "utf8")),
            train_sentences: trainSentences.length,
            heldout_sentences: heldoutSentences.length,
        },
        sentence_leakage: {
            exact_heldout_sentences_present_in_train: exactHeldoutInTrain,
            heldout_5token_shingles: heldoutShingles.size,
            shared_5token_shingles_with_train: sharedShingles.size,
            shared_5token_shingles_pct: pct(sharedShingles.size, heldoutShingles.size),
            heldout_sentences_with_any_shared_shingle: heldoutWithSharedShingle.size,
            heldout_sentences_with_any_shared_shingle_pct: pct(heldoutWithSharedShingle.size, heldoutSentences.length),
        },
        token_leakage: {
            train_lower_token_types: trainLowerTokens.size,
            heldout_lower_token_types: heldoutLowerTokens.size,
            heldout_tokens_seen_in_train_corpus: heldoutTokensInTrainCorpus,
            heldout_tokens_seen_in_train_corpus_pct: pct(heldoutTokensInTrainCorpus, heldoutLowerTokens.size),
            heldout_only_token_types: heldoutOnlyTokens.length,
            heldout_only_token_types_sample: heldoutOnlyTokens.slice(0, 30),
        },
        lexicon_overlap: {
            ...lexiconOverlap,
            only_in_train_pack_sample: lexiconOverlap.only_in_train_pack.slice(0, 50),
            only_in_shipped_pack_sample: lexiconOverlap.only_in_shipped_pack.slice(0, 50),
            only_in_train_pack: undefined,
            only_in_shipped_pack: undefined,
        },
        ngram_overlap: {
            train_pack_rows: trainPack.rows.size,
            shipped_pack_rows: shippedPack.rows.size,
            shared_rows: rowsShared,
            only_in_train_pack: rowsOnlyTrain,
            only_in_shipped_pack: rowsOnlyShipped,
            train_only_rows_sample: Array.from(trainPack.rows.keys())
                .filter((k) => !shippedPack.rows.has(k))
                .sort()
                .slice(0, 30),
            shipped_only_rows_sample: Array.from(shippedPack.rows.keys())
                .filter((k) => !trainPack.rows.has(k))
                .sort()
                .slice(0, 30),
        },
        curated: {
            curated_lexicon_words: curatedLexicon.size,
            curated_ngram_rows: curatedRows.size,
            curated_contexts: curatedContexts.size,
        },
        heldout_pairs: {
            bigram: summarizePairs(bigram),
            trigram: summarizePairs(trigram),
        },
        pack_mined_from: {
            train_pack_rule: "build_pack_data.ts reads only train.tsv plus scripts/<lang>_curated_*; no heldout rows are read",
            shipped_pack_rule:
                "shipped packs were mined from the full Tatoeba export, which includes the heldout sentences; shipped_only rows therefore include cap effects and any direct leak",
        },
    };
    mkdirSync(opts.outDir, { recursive: true });
    writeFileSync(join(opts.outDir, "leak-audit.json"), JSON.stringify(report, null, 2) + "\n", "utf8");

    const md: string[] = [];
    md.push(`# Next-word split leakage audit (${opts.lang})`);
    md.push("");
    md.push(`- Train: ${report.inputs.train_sentences} sentences sha256 ${report.inputs.train_sha256}`);
    md.push(`- Heldout: ${report.inputs.heldout_sentences} sentences sha256 ${report.inputs.heldout_sha256}`);
    md.push(`- Exact heldout sentences found in train: ${exactHeldoutInTrain}`);
    md.push(
        `- 5-token shingles shared with train: ${sharedShingles.size}/${heldoutShingles.size} (${pct(sharedShingles.size, heldoutShingles.size).toFixed(2)}%); heldout sentences with any shared shingle: ${heldoutWithSharedShingle.size} (${pct(heldoutWithSharedShingle.size, heldoutSentences.length).toFixed(2)}%)`,
    );
    md.push(
        `- Heldout token types: ${heldoutLowerTokens.size}; seen in train corpus: ${heldoutTokensInTrainCorpus}; heldout-only: ${heldoutOnlyTokens.length}`,
    );
    md.push(
        `- Heldout-only token types in train-only lexicon: ${lexiconOverlap.heldout_only_tokens_in_train_pack_lexicon.length}; in shipped lexicon: ${lexiconOverlap.heldout_only_tokens_in_shipped_pack_lexicon.length}`,
    );
    md.push(
        `- Curated lexicon words in heldout tokens: ${lexiconOverlap.curated_lexicon_in_heldout_tokens.length}; exclusive to heldout: ${lexiconOverlap.curated_lexicon_in_heldout_only_tokens.length}`,
    );
    for (const mode of ["bigram", "trigram"] as const) {
        const s = summarizePairs(mode === "bigram" ? bigram : trigram);
        md.push("");
        md.push(`## ${mode} pairs`);
        md.push(`- pairs: ${s.pairs}; train pack row present: ${s.train_pack_row_present} (${s.train_pack_row_present_pct.toFixed(2)}%); shipped row present: ${s.shipped_pack_row_present} (${s.shipped_pack_row_present_pct.toFixed(2)}%)`);
        md.push(`- shipped-only rows matching heldout (upper bound): ${s.shipped_only_row_present} (${s.shipped_only_row_present_pct.toFixed(2)}%); unique: ${s.unique_shipped_only_pairs}`);
        const c = s.shipped_only_classification;
        md.push(`- direct leak from heldout (train_count < ${c.min_ngram_count}): ${c.direct_leak_unique_pairs} unique pairs, ${c.direct_leak_occurrences} occurrences (${c.direct_leak_occurrences_pct.toFixed(3)}%)`);
        md.push(`- train_count >= ${c.min_ngram_count} (payload budget/pruning effect): ${c.truncation_cap_effect_unique_pairs} unique pairs, ${c.truncation_cap_effect_occurrences} occurrences (${c.truncation_cap_effect_occurrences_pct.toFixed(3)}%)`);
        if (c.direct_leak_samples.length > 0) {
            const samples = c.direct_leak_samples
                .map((x) => `${x.context} -> ${x.next} (train_count=${x.train_count}, heldout=${x.heldout_occurrences})`)
                .join("; ");
            md.push(`- direct leak samples: ${samples}`);
        }
        md.push(`- curated row matches: ${s.curated_row_match_pairs} (${s.curated_row_match_pairs_pct.toFixed(2)}%); curated context overrides: ${s.curated_context_override_pairs} (${s.curated_context_override_pairs_pct.toFixed(2)}%)`);
    }
    md.push("");
    writeFileSync(join(opts.outDir, "leak-audit.md"), md.join("\n"), "utf8");
    console.log(md.join("\n"));
    console.log(`output: ${join(opts.outDir, "leak-audit.json")}`);
}

try {
    main();
} catch (error) {
    console.error(`audit_nextword_leak: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
