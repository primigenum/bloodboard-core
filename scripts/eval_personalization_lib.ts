// Shared helpers for the deterministic personalization evaluation harness.
//
// The heldout tokenizer mirrors `eval_nextword.ts` byte-for-byte in behavior so
// both harnesses count the same (prev, current) -> next units on the same TSV.
// The history/evaluation split is a pure function of `(id, sentence)`:
//
//   top32bits(sha256("blood-personalization-v1:" + id + ":" + sentence)) % 1000
//     < history_permille  -> history stream
//     otherwise           -> evaluation stream
//
// Tokenization uses the pack `word_chars` (lowercased) and trims leading and
// trailing apostrophes; only EN normalizes the typographic apostrophe U+2019 to
// ASCII `'`. Sentences with fewer than two tokens are dropped, as in
// `eval_nextword.ts`.

export interface RulesJson {
    word_chars: string;
    fold: Array<{ from: string; to: string }>;
}

export interface HeldoutSentence {
    id: string;
    sentence: string;
    tokens: string[];
    normalized: string;
}

export class PersonalizationError extends Error {}

export function fail(message: string): never {
    throw new PersonalizationError(message);
}

export function sha256Hex(text: string): string {
    return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

export function sha256Bytes(bytes: Uint8Array): string {
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

export function makeTokenizer(wordChars: Set<string>, normalizeApostrophes: boolean): (sentence: string) => string[] {
    return (sentence: string): string[] => {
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
    };
}

export function normalizeTokens(tokens: string[]): string {
    return tokens.map((t) => t.toLowerCase()).join(" ");
}

export function parseHeldoutSentences(text: string, tokenize: (sentence: string) => string[]): HeldoutSentence[] {
    const sentences: HeldoutSentence[] = [];
    for (const rawLine of text.split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0) continue;
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const sentence = parts.slice(2).join("\t");
        const tokens = tokenize(sentence);
        if (tokens.length < 2) continue;
        sentences.push({
            id: parts[0]!,
            sentence,
            tokens,
            normalized: normalizeTokens(tokens),
        });
    }
    return sentences;
}

export function splitHash(id: string, sentence: string): number {
    const digest = new Bun.CryptoHasher("sha256").update(`blood-personalization-v1:${id}:${sentence}`).digest();
    const top =
        (((digest[0]! << 24) | (digest[1]! << 16) | (digest[2]! << 8) | digest[3]!) >>> 0);
    return top % 1000;
}

export interface SplitStats {
    history_permille: number;
    rule: string;
    input_sentences: number;
    duplicate_normalized_dropped: number;
    kept_sentences: number;
    history_sentences: number;
    evaluation_sentences: number;
    history_tokens: number;
    evaluation_tokens: number;
    history_unique_normalized: number;
    evaluation_unique_normalized: number;
    history_duplicate_normalized: number;
    evaluation_duplicate_normalized: number;
    overlap_normalized: number;
    disjoint: boolean;
    history_sha256: string;
    evaluation_sha256: string;
}

export interface SplitResult {
    history: HeldoutSentence[];
    evaluation: HeldoutSentence[];
    stats: SplitStats;
}

function streamSha256(sentences: HeldoutSentence[]): string {
    let payload = "";
    for (const s of sentences) payload += `${s.id}\t${s.normalized}\n`;
    return sha256Hex(payload);
}

/// Splits heldout sentences into history and evaluation streams. Sentences whose
/// normalized token stream already appeared earlier in the file are collapsed
/// before splitting (first occurrence wins), the same policy the heldout builder
/// uses for exact duplicates: punctuation or case variants of one sentence must
/// not land on opposite sides. The normalized sets are verified disjoint and the
/// split fails if any overlap remains.
export function splitHeldout(sentences: HeldoutSentence[], historyPermille: number): SplitResult {
    if (!Number.isSafeInteger(historyPermille) || historyPermille < 1 || historyPermille > 999) {
        fail(`--history-permille must be an integer in 1..999 (got ${historyPermille})`);
    }
    const history: HeldoutSentence[] = [];
    const evaluation: HeldoutSentence[] = [];
    const seenNormalized = new Set<string>();
    let droppedDuplicates = 0;
    for (const s of sentences) {
        if (seenNormalized.has(s.normalized)) {
            droppedDuplicates += 1;
            continue;
        }
        seenNormalized.add(s.normalized);
        if (splitHash(s.id, s.sentence) < historyPermille) history.push(s);
        else evaluation.push(s);
    }
    const historySet = new Set<string>();
    let historyDuplicates = 0;
    for (const s of history) {
        if (historySet.has(s.normalized)) historyDuplicates += 1;
        historySet.add(s.normalized);
    }
    const evaluationSet = new Set<string>();
    let evaluationDuplicates = 0;
    for (const s of evaluation) {
        if (evaluationSet.has(s.normalized)) evaluationDuplicates += 1;
        evaluationSet.add(s.normalized);
    }
    let overlap = 0;
    for (const norm of historySet) if (evaluationSet.has(norm)) overlap += 1;
    if (overlap > 0) {
        fail(`split overlap: ${overlap} normalized sentences appear in both history and evaluation`);
    }
    const stats: SplitStats = {
        history_permille: historyPermille,
        rule: "top32bits(sha256(\"blood-personalization-v1:\" + id + \":\" + sentence)) mod 1000 < history_permille",
        input_sentences: sentences.length,
        duplicate_normalized_dropped: droppedDuplicates,
        kept_sentences: history.length + evaluation.length,
        history_sentences: history.length,
        evaluation_sentences: evaluation.length,
        history_tokens: history.reduce((sum, s) => sum + s.tokens.length, 0),
        evaluation_tokens: evaluation.reduce((sum, s) => sum + s.tokens.length, 0),
        history_unique_normalized: historySet.size,
        evaluation_unique_normalized: evaluationSet.size,
        history_duplicate_normalized: historyDuplicates,
        evaluation_duplicate_normalized: evaluationDuplicates,
        overlap_normalized: overlap,
        disjoint: overlap === 0,
        history_sha256: streamSha256(history),
        evaluation_sha256: streamSha256(evaluation),
    };
    return { history, evaluation, stats };
}

export type LearnFn = (prev2: string, prev1: string, next: string, delta: number) => number;

export interface FeedStats {
    sentences: number;
    bigram_calls: number;
    trigram_calls: number;
    calls: number;
    accepted: number;
    rejected: number;
}

/// Feeds the simulated history the way the app's LearningPolicy does: for every
/// token `i >= 1` learn the bigram `("", t[i-1], t[i], 1)` and, when `i >= 2`,
/// the trigram `(t[i-2], t[i-1], t[i], 1)`.
export function feedHistoryLearn(learn: LearnFn, sentences: HeldoutSentence[]): FeedStats {
    const stats: FeedStats = {
        sentences: sentences.length,
        bigram_calls: 0,
        trigram_calls: 0,
        calls: 0,
        accepted: 0,
        rejected: 0,
    };
    const record = (prev2: string, prev1: string, next: string): void => {
        const rc = learn(prev2, prev1, next, 1);
        stats.calls += 1;
        if (rc === 0) stats.accepted += 1;
        else stats.rejected += 1;
    };
    for (const s of sentences) {
        const t = s.tokens;
        for (let i = 1; i < t.length; i++) {
            stats.bigram_calls += 1;
            record("", t[i - 1]!, t[i]!);
            if (i >= 2) {
                stats.trigram_calls += 1;
                record(t[i - 2]!, t[i - 1]!, t[i]!);
            }
        }
    }
    return stats;
}
