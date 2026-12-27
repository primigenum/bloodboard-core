// Deterministic train/heldout split for next-word evaluation on Tatoeba exports.
//
// Usage (from teclado_blood_core/):
//   bun scripts/prepare_nextword_eval.ts <es|en|ru> <sentences.tsv> <output_dir>
//     [--heldout-permille N] [--decontaminate-shingles]
//
// The split is a pure function of the normalized sentence text: sha256(sentence)
// first 32 bits modulo 1000 below the threshold goes to heldout. No timestamps or
// randomness are written, so two runs produce byte-identical outputs. Exact
// duplicate sentences are collapsed before splitting so one sentence can never
// appear in both train and heldout.
//
// With --decontaminate-shingles, heldout sentences sharing any 5-token lowercase
// shingle with a train sentence are dropped (same shingle definition as
// audit_nextword_leak.ts); train is unchanged, so the audit must show zero shared
// shingles for the decontaminated heldout.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const LANG_CODES: Record<string, string> = { es: "spa", en: "eng", ru: "rus" };
const DEFAULT_HELDOUT_PERMILLE = 9;
const MAX_SENTENCES = 3_000_000;
const DECONTAMINATE_SHINGLE_TOKENS = 5;

interface RulesJson {
    word_chars: string;
}

class SplitError extends Error {}

function fail(message: string): never {
    throw new SplitError(message);
}

function cmpText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function sha256Hex(text: string): string {
    return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

function parseArgs(): { lang: string; input: string; outDir: string; permille: number; decontaminate: boolean } {
    const args = Bun.argv.slice(2);
    const positional: string[] = [];
    let permille = DEFAULT_HELDOUT_PERMILLE;
    let decontaminate = false;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === "--heldout-permille") {
            const value = args[++i];
            if (!value || !/^\d+$/.test(value)) fail("--heldout-permille requires an integer 0..1000");
            permille = Number.parseInt(value, 10);
            if (permille < 0 || permille > 1000) fail("--heldout-permille must be 0..1000");
        } else if (arg === "--decontaminate-shingles") {
            decontaminate = true;
        } else if (arg.startsWith("--")) {
            fail(`unknown option: ${arg}`);
        } else {
            positional.push(arg);
        }
    }
    if (positional.length !== 3) {
        fail(
            "usage: bun scripts/prepare_nextword_eval.ts <es|en|ru> <sentences.tsv> <output_dir> [--heldout-permille N] [--decontaminate-shingles]",
        );
    }
    const [lang, input, outDir] = positional;
    if (!LANG_CODES[lang]) fail(`unknown language id: ${lang} (expected es, en or ru)`);
    return { lang, input, outDir, permille, decontaminate };
}

function main(): void {
    const { lang, input, outDir, permille, decontaminate } = parseArgs();
    if (!existsSync(input)) fail(`missing corpus file: ${input}`);
    const rulesPath = join(import.meta.dir, "..", "packs", lang, "rules.json");
    if (!existsSync(rulesPath)) fail(`missing rules file: ${rulesPath}`);
    const rules = JSON.parse(readFileSync(rulesPath, "utf8")) as RulesJson;
    if (typeof rules.word_chars !== "string" || rules.word_chars.length === 0) {
        fail("rules.json: word_chars must be a non-empty string");
    }
    const wordChars = new Set(Array.from(rules.word_chars.toLowerCase()));

    function isWordChar(ch: string): boolean {
        return wordChars.has(ch.toLowerCase());
    }

    function tokenize(sentence: string): string[] {
        const tokens: string[] = [];
        let current = "";
        for (const ch of sentence) {
            if (isWordChar(ch)) {
                current += ch;
            } else if (current.length > 0) {
                tokens.push(current);
                current = "";
            }
        }
        if (current.length > 0) tokens.push(current);
        return tokens;
    }

    const rawText = readFileSync(input, "utf8");
    const rawLines = rawText.split("\n");
    const audit = {
        input_lines: rawLines.length,
        empty_lines: 0,
        malformed_lines: 0,
        bad_id_lines: 0,
        lang_mismatch_lines: 0,
        empty_sentence_lines: 0,
        short_sentence_lines: 0,
        duplicate_id_lines: 0,
        duplicate_sentence_lines: 0,
        sentences_kept: 0,
        min_id: "",
        max_id: "",
    };
    const rows: Array<{ id: string; idNum: number; code: string; sentence: string }> = [];
    const seenIds = new Set<string>();
    const seenSentences = new Set<string>();
    let tokenTotal = 0;
    const lowerTokenSet = new Set<string>();
    const surfaceTokenSet = new Set<string>();
    let uppercaseTokenCount = 0;

    for (const rawLine of rawLines) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0) {
            audit.empty_lines += 1;
            continue;
        }
        const parts = line.split("\t");
        if (parts.length < 3) {
            audit.malformed_lines += 1;
            continue;
        }
        const id = parts[0].trim();
        const code = parts[1].trim();
        const idNum = Number(id);
        if (id.length === 0 || !Number.isSafeInteger(idNum) || idNum < 0) {
            audit.bad_id_lines += 1;
            continue;
        }
        if (code !== LANG_CODES[lang]) {
            audit.lang_mismatch_lines += 1;
            continue;
        }
        const sentence = parts
            .slice(2)
            .join("\t")
            .replace(/\s+/gu, " ")
            .trim();
        if (sentence.length === 0) {
            audit.empty_sentence_lines += 1;
            continue;
        }
        const tokens = tokenize(sentence);
        if (tokens.length < 2) {
            audit.short_sentence_lines += 1;
            continue;
        }
        if (seenIds.has(id)) {
            audit.duplicate_id_lines += 1;
            continue;
        }
        seenIds.add(id);
        if (seenSentences.has(sentence)) {
            audit.duplicate_sentence_lines += 1;
            continue;
        }
        seenSentences.add(sentence);
        rows.push({ id, idNum, code, sentence });
        tokenTotal += tokens.length;
        for (const token of tokens) {
            surfaceTokenSet.add(token);
            const lower = token.toLowerCase();
            lowerTokenSet.add(lower);
            if (token !== lower) uppercaseTokenCount += 1;
        }
        if (rows.length > MAX_SENTENCES) fail(`corpus exceeds ${MAX_SENTENCES} sentences`);
    }

    rows.sort((a, b) => (a.idNum !== b.idNum ? a.idNum - b.idNum : cmpText(a.id, b.id)));
    audit.sentences_kept = rows.length;
    if (rows.length === 0) fail("no usable sentences after cleaning");
    audit.min_id = rows[0].id;
    audit.max_id = rows[rows.length - 1].id;

    const train: typeof rows = [];
    const heldout: typeof rows = [];
    for (const row of rows) {
        const digest = sha256Hex(row.sentence);
        const bucket = Number.parseInt(digest.slice(0, 8), 16) % 1000;
        if (bucket < permille) heldout.push(row);
        else train.push(row);
    }
    if (train.length === 0 || heldout.length === 0) fail("split produced an empty partition");

    const formatRows = (list: typeof rows): string => list.map((r) => `${r.id}\t${r.code}\t${r.sentence}`).join("\n") + "\n";
    const rawHeldoutText = formatRows(heldout);
    let keptHeldout = heldout;
    let decontamination: {
        shingle_tokens: number;
        method: string;
        raw_heldout_lines: number;
        raw_heldout_sha256: string;
        dropped_lines: number;
        kept_lines: number;
        shared_shingles_with_train: number;
        dropped_sentences_with_shared_shingle: number;
    } | null = null;
    if (decontaminate) {
        // Same 5-token lowercase shingle definition as audit_nextword_leak.ts:
        // EN folds the curly apostrophe to "'" before tokenizing and every
        // token loses leading/trailing apostrophes.
        const normalizeApostrophes = lang === "en";
        const auditTokens = (sentence: string): string[] => {
            const rawTokens: string[] = [];
            let current = "";
            for (const raw of sentence) {
                const ch = normalizeApostrophes && raw === "\u2019" ? "'" : raw;
                if (isWordChar(ch)) {
                    current += ch;
                } else if (current.length > 0) {
                    rawTokens.push(current);
                    current = "";
                }
            }
            if (current.length > 0) rawTokens.push(current);
            const out: string[] = [];
            for (const token of rawTokens) {
                let clean = token;
                while (clean.startsWith("'")) clean = clean.slice(1);
                while (clean.endsWith("'")) clean = clean.slice(0, -1);
                if (clean.length > 0) out.push(clean.toLowerCase());
            }
            return out;
        };
        const shingleOf = (tokens: string[], start: number): string =>
            tokens.slice(start, start + DECONTAMINATE_SHINGLE_TOKENS).join("\u0001");
        const heldoutShingles = new Set<string>();
        for (const row of heldout) {
            const tokens = auditTokens(row.sentence);
            for (let i = 0; i + DECONTAMINATE_SHINGLE_TOKENS <= tokens.length; i++) heldoutShingles.add(shingleOf(tokens, i));
        }
        const sharedShingles = new Set<string>();
        for (const row of train) {
            const tokens = auditTokens(row.sentence);
            for (let i = 0; i + DECONTAMINATE_SHINGLE_TOKENS <= tokens.length; i++) {
                const shingle = shingleOf(tokens, i);
                if (heldoutShingles.has(shingle)) sharedShingles.add(shingle);
            }
        }
        const hasSharedShingle = (tokens: string[]): boolean => {
            for (let i = 0; i + DECONTAMINATE_SHINGLE_TOKENS <= tokens.length; i++) {
                if (sharedShingles.has(shingleOf(tokens, i))) return true;
            }
            return false;
        };
        let dropped = 0;
        keptHeldout = [];
        for (const row of heldout) {
            if (hasSharedShingle(auditTokens(row.sentence))) dropped += 1;
            else keptHeldout.push(row);
        }
        decontamination = {
            shingle_tokens: DECONTAMINATE_SHINGLE_TOKENS,
            method: "drop heldout sentences sharing any lowercased token shingle with a train sentence; train is unchanged",
            raw_heldout_lines: heldout.length,
            raw_heldout_sha256: sha256Hex(rawHeldoutText),
            dropped_lines: dropped,
            kept_lines: keptHeldout.length,
            shared_shingles_with_train: sharedShingles.size,
            dropped_sentences_with_shared_shingle: dropped,
        };
        if (keptHeldout.length === 0) fail("decontamination removed every heldout sentence");
    }

    mkdirSync(outDir, { recursive: true });
    const trainText = formatRows(train);
    const heldoutText = formatRows(keptHeldout);
    writeFileSync(join(outDir, "train.tsv"), trainText, "utf8");
    writeFileSync(join(outDir, "heldout.tsv"), heldoutText, "utf8");

    const inputSha = sha256Hex(rawText);
    const split = {
        schema_version: 1,
        language: lang,
        tatoeba_code: LANG_CODES[lang],
        license: "CC BY 2.0 FR",
        source: "Tatoeba sentence export (https://tatoeba.org)",
        input: { file: input.split("/").pop() ?? input, sha256: inputSha, bytes: Buffer.byteLength(rawText, "utf8") },
        rule: {
            normalize: "collapse whitespace runs to one space and trim; keep original id and language code",
            filters: "drop empty, fewer than 2 word tokens, malformed rows, duplicate ids and exact duplicate normalized sentences (first id wins)",
            order: "numeric ascending id",
            partition: `sha256(normalized sentence) first 32 bits modulo 1000 < ${permille} => heldout; else train`,
            random: "none",
        },
        audit: {
            ...audit,
            tokens_total: tokenTotal,
            token_surfaces_distinct: surfaceTokenSet.size,
            token_lower_distinct: lowerTokenSet.size,
            uppercase_token_occurrences: uppercaseTokenCount,
            duplicate_sentences_collapsed: audit.duplicate_sentence_lines,
        },
        outputs: {
            train: { file: "train.tsv", lines: train.length, bytes: Buffer.byteLength(trainText, "utf8"), sha256: sha256Hex(trainText) },
            heldout: {
                file: "heldout.tsv",
                lines: keptHeldout.length,
                bytes: Buffer.byteLength(heldoutText, "utf8"),
                sha256: sha256Hex(heldoutText),
            },
        },
        overlap: {
            duplicate_sentences_between_train_and_heldout: 0,
        },
        ...(decontamination ? { decontamination } : {}),
    };
    writeFileSync(join(outDir, "split.json"), JSON.stringify(split, null, 2) + "\n", "utf8");

    const md: string[] = [];
    md.push(`# Next-word split (${lang})`);
    md.push("");
    md.push(`- Source: Tatoeba sentence export (${LANG_CODES[lang]}), CC BY 2.0 FR, https://tatoeba.org`);
    md.push(`- Input: ${split.input.file}, ${split.input.bytes} bytes, sha256 ${inputSha}`);
    md.push(`- Rule: ${split.rule.partition}`);
    md.push(`- Cleaning: ${split.rule.filters}`);
    md.push(`- Order: ${split.rule.order}; no randomness`);
    md.push("");
    md.push("| Partition | Lines | Bytes | SHA-256 |");
    md.push("| --- | ---: | ---: | --- |");
    md.push(`| train.tsv | ${train.length} | ${split.outputs.train.bytes} | ${split.outputs.train.sha256} |`);
    md.push(`| heldout.tsv | ${keptHeldout.length} | ${split.outputs.heldout.bytes} | ${split.outputs.heldout.sha256} |`);
    md.push("");
    if (decontamination) {
        md.push(
            `- Decontamination: ${decontamination.method} (${decontamination.shingle_tokens}-token shingles); raw heldout ${decontamination.raw_heldout_lines} lines sha256 ${decontamination.raw_heldout_sha256}; dropped ${decontamination.dropped_lines} lines; kept ${decontamination.kept_lines}; shared shingles with train before filtering ${decontamination.shared_shingles_with_train}`,
        );
        md.push("");
    }
    md.push(`Audit: ${JSON.stringify(split.audit)}`);
    md.push("");
    writeFileSync(join(outDir, "split.md"), md.join("\n"), "utf8");

    console.log(`prepare_nextword_eval (${lang})`);
    console.log(`input: ${input} sha256=${inputSha} bytes=${split.input.bytes}`);
    console.log(`audit: ${JSON.stringify(split.audit)}`);
    console.log(`train: ${train.length} lines, ${split.outputs.train.bytes} bytes, sha256=${split.outputs.train.sha256}`);
    console.log(`heldout: ${keptHeldout.length} lines, ${split.outputs.heldout.bytes} bytes, sha256=${split.outputs.heldout.sha256}`);
    if (decontamination) console.log(`decontamination: ${JSON.stringify(decontamination)}`);
    console.log(`output: ${resolve(outDir)}`);
}

try {
    main();
} catch (error) {
    console.error(`prepare_nextword_eval: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
