// Deterministic simulated typing benchmark over the real prediction engine.
//
// Goal: complete a target of N lowercase words (default 1000) taken from the
// public heldout split in the repo, minimizing actions. The simulated user may
// only: type the next needed letter (1 action, 5% chance of pressing an
// adjacent key in the language layout), press space (1), press backspace (1),
// or tap a visible chip (1 action; at most the app's 3 visible chips, in the
// engine's returned order). A letter error is only repaired by backspacing or
// by tapping a correction chip that matches the goal word.
//
// Lookahead boundary: the simulator reads target[committed] (the word being
// typed) and target[committed-1]/target[committed-2] (already committed
// context words for engine calls). It never reads words beyond the current
// goal word; a self-test checks that changing future words does not change
// per-word actions.
//
// Layout error model: QWERTY for es/en (es includes ñ; accented vowels and ü
// use their base key), ЙЦУКЕН for ru (with ё in the top row). Keys are placed
// on a staggered grid; a key's neighbors are the keys in the same row at
// column +-1 and the keys in adjacent rows whose horizontal center is within
// 1.0 key width (orthogonal and diagonal neighbors). On an error the pressed
// key is chosen uniformly among those neighbors (never the intended key).
// Space and backspace never suffer substitution.
//
// Learning mode (--learning) mirrors the app personalization state machine for an
// ordinary text field (learning_enabled on, Sugerencias on, not private):
//   * Boundary commits of a typed word (space after typing it) call learn with
//     COMMIT_DELTA = 1: ("", prev1, word) and, when prev2 is learnable,
//     (prev2, prev1, word) (LearningPolicy.buildUpdates), then confirm promotion.
//   * Chip taps (PREFIX/CORRECTION/NEXT_WORD) call learn with TAP_DELTA = 4 on
//     the chip text and the context before it. A word chip inserts the word plus
//     its trailing space in one write (commitTextForChip), so a chip-resolved
//     word needs no separate space action and adds no commit update or promotion.
//   * Promotion confirmations run on boundary commits of typed words only: after
//     3 confirmations of a word unknown to the pack and absent from the user
//     dictionary (2..32 scalars, valid pack token) it is added with
//     teclado_blood_user_add. Chips never confirm.
//   * The last word of a pass has no trailing boundary action, so only a chip tap
//     on it is learned (no commit delta, no promotion).
// The engine runs with teclado_blood_set_personalization(1) and its suggestion
// caches are invalidated on every personalization mutation. Pass 1 starts clean,
// pass 2 repeats the same target and seed on the learned state, and a disjoint
// text B (default: the next `words` tokens of the heldout stream) is run with a
// clean state and with the state learned from pass 1.
//
// Usage (from teclado_blood_core/):
//   bun scripts/sim_typing_goal.ts --pack packs/es \
//     --heldout eval/predictions/data/es/heldout.tsv \
//     --lib <libteclado_blood_host.so> --lang es --seeds 1,2,3,4,5 \
//     --out <dir>
//   bun scripts/sim_typing_goal.ts --pack packs/es --heldout <heldout.tsv> \
//     --lib <libteclado_blood_host.so> --lang es --seeds 1,2,3,4,5 \
//     --learning --out <dir> [--heldout-b-start 1000]
//   bun scripts/sim_typing_goal.ts --self-test

import { dlopen, FFIType, ptr } from "bun:ffi";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
    buildWordChipsWithKinds,
    chipOriginOf,
    MAX_SUGGESTIONS,
    MAX_WORD_CHARS,
    MIN_CORRECTION_SCALARS,
    nextWordVisibleChips,
    WORD_LONG_MIN_LETTERS,
    WORD_MAX_EDITS_LONG,
    WORD_MAX_EDITS_SHORT,
} from "./replay_traces_lib";
import type { EngineAdapter, NextWordItem, SuggestItem } from "./replay_traces_lib";

const MAX_OUT_BYTES = 1 << 20;
const INITIAL_OUT_BYTES = 65_536;
// App constants: LearningPolicy.COMMIT_DELTA / TAP_DELTA,
// LearningPromotionStore.PROMOTE_COUNT and UserLexiconStore word limits.
const COMMIT_DELTA = 1;
const TAP_DELTA = 4;
const PROMOTE_COUNT = 3;
const MAX_WORD_SCALARS = 32;
const MAX_WORD_UTF8_BYTES = 128;
const NO_REGRESSION_TOLERANCE_PCT = 0.5;

type Strategy = "type" | "next_word" | "prefix" | "greedy";
const STRATEGIES: Strategy[] = ["type", "next_word", "prefix", "greedy"];

interface RulesJson {
    word_chars: string;
    fold: Array<{ from: string; to: string }>;
}

interface Options {
    selfTest: boolean;
    pack: string;
    heldout: string;
    lib: string;
    lang: string;
    outDir: string;
    seeds: number[];
    words: number;
    errorRate: number;
    strategies: Strategy[];
    label: string;
    learning: boolean;
    heldoutBStart: number;
}

class SimError extends Error {}

function fail(message: string): never {
    throw new SimError(message);
}

function parseSeeds(text: string): number[] {
    const seeds: number[] = [];
    for (const part of text.split(",")) {
        const trimmed = part.trim();
        if (trimmed === "") continue;
        if (!/^-?\d+$/.test(trimmed)) fail(`bad seed: ${part}`);
        const value = Number.parseInt(trimmed, 10);
        if (!Number.isSafeInteger(value)) fail(`bad seed: ${part}`);
        seeds.push(value);
    }
    if (seeds.length === 0) fail("no seeds");
    return seeds;
}

function parseStrategies(text: string): Strategy[] {
    const out: Strategy[] = [];
    for (const part of text.split(",")) {
        const name = part.trim();
        if (name === "") continue;
        if (!(STRATEGIES as string[]).includes(name)) fail(`unknown strategy: ${name}`);
        if (!out.includes(name as Strategy)) out.push(name as Strategy);
    }
    if (out.length === 0) fail("no strategies");
    return out;
}

function parseArgs(): Options {
    const args = Bun.argv.slice(2);
    if (args.length === 1 && args[0] === "--self-test") {
        return {
            selfTest: true,
            pack: "",
            heldout: "",
            lib: "",
            lang: "es",
            outDir: "",
            seeds: [1],
            words: 1000,
            errorRate: 0.05,
            strategies: STRATEGIES,
            label: "self-test",
            learning: false,
            heldoutBStart: 1000,
        };
    }
    const values: Record<string, string> = {};
    const flags = new Set<string>();
    const allowed = new Set([
        "pack",
        "heldout",
        "lib",
        "lang",
        "out",
        "seed",
        "seeds",
        "words",
        "error-rate",
        "strategies",
        "label",
        "heldout-b-start",
    ]);
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (!arg.startsWith("--")) fail(`unexpected argument: ${arg}`);
        const name = arg.slice(2);
        if (name === "self-test" || name === "learning") {
            flags.add(name);
            continue;
        }
        if (!allowed.has(name)) fail(`unknown option: --${name}`);
        const value = args[i + 1];
        if (value === undefined) fail(`missing value for --${name}`);
        values[name] = value;
        i += 1;
    }
    if (flags.has("self-test")) fail("--self-test takes no other arguments");
    const seedsText = values["seeds"] ?? "1,2,3,4,5";
    let seeds = parseSeeds(seedsText);
    if (values["seed"] !== undefined) {
        if (values["seeds"] !== undefined) fail("use either --seed or --seeds");
        seeds = parseSeeds(values["seed"]!);
    }
    const words = values["words"] ? Number.parseInt(values["words"], 10) : 1000;
    if (!Number.isSafeInteger(words) || words <= 0) fail("--words must be a positive integer");
    const errorRate = values["error-rate"] !== undefined ? Number(values["error-rate"]) : 0.05;
    if (!Number.isFinite(errorRate) || errorRate < 0 || errorRate > 1) fail("--error-rate must be in [0, 1]");
    const learning = flags.has("learning");
    const heldoutBStart = values["heldout-b-start"] !== undefined
        ? Number.parseInt(values["heldout-b-start"]!, 10)
        : words;
    if (!Number.isSafeInteger(heldoutBStart) || heldoutBStart < 0) {
        fail("--heldout-b-start must be a non-negative integer");
    }
    if (learning && heldoutBStart < words) {
        fail("--heldout-b-start must be >= --words so text B is disjoint from text A");
    }
    return {
        selfTest: false,
        pack: values["pack"] ?? "packs/es",
        heldout: values["heldout"] ?? "eval/predictions/data/es/heldout.tsv",
        lib: values["lib"] ?? "",
        lang: values["lang"] ?? "es",
        outDir: values["out"] ?? "",
        seeds,
        words,
        errorRate,
        strategies: parseStrategies(values["strategies"] ?? STRATEGIES.join(",")),
        label: values["label"] ?? values["lang"] ?? "es",
        learning,
        heldoutBStart,
    };
}

function sha256Text(text: string): string {
    return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}

function sha256Bytes(bytes: Uint8Array): string {
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function cpCount(text: string): number {
    return Array.from(text).length;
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

// --- Keyboard layouts and adjacency error model ------------------------------------

interface LayoutSpec {
    name: string;
    rows: string[];
    offsets: number[];
    accentBase: Record<string, string>;
}

const LAYOUTS: Record<string, LayoutSpec> = {
    es: {
        name: "qwerty_es",
        rows: ["qwertyuiop", "asdfghjklñ", "zxcvbnm"],
        offsets: [0, 0.5, 0.75],
        accentBase: { á: "a", é: "e", í: "i", ó: "o", ú: "u", ü: "u" },
    },
    en: {
        name: "qwerty_en",
        rows: ["qwertyuiop", "asdfghjkl'", "zxcvbnm"],
        offsets: [0, 0.5, 0.75],
        accentBase: {},
    },
    ru: {
        name: "jcuken_ru",
        rows: ["ёйцукенгшщзхъ", "фывапролджэ", "ячсмитьбю"],
        offsets: [0, 0.5, 0.75],
        accentBase: {},
    },
};

const ADJACENCY_RULE =
    "same row column +-1 or adjacent row with horizontal center within 1.0 key width; offset rows 0, 0.5, 0.75; uniform among neighbors";

interface NeighborMap {
    layout: string;
    neighbors: Record<string, string[]>;
}

function buildNeighborMap(lang: string, alphabet: string[]): NeighborMap {
    const spec = LAYOUTS[lang];
    if (!spec) fail(`no keyboard layout for language: ${lang}`);
    const positions = new Map<string, { row: number; x: number }>();
    spec.rows.forEach((row, rowIndex) => {
        Array.from(row).forEach((key, col) => {
            positions.set(key, { row: rowIndex, x: col + (spec.offsets[rowIndex] ?? 0) });
        });
    });
    const layoutKeys: string[] = [];
    for (const row of spec.rows) for (const key of Array.from(row)) layoutKeys.push(key);
    const neighbors: Record<string, string[]> = {};
    for (const ch of alphabet) {
        const base = spec.accentBase[ch] ?? ch;
        const pos = positions.get(base);
        const list: string[] = [];
        if (pos) {
            for (const key of layoutKeys) {
                if (key === base) continue;
                const other = positions.get(key)!;
                if (Math.abs(other.row - pos.row) > 1) continue;
                if (Math.abs(other.x - pos.x) <= 1.0 + 1e-9) list.push(key);
            }
        } else {
            // Out-of-layout character (e.g. apostrophe in a pack without one):
            // uniform over every layout key except the character itself.
            for (const key of layoutKeys) if (key !== ch) list.push(key);
        }
        neighbors[ch] = list;
    }
    return { layout: spec.name, neighbors };
}

interface Substitution {
    char: string;
    injected: boolean;
}

function typeLetter(
    intended: string,
    rng: () => number,
    neighborMap: NeighborMap,
    errorRate: number,
): Substitution {
    const draw = rng();
    if (draw >= errorRate) return { char: intended, injected: false };
    const neighbors = neighborMap.neighbors[intended] ?? [];
    if (neighbors.length === 0) return { char: intended, injected: false };
    const pick = neighbors[Math.floor(rng() * neighbors.length)]!;
    if (pick === intended) return { char: intended, injected: false };
    return { char: pick, injected: true };
}

// --- Simulation --------------------------------------------------------------------

interface RunResult {
    strategy: Strategy;
    seed: number;
    success: boolean;
    words_completed: number;
    target_words: number;
    actions_total: number;
    letters_typed: number;
    spaces_typed: number;
    backspaces: number;
    chip_taps: number;
    next_word_taps: number;
    prefix_taps: number;
    correction_taps: number;
    words_typed_fully: number;
    words_by_next_word: number;
    words_by_prefix: number;
    words_by_correction: number;
    next_word_boundaries: number;
    next_word_top1_hits: number;
    next_word_top3_hits: number;
    next_word_top1_rate: number;
    next_word_top3_rate: number;
    word_chip_match_words: number;
    word_chip_top1_hits: number;
    word_chip_top1_rate: number;
    errors_injected: number;
    errors_fixed_backspace: number;
    errors_fixed_correction: number;
    per_word_actions?: number[];
    learn_calls?: number;
    user_adds?: number;
}

interface LearningStats {
    learn_calls: number;
    user_adds: number;
}

// Mirrors the host-side learning side of the app (TecladoBloodService
// applyLearning/confirmPromotion) without knowing about the engine transport.
interface LearningHooks {
    learn(prev2: string, prev1: string, next: string, delta: number): void;
    confirmPromotion(word: string): void;
    isLearnableWord(word: string): boolean;
    stats(): LearningStats;
}

type LearningOp =
    | { kind: "learn"; prev2: string; prev1: string; next: string; delta: number }
    | { kind: "user_add"; word: string }
    | { kind: "promote_pending"; word: string; count: number };

interface LearningControl extends LearningHooks {
    reset(): void;
    setPersonalization(enabled: boolean): void;
    beginRecording(): void;
    endRecording(): LearningOp[];
    replay(ops: readonly LearningOp[]): void;
}

interface SimulateOptions {
    errorRate: number;
    neighborMap: NeighborMap;
    rng?: () => number;
    collectTrace?: boolean;
    learning?: LearningHooks;
}

// Mirrors LearningPolicy.buildUpdates: both the bigram row ("", prev1, word) and,
// when prev2 is learnable, the trigram row (prev2, prev1, word); gated on the
// pack token rule through isLearnableWord (empty prev1 blocks learning, so the
// first word of a text never learns).
function applyLearnUpdates(
    learning: LearningHooks,
    word: string,
    prev1: string,
    prev2: string,
    delta: number,
): void {
    if (!learning.isLearnableWord(word)) return;
    if (!learning.isLearnableWord(prev1)) return;
    learning.learn("", prev1, word, delta);
    if (learning.isLearnableWord(prev2)) learning.learn(prev2, prev1, word, delta);
}

function simulate(
    strategy: Strategy,
    target: readonly string[],
    seed: number,
    engine: EngineAdapter,
    opts: SimulateOptions,
): RunResult {
    const rng = opts.rng ?? mulberry32(seed);
    const learning = opts.learning;
    const learnStart = learning?.stats();
    const n = target.length;
    let committed = 0;
    let current = "";
    let actionsTotal = 0;
    let lettersTyped = 0;
    let spacesTyped = 0;
    let backspaces = 0;
    let nextWordTaps = 0;
    let prefixTaps = 0;
    let correctionTaps = 0;
    let wordsTypedFully = 0;
    let wordsByNextWord = 0;
    let wordsByPrefix = 0;
    let wordsByCorrection = 0;
    let nextWordBoundaries = 0;
    let nextWordTop1Hits = 0;
    let nextWordTop3Hits = 0;
    let wordChipMatchWords = 0;
    let wordChipTop1Hits = 0;
    let errorsInjected = 0;
    let errorsFixedBackspace = 0;
    let errorsFixedCorrection = 0;
    let currentResolvedByChip = false;
    const perWordActions: number[] | undefined = opts.collectTrace ? [] : undefined;
    let wordStartActions = 0;
    const useNextWord = strategy === "next_word" || strategy === "greedy";
    const useWordChips = strategy === "prefix" || strategy === "greedy";

    const contextWords = (): { prev1: string; prev2: string } => ({
        prev1: committed >= 1 ? target[committed - 1]! : "",
        prev2: committed >= 2 ? target[committed - 2]! : "",
    });

    while (committed < n) {
        // Lookahead boundary: only the current goal word (index = committed) is
        // read; contextWords() reads only already committed words.
        const goalWord = target[committed]!;

        if (current === "") {
            if (useNextWord && committed >= 1) {
                const { prev1, prev2 } = contextWords();
                const items = engine.nextWords(prev2, prev1);
                const chips = nextWordVisibleChips(items);
                nextWordBoundaries += 1;
                if (chips.length > 0 && chips[0]!.text === goalWord) nextWordTop1Hits += 1;
                const match = chips.find((chip) => chip.text === goalWord);
                if (match) {
                    nextWordTop3Hits += 1;
                    nextWordTaps += 1;
                    actionsTotal += 1;
                    wordsByNextWord += 1;
                    if (learning) applyLearnUpdates(learning, goalWord, prev1, prev2, TAP_DELTA);
                    committed += 1;
                    if (perWordActions) {
                        perWordActions.push(actionsTotal - wordStartActions);
                        wordStartActions = actionsTotal;
                    }
                    continue;
                }
            }
        } else if (current === goalWord) {
            // Word complete: typed words need an explicit space action (except the
            // last word). A word chip already committed the word plus its trailing
            // space in the same tap (commitTextForChip), so it charges no space
            // action and fires only the tap learning update.
            if (committed < n - 1) {
                if (!currentResolvedByChip) {
                    spacesTyped += 1;
                    actionsTotal += 1;
                }
                if (learning && !currentResolvedByChip) {
                    const { prev1, prev2 } = contextWords();
                    applyLearnUpdates(learning, current, prev1, prev2, COMMIT_DELTA);
                    learning.confirmPromotion(current);
                }
            }
            if (currentResolvedByChip) currentResolvedByChip = false;
            else wordsTypedFully += 1;
            committed += 1;
            current = "";
            if (perWordActions) {
                perWordActions.push(actionsTotal - wordStartActions);
                wordStartActions = actionsTotal;
            }
            continue;
        }

        if (useWordChips && current !== "" && cpCount(current) <= MAX_WORD_CHARS) {
            const { prev1, prev2 } = contextWords();
            const scalars = cpCount(current);
            const maxEdits = scalars >= WORD_LONG_MIN_LETTERS ? WORD_MAX_EDITS_LONG : WORD_MAX_EDITS_SHORT;
            const wantCorrections = scalars >= MIN_CORRECTION_SCALARS;
            const items = engine.suggestExCtx(current, prev1, prev2, maxEdits, wantCorrections);
            const chips = buildWordChipsWithKinds(current, items, wantCorrections);
            const wasMismatch = !goalWord.startsWith(current);
            const matchIndex = chips.findIndex(
                (chip) => (chip.kind === "PREFIX" || chip.kind === "CORRECTION") && chip.text === goalWord,
            );
            if (matchIndex >= 0) {
                const chip = chips[matchIndex]!;
                wordChipMatchWords += 1;
                if (matchIndex === 0) wordChipTop1Hits += 1;
                actionsTotal += 1;
                if (chip.kind === "PREFIX") {
                    prefixTaps += 1;
                    wordsByPrefix += 1;
                } else {
                    correctionTaps += 1;
                    wordsByCorrection += 1;
                    if (wasMismatch) errorsFixedCorrection += 1;
                }
                if (learning) applyLearnUpdates(learning, goalWord, prev1, prev2, TAP_DELTA);
                current = goalWord;
                currentResolvedByChip = true;
                continue;
            }
        }

        if (!goalWord.startsWith(current)) {
            // Diverged by an injected key error: backspace the wrong last char.
            backspaces += 1;
            actionsTotal += 1;
            errorsFixedBackspace += 1;
            const chars = Array.from(current);
            chars.pop();
            current = chars.join("");
            continue;
        }

        // Proper prefix of the goal word: type the next needed letter.
        const chars = Array.from(current);
        const needed = Array.from(goalWord)[chars.length]!;
        const typed = typeLetter(needed, rng, opts.neighborMap, opts.errorRate);
        lettersTyped += 1;
        actionsTotal += 1;
        if (typed.injected) errorsInjected += 1;
        current += typed.char;
    }

    const success = committed === n && current === "";
    const ratio = (num: number, den: number): number => (den === 0 ? 0 : num / den);
    const learnEnd = learning?.stats();
    return {
        strategy,
        seed,
        success,
        words_completed: committed,
        target_words: n,
        actions_total: actionsTotal,
        letters_typed: lettersTyped,
        spaces_typed: spacesTyped,
        backspaces,
        chip_taps: nextWordTaps + prefixTaps + correctionTaps,
        next_word_taps: nextWordTaps,
        prefix_taps: prefixTaps,
        correction_taps: correctionTaps,
        words_typed_fully: wordsTypedFully,
        words_by_next_word: wordsByNextWord,
        words_by_prefix: wordsByPrefix,
        words_by_correction: wordsByCorrection,
        next_word_boundaries: nextWordBoundaries,
        next_word_top1_hits: nextWordTop1Hits,
        next_word_top3_hits: nextWordTop3Hits,
        next_word_top1_rate: ratio(nextWordTop1Hits, nextWordBoundaries),
        next_word_top3_rate: ratio(nextWordTop3Hits, nextWordBoundaries),
        word_chip_match_words: wordChipMatchWords,
        word_chip_top1_hits: wordChipTop1Hits,
        word_chip_top1_rate: ratio(wordChipTop1Hits, wordChipMatchWords),
        errors_injected: errorsInjected,
        errors_fixed_backspace: errorsFixedBackspace,
        errors_fixed_correction: errorsFixedCorrection,
        ...(perWordActions ? { per_word_actions: perWordActions } : {}),
        ...(learning && learnStart && learnEnd
            ? {
                  learn_calls: learnEnd.learn_calls - learnStart.learn_calls,
                  user_adds: learnEnd.user_adds - learnStart.user_adds,
              }
            : {}),
    };
}

// --- Engine binding (same C ABI / bun:ffi path as eval_nextword.ts) -----------------

interface EngineHandle {
    adapter: EngineAdapter;
    learning?: LearningControl;
    close(): void;
}

function openEngine(libPath: string, packAbs: string, learningWordChars?: Set<string>): EngineHandle {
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
        teclado_blood_is_known: {
            args: [FFIType.u64, FFIType.ptr, FFIType.u64],
            returns: FFIType.i64,
        },
        teclado_blood_user_add: {
            args: [FFIType.u64, FFIType.ptr, FFIType.u64],
            returns: FFIType.i64,
        },
        teclado_blood_user_clear: { args: [FFIType.u64], returns: FFIType.i64 },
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
        teclado_blood_set_personalization: {
            args: [FFIType.u64, FFIType.u32],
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

    const suggestCache = new Map<string, SuggestItem[]>();
    const nextCache = new Map<string, NextWordItem[]>();
    const adapter: EngineAdapter = {
        suggestExCtx(word, prev1, prev2, maxEdits, wantCorrections) {
            const key = `${word}\u0000${prev1}\u0000${prev2}\u0000${maxEdits}\u0000${wantCorrections ? 1 : 0}`;
            let cached = suggestCache.get(key);
            if (cached === undefined) {
                if (suggestCache.size > 200_000) suggestCache.clear();
                cached = suggestExCtx(word, prev1, prev2, maxEdits, wantCorrections);
                suggestCache.set(key, cached);
            }
            return cached;
        },
        nextWords(prev, current) {
            const key = `${prev}\u0000${current}`;
            let cached = nextCache.get(key);
            if (cached === undefined) {
                if (nextCache.size > 50_000) nextCache.clear();
                cached = nextWords(prev, current);
                nextCache.set(key, cached);
            }
            return cached;
        },
    };
    // Learning mode only: mirrors the app's learning hooks on the engine's personal
    // layers. Cache invalidation runs on every mutation so suggestions always see
    // the current personal state; default mode keeps its cache untouched.
    let learning: LearningControl | undefined;
    if (learningWordChars) {
        const isLearnable = (word: string): boolean => {
            if (word.length === 0) return false;
            if (cpCount(word) > MAX_WORD_SCALARS) return false;
            if (encoder.encode(word).length > MAX_WORD_UTF8_BYTES) return false;
            for (const ch of word) {
                if (!learningWordChars.has(ch.toLowerCase())) return false;
            }
            return true;
        };
        const stats: LearningStats = { learn_calls: 0, user_adds: 0 };
        const pending = new Map<string, number>();
        let recording: LearningOp[] | null = null;

        const callIsKnown = (word: string): number => {
            const wb = encoder.encode(word);
            const rc = Number(lib.symbols.teclado_blood_is_known(handle, ptr(wb), BigInt(wb.length)));
            if (rc < 0) fail(`is_known rc=${rc}`);
            return rc;
        };
        const callUserAdd = (word: string): number => {
            const wb = encoder.encode(word);
            const rc = Number(lib.symbols.teclado_blood_user_add(handle, ptr(wb), BigInt(wb.length)));
            suggestCache.clear();
            nextCache.clear();
            return rc;
        };
        const callLearn = (prev2: string, prev1: string, next: string, delta: number): number => {
            const p2 = encoder.encode(prev2);
            const p1 = encoder.encode(prev1);
            const nx = encoder.encode(next);
            const rc = Number(
                lib.symbols.teclado_blood_learn(
                    handle,
                    p2.length > 0 ? ptr(p2) : ptr(emptyBuf),
                    BigInt(p2.length),
                    ptr(p1),
                    BigInt(p1.length),
                    ptr(nx),
                    BigInt(nx.length),
                    delta,
                ),
            );
            suggestCache.clear();
            nextCache.clear();
            return rc;
        };
        const applyOp = (op: LearningOp): void => {
            if (op.kind === "learn") {
                const rc = callLearn(op.prev2, op.prev1, op.next, op.delta);
                if (rc !== 0) fail(`learn rc=${rc}`);
            } else if (op.kind === "user_add") {
                const rc = callUserAdd(op.word);
                if (rc !== 1) fail(`user_add rc=${rc}`);
                pending.delete(op.word.toLowerCase());
            } else if (op.count > 0) {
                pending.set(op.word.toLowerCase(), op.count);
            } else {
                pending.delete(op.word.toLowerCase());
            }
        };

        learning = {
            learn(prev2, prev1, next, delta) {
                applyOp({ kind: "learn", prev2, prev1, next, delta });
                stats.learn_calls += 1;
                if (recording) recording.push({ kind: "learn", prev2, prev1, next, delta });
            },
            confirmPromotion(word) {
                if (!isLearnable(word) || cpCount(word) < 2) return;
                if (callIsKnown(word) !== 0) return;
                const key = word.toLowerCase();
                const count = Math.min(PROMOTE_COUNT, (pending.get(key) ?? 0) + 1);
                if (count < PROMOTE_COUNT) {
                    pending.set(key, count);
                    if (recording) recording.push({ kind: "promote_pending", word, count });
                    return;
                }
                const rc = callUserAdd(word);
                pending.delete(key);
                if (rc === 1) {
                    stats.user_adds += 1;
                    if (recording) recording.push({ kind: "user_add", word });
                } else if (recording) {
                    // Rejected/limit promotions drop the row like the app's NOOP.
                    recording.push({ kind: "promote_pending", word, count: 0 });
                }
            },
            isLearnableWord: isLearnable,
            stats() {
                return { learn_calls: stats.learn_calls, user_adds: stats.user_adds };
            },
            reset() {
                const rcLearn = Number(lib.symbols.teclado_blood_learn_clear(handle));
                if (rcLearn !== 0) fail(`learn_clear rc=${rcLearn}`);
                const rcUser = Number(lib.symbols.teclado_blood_user_clear(handle));
                if (rcUser !== 0) fail(`user_clear rc=${rcUser}`);
                pending.clear();
                stats.learn_calls = 0;
                stats.user_adds = 0;
                suggestCache.clear();
                nextCache.clear();
            },
            setPersonalization(enabled) {
                const rc = Number(lib.symbols.teclado_blood_set_personalization(handle, enabled ? 1 : 0));
                if (rc !== 0) fail(`set_personalization rc=${rc}`);
                suggestCache.clear();
                nextCache.clear();
            },
            beginRecording() {
                recording = [];
            },
            endRecording() {
                const ops = recording ?? [];
                recording = null;
                return ops;
            },
            replay(ops) {
                for (const op of ops) {
                    applyOp(op);
                    if (op.kind === "learn") stats.learn_calls += 1;
                    else if (op.kind === "user_add") stats.user_adds += 1;
                }
            },
        };
    }
    return {
        adapter,
        ...(learning ? { learning } : {}),
        close() {
            lib.symbols.teclado_blood_close(handle);
            lib.symbols.blood_thread_leave();
        },
    };
}

// --- Corpus and pack helpers --------------------------------------------------------

function tokenizeSentence(sentence: string, wordChars: Set<string>, normalizeApostrophes: boolean): string[] {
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

function loadTargetWords(
    heldoutText: string,
    wordChars: Set<string>,
    normalizeApostrophes: boolean,
    count: number,
    start = 0,
): string[] {
    const words: string[] = [];
    let seen = 0;
    for (const rawLine of heldoutText.split("\n")) {
        const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
        if (line.length === 0) continue;
        const parts = line.split("\t");
        if (parts.length < 3) continue;
        const sentence = parts.slice(2).join("\t");
        for (const token of tokenizeSentence(sentence, wordChars, normalizeApostrophes)) {
            seen += 1;
            if (seen <= start) continue;
            words.push(token);
            if (words.length >= count) return words;
        }
    }
    fail(`heldout has only ${seen} tokens, need ${start + count}`);
}

interface MetricAgg {
    mean: number;
    stddev: number;
}

function round(value: number, digits: number): number {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

function aggregate(values: number[]): MetricAgg {
    const n = values.length;
    if (n === 0) return { mean: 0, stddev: 0 };
    const mean = values.reduce((sum, v) => sum + v, 0) / n;
    const variance = n > 1 ? values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n - 1) : 0;
    return { mean: round(mean, 4), stddev: round(Math.sqrt(variance), 4) };
}

type MetricKey = Exclude<keyof RunResult, "strategy" | "seed" | "per_word_actions">;

const AGGREGATED_KEYS: MetricKey[] = [
    "success",
    "words_completed",
    "actions_total",
    "letters_typed",
    "spaces_typed",
    "backspaces",
    "chip_taps",
    "next_word_taps",
    "prefix_taps",
    "correction_taps",
    "words_typed_fully",
    "words_by_next_word",
    "words_by_prefix",
    "words_by_correction",
    "next_word_boundaries",
    "next_word_top1_hits",
    "next_word_top3_hits",
    "next_word_top1_rate",
    "next_word_top3_rate",
    "word_chip_match_words",
    "word_chip_top1_hits",
    "word_chip_top1_rate",
    "errors_injected",
    "errors_fixed_backspace",
    "errors_fixed_correction",
];

function aggregateRuns(runs: RunResult[]): Record<string, MetricAgg> {
    const out: Record<string, MetricAgg> = {};
    for (const key of AGGREGATED_KEYS) {
        const values = runs.map((run) => Number(run[key]));
        out[key] = aggregate(values);
    }
    return out;
}

function pct(value: number): string {
    return `${(value * 100).toFixed(2)}%`;
}

function fmt(agg: MetricAgg | undefined): string {
    if (!agg) return "-";
    return `${agg.mean.toFixed(2)} ± ${agg.stddev.toFixed(2)}`;
}

// --- Self-test ----------------------------------------------------------------------

function levenshtein(a: string, b: string): number {
    const ac = Array.from(a);
    const bc = Array.from(b);
    const prev = Array.from({ length: bc.length + 1 }, (_, i) => i);
    for (let i = 1; i <= ac.length; i++) {
        let diag = prev[0]!;
        prev[0] = i;
        for (let j = 1; j <= bc.length; j++) {
            const temp = prev[j]!;
            const cost = ac[i - 1] === bc[j - 1] ? 0 : 1;
            prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + cost);
            diag = temp;
        }
    }
    return prev[bc.length]!;
}

function stubEngine(lexicon: string[], nextMap: Record<string, string[]>): EngineAdapter {
    return {
        nextWords(_prev, current) {
            const next = nextMap[current] ?? [];
            return next.map((text) => ({ text, origin: "pack" as const }));
        },
        suggestExCtx(word, _prev1, _prev2, maxEdits, wantCorrections) {
            const corrections: SuggestItem[] = [];
            if (wantCorrections) {
                for (const candidate of lexicon) {
                    if (candidate === word) continue;
                    if (candidate.startsWith(word)) continue;
                    if (levenshtein(word, candidate) <= maxEdits) {
                        corrections.push({ kind: "C", text: candidate, score: 9, auto: false, origin: "pack" });
                    }
                    if (corrections.length >= 3) break;
                }
            }
            const prefixes: SuggestItem[] = [];
            for (const candidate of lexicon) {
                if (candidate !== word && candidate.startsWith(word)) {
                    prefixes.push({ kind: "P", text: candidate, score: 8, auto: false, origin: "pack" });
                }
                if (prefixes.length >= 10) break;
            }
            return [...corrections, ...prefixes];
        },
    };
}

function sequenceRng(draws: number[]): () => number {
    let index = 0;
    return () => {
        if (index >= draws.length) fail("self-test rng exhausted");
        return draws[index++]!;
    };
}

// Self-test learning engine: an in-memory mirror of the app's personal layers
// (known pack words, user dictionary, learned n-grams, promotion counts) used to
// exercise the learning calls simulate() emits without the C ABI.
function learningStub(
    packLexicon: readonly string[],
    options?: { wordChars?: Set<string>; nextMap?: Record<string, string[]> },
): {
    adapter: EngineAdapter;
    control: LearningControl;
    learned: Map<string, number>;
    userWords: string[];
    pending: Map<string, number>;
} {
    const wordChars = options?.wordChars ?? new Set(Array.from("abcdefghijklmnopqrstuvwxyzáéíóúüñ"));
    const nextMap = options?.nextMap ?? {};
    const encoder = new TextEncoder();
    const packKnown = new Set(packLexicon.map((word) => word.toLowerCase()));
    const learned = new Map<string, number>();
    const userWords: string[] = [];
    const pending = new Map<string, number>();
    const stats: LearningStats = { learn_calls: 0, user_adds: 0 };
    let recording: LearningOp[] | null = null;
    const isLearnable = (word: string): boolean => {
        if (word.length === 0) return false;
        if (cpCount(word) > MAX_WORD_SCALARS) return false;
        if (encoder.encode(word).length > MAX_WORD_UTF8_BYTES) return false;
        for (const ch of word) {
            if (!wordChars.has(ch.toLowerCase())) return false;
        }
        return true;
    };
    const isKnown = (word: string): boolean => {
        const key = word.toLowerCase();
        if (packKnown.has(key)) return true;
        return userWords.some((stored) => stored.toLowerCase() === key);
    };
    const rowKey = (prev2: string, prev1: string, next: string): string =>
        `${prev2.toLowerCase()}\u0000${prev1.toLowerCase()}\u0000${next.toLowerCase()}`;
    const applyOp = (op: LearningOp): void => {
        if (op.kind === "learn") {
            const key = rowKey(op.prev2, op.prev1, op.next);
            learned.set(key, (learned.get(key) ?? 0) + op.delta * 100);
        } else if (op.kind === "user_add") {
            userWords.push(op.word);
            pending.delete(op.word.toLowerCase());
        } else if (op.count > 0) {
            pending.set(op.word.toLowerCase(), op.count);
        } else {
            pending.delete(op.word.toLowerCase());
        }
    };
    const control: LearningControl = {
        learn(prev2, prev1, next, delta) {
            if (delta < 1) fail("learning stub delta must be >= 1");
            if (!isLearnable(prev1) || !isLearnable(next)) fail("learning stub invalid learn token");
            if (prev2.length > 0 && !isLearnable(prev2)) fail("learning stub invalid learn prev2");
            applyOp({ kind: "learn", prev2, prev1, next, delta });
            stats.learn_calls += 1;
            if (recording) recording.push({ kind: "learn", prev2, prev1, next, delta });
        },
        confirmPromotion(word) {
            if (!isLearnable(word) || cpCount(word) < 2) return;
            const key = word.toLowerCase();
            if (isKnown(word)) return;
            const count = Math.min(PROMOTE_COUNT, (pending.get(key) ?? 0) + 1);
            if (count < PROMOTE_COUNT) {
                pending.set(key, count);
                if (recording) recording.push({ kind: "promote_pending", word, count });
                return;
            }
            userWords.push(word);
            stats.user_adds += 1;
            pending.delete(key);
            if (recording) recording.push({ kind: "user_add", word });
        },
        isLearnableWord: isLearnable,
        stats() {
            return { learn_calls: stats.learn_calls, user_adds: stats.user_adds };
        },
        reset() {
            learned.clear();
            userWords.length = 0;
            pending.clear();
            stats.learn_calls = 0;
            stats.user_adds = 0;
        },
        setPersonalization(_enabled) {},
        beginRecording() {
            recording = [];
        },
        endRecording() {
            const ops = recording ?? [];
            recording = null;
            return ops;
        },
        replay(ops) {
            for (const op of ops) {
                applyOp(op);
                if (op.kind === "learn") stats.learn_calls += 1;
                else if (op.kind === "user_add") stats.user_adds += 1;
            }
        },
    };
    const lexicon = (): string[] => {
        const all = [...packLexicon];
        for (const stored of userWords) {
            if (!all.some((word) => word.toLowerCase() === stored.toLowerCase())) all.push(stored);
        }
        return all;
    };
    const adapter: EngineAdapter = {
        nextWords(prev, current) {
            const prevKey = prev.toLowerCase();
            const curKey = current.toLowerCase();
            const weights = new Map<string, { text: string; weight: number }>();
            for (const [key, weight] of learned) {
                const parts = key.split("\u0000");
                const p2 = parts[0]!;
                const p1 = parts[1]!;
                const next = parts[2]!;
                if (p1 !== curKey) continue;
                if (p2 !== "" && p2 !== prevKey) continue;
                const entry = weights.get(next);
                if (entry) entry.weight += weight;
                else weights.set(next, { text: next, weight });
            }
            const ordered = [...weights.values()].sort(
                (a, b) => b.weight - a.weight || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0),
            );
            const out: NextWordItem[] = ordered.slice(0, 10).map((entry) => ({
                text: entry.text,
                origin: "learned" as const,
            }));
            for (const text of nextMap[current] ?? []) {
                if (out.length >= 10) break;
                if (!out.some((item) => item.text === text)) out.push({ text, origin: "pack" as const });
            }
            return out;
        },
        suggestExCtx(word, prev1, prev2, maxEdits, wantCorrections) {
            return stubEngine(lexicon(), {}).suggestExCtx(word, prev1, prev2, maxEdits, wantCorrections);
        },
    };
    return { adapter, control, learned, userWords, pending };
}

function selfTest(): void {
    let checks = 0;
    const check = (condition: boolean, message: string): void => {
        checks += 1;
        if (!condition) fail(`self-test failed: ${message}`);
    };

    // 1) PRNG determinism.
    const r1 = mulberry32(123);
    const r2 = mulberry32(123);
    for (let i = 0; i < 100; i++) check(r1() === r2(), "mulberry32 deterministic");

    // 2) Neighbor model: every injected key is an adjacent key of the intended
    // one, never the intended key; overall rate matches the configured 5%.
    for (const lang of ["es", "en", "ru"]) {
        const layout = LAYOUTS[lang]!;
        const alphabet = Array.from(new Set(layout.rows.join("")));
        const map = buildNeighborMap(lang, alphabet);
        for (const ch of alphabet) {
            check((map.neighbors[ch] ?? []).length > 0, `${lang} ${ch} has neighbors`);
            check(!(map.neighbors[ch] ?? []).includes(ch), `${lang} ${ch} not its own neighbor`);
        }
        const rng = mulberry32(42);
        let injected = 0;
        const total = 20_000;
        for (let i = 0; i < total; i++) {
            const intended = alphabet[i % alphabet.length]!;
            const typed = typeLetter(intended, rng, map, 0.05);
            if (typed.injected) {
                injected += 1;
                check(map.neighbors[intended]!.includes(typed.char), `${lang} ${typed.char} is neighbor of ${intended}`);
                check(typed.char !== intended, "error differs from intended");
            } else {
                check(typed.char === intended, "no error keeps intended key");
            }
        }
        const rate = injected / total;
        check(rate > 0.035 && rate < 0.065, `${lang} error rate near 0.05 (got ${rate.toFixed(4)})`);
    }
    // Accented ES letters map to their base key neighbors.
    const esAlphabet = Array.from(new Set(LAYOUTS.es!.rows.join("")));
    const esMap = buildNeighborMap("es", ["a", "á", "ñ"]);
    check(JSON.stringify(esMap.neighbors["á"]) === JSON.stringify(esMap.neighbors["a"] ?? []), "accent maps to base key");
    check((buildNeighborMap("es", esAlphabet).neighbors["ñ"] ?? []).includes("l"), "ñ neighbor of l");
    check((buildNeighborMap("en", ["a", "'"]).neighbors["'"] ?? []).some((k) => "qwertyuiopasdfghjkl'zxcvbnm".includes(k)), "apostrophe has layout neighbors");

    // 3) State machine: no-error runs with a stub engine.
    const target = ["hola", "mundo", "hola", "mundo", "hola", "mundo", "hola", "mundo", "hola", "mundo"];
    const lexicon = ["hola", "mundo"];
    const nextMap: Record<string, string[]> = { hola: ["mundo"], mundo: ["hola"] };
    const engine = stubEngine(lexicon, nextMap);
    const mapEs = buildNeighborMap("es", Array.from(new Set(LAYOUTS.es!.rows.join(""))));
    const baseOpts: SimulateOptions = { errorRate: 0, neighborMap: mapEs };

    const typeRun = simulate("type", target, 1, engine, baseOpts);
    check(typeRun.success, "type completes");
    check(typeRun.letters_typed === target.reduce((s, w) => s + cpCount(w), 0), "type counts letters");
    check(typeRun.spaces_typed === target.length - 1, "type counts spaces");
    check(typeRun.chip_taps === 0 && typeRun.backspaces === 0, "type uses no chips/backspaces");
    check(typeRun.words_typed_fully === target.length, "type resolves all words by typing");

    const nextRun = simulate("next_word", target, 1, engine, baseOpts);
    check(nextRun.success, "next_word completes");
    check(nextRun.words_typed_fully === 1, "next_word only types first word");
    check(nextRun.words_by_next_word === target.length - 1, "next_word resolves remaining words");
    check(nextRun.next_word_top1_hits === target.length - 1, "next_word top1 hits");
    check(nextRun.actions_total === 4 + 1 + (target.length - 1), "next_word action count");
    check(nextRun.chip_taps === target.length - 1, "next_word tap count");

    const prefixRun = simulate("prefix", target, 1, engine, baseOpts);
    check(prefixRun.success, "prefix completes");
    check(prefixRun.words_by_prefix === target.length, "prefix chip resolves every word");
    check(prefixRun.letters_typed === target.length, "prefix types one letter per word");
    check(prefixRun.chip_taps === target.length, "prefix taps every word");
    check(prefixRun.spaces_typed === 0, "prefix chips include their trailing space");
    check(prefixRun.actions_total === target.length + target.length, "prefix action count");
    check(prefixRun.word_chip_top1_hits === target.length, "prefix top1 hits");

    const greedyRun = simulate("greedy", target, 1, engine, baseOpts);
    check(greedyRun.success, "greedy completes");
    check(greedyRun.words_by_prefix === 1, "greedy prefix only first word");
    check(greedyRun.words_by_next_word === target.length - 1, "greedy next word rest");
    check(greedyRun.next_word_top1_hits === target.length - 1, "greedy next word top1");
    check(greedyRun.actions_total === 1 + 1 + (target.length - 1), "greedy action count");
    check(greedyRun.spaces_typed === 0, "greedy chip-resolved words need no space action");

    // 4) Error recovery: forced key error, fixed by backspace (type) and by a
    // correction chip (prefix).
    const typeErrOpts: SimulateOptions = {
        errorRate: 0.05,
        neighborMap: mapEs,
        rng: sequenceRng([0.0, 0.0, 0.99, 0.99, 0.99, 0.99]),
    };
    const typeErr = simulate("type", ["hola"], 1, engine, typeErrOpts);
    check(typeErr.success, "type recovers from error");
    check(typeErr.errors_injected === 1 && typeErr.backspaces === 1, "type error repaired by backspace");
    check(typeErr.errors_fixed_backspace === 1 && typeErr.letters_typed === 5, "type retry letters counted");

    const prefixErrOpts: SimulateOptions = {
        errorRate: 0.05,
        neighborMap: mapEs,
        rng: sequenceRng([0.99, 0.99, 0.99, 0.99, 0.0, 0.0]),
    };
    const correctionEngine: EngineAdapter = {
        nextWords() {
            return [];
        },
        suggestExCtx(word, _prev1, _prev2, _maxEdits, wantCorrections) {
            if (wantCorrections && word === "mundi") {
                return [{ kind: "C", text: "mundo", score: 9, auto: false, origin: "pack" }];
            }
            return [];
        },
    };
    const prefixErr = simulate("prefix", ["mundo"], 1, correctionEngine, prefixErrOpts);
    check(prefixErr.success, "prefix recovers from error");
    check(prefixErr.errors_injected === 1 && prefixErr.errors_fixed_correction === 1, "prefix error repaired by correction chip");
    check(prefixErr.correction_taps === 1 && prefixErr.letters_typed === 5, "correction tap counted");

    // 5) Lookahead boundary: changing only words after the fifth does not change
    // the per-word action counts of the shared prefix.
    const shared = ["hola", "mundo", "hola", "mundo", "hola"];
    const futureA = ["alfa", "beta", "gama", "delta", "tarde"];
    const futureB = ["zumo", "rueda", "fuego", "coche", "barco"];
    const lexiconA = [...shared, ...futureA];
    const lexiconB = [...shared, ...futureB];
    for (const strategy of ["type", "prefix", "greedy"] as Strategy[]) {
        const runA = simulate(strategy, [...shared, ...futureA], 7, stubEngine(lexiconA, nextMap), {
            ...baseOpts,
            rng: mulberry32(99),
            collectTrace: true,
        });
        const runB = simulate(strategy, [...shared, ...futureB], 7, stubEngine(lexiconB, nextMap), {
            ...baseOpts,
            rng: mulberry32(99),
            collectTrace: true,
        });
        check(runA.success && runB.success, `${strategy} future-prefix runs succeed`);
        const prefixA = (runA.per_word_actions ?? []).slice(0, shared.length);
        const prefixB = (runB.per_word_actions ?? []).slice(0, shared.length);
        check(JSON.stringify(prefixA) === JSON.stringify(prefixB), `${strategy} shared prefix actions identical`);
    }

    // 6) Determinism: same seed and error rate give identical results.
    const detOpts: SimulateOptions = { errorRate: 0.05, neighborMap: mapEs };
    const detA = simulate("greedy", target, 5, engine, detOpts);
    const detB = simulate("greedy", target, 5, engine, detOpts);
    check(JSON.stringify(detA) === JSON.stringify(detB), "same seed identical run");
    check(detA.success, "seeded greedy run succeeds");

    // 7) Learning mode: boundary commits learn delta 1 (bigram, plus trigram when
    // prev2 is learnable), confirm-promotion runs on boundary commits only, and an
    // unknown word is added to the user dictionary after 3 confirmations. Chip taps
    // learn delta 4 and never promote; the space after a word chip adds no commit
    // update. The first word of a text never learns (empty prev1).
    const learnBase: SimulateOptions = { errorRate: 0, neighborMap: mapEs };
    {
        const rig = learningStub([]);
        const learnTarget = ["tres", "uno", "tres", "dos", "tres", "fin"];
        const run = simulate("type", learnTarget, 1, rig.adapter, { ...learnBase, learning: rig.control });
        check(run.success, "learning type run completes");
        check(run.learn_calls === 7, `learning type learn calls (got ${run.learn_calls})`);
        check(run.user_adds === 1, "learning type promotes after 3 confirmations");
        check(rig.userWords.length === 1 && rig.userWords[0] === "tres", "promotion adds the confirmed word");
        check(rig.pending.get("uno") === 1 && rig.pending.get("dos") === 1, "single confirmations stay pending");
        check(rig.learned.get("tres\u0000dos\u0000tres") === 100, "trigram row weight is commit delta * unit");
        check(rig.learned.get("\u0000uno\u0000tres") === 100, "bigram row weight is commit delta * unit");
        check(rig.learned.get("tres\u0000uno\u0000tres") === 100, "trigram uses prev2 of the boundary context");
        check(
            [...rig.learned.keys()].every((key) => key.split("\u0000")[1] !== ""),
            "first word never learns (empty prev1)",
        );
        check(
            ![...rig.learned.keys()].some((key) => key.split("\u0000")[2] === "fin"),
            "last word has no boundary action",
        );
        check(!rig.pending.has("fin"), "last word is not confirmed");
    }
    {
        const rig = learningStub(["hola", "mundo"]);
        const chipTarget = ["hola", "mundo", "hola", "mundo", "hola", "mundo"];
        const run = simulate("prefix", chipTarget, 1, rig.adapter, { ...learnBase, learning: rig.control });
        check(run.success, "learning prefix run completes");
        check(run.chip_taps === chipTarget.length, "learning prefix taps every word chip");
        check(run.user_adds === 0, "word chips never promote");
        check(rig.pending.size === 0, "word chips never confirm promotion");
        const tapRow = TAP_DELTA * 100;
        check(run.learn_calls === 9, `chip tap learn calls (got ${run.learn_calls})`);
        check(
            [...rig.learned.values()].every((weight) => weight >= tapRow && weight % tapRow === 0),
            "chip taps learn the tap delta only (trailing space committed by the chip)",
        );
        check(rig.learned.get("\u0000hola\u0000mundo") === 3 * tapRow, "repeated bigram taps accumulate");
    }
    {
        const rig = learningStub(["hola", "mundo"], { nextMap: { hola: ["mundo"], mundo: ["hola"] } });
        const nwTarget = ["hola", "mundo", "hola", "mundo", "hola"];
        const run = simulate("next_word", nwTarget, 1, rig.adapter, { ...learnBase, learning: rig.control });
        check(run.success, "learning next_word run completes");
        check(run.words_by_next_word === nwTarget.length - 1, "learning next_word taps the rest");
        check(run.user_adds === 0, "next-word chips never promote");
        check(rig.pending.size === 0, "next-word chips never confirm promotion");
        const tapRow = TAP_DELTA * 100;
        check(run.learn_calls === 7, `next-word tap learn calls (got ${run.learn_calls})`);
        check(
            [...rig.learned.values()].every((weight) => weight >= tapRow && weight % tapRow === 0),
            "next-word taps learn only the tap delta",
        );
        check(rig.learned.get("\u0000hola\u0000mundo") === 2 * tapRow, "next-word bigram tap accumulates");
        check(rig.learned.get("hola\u0000mundo\u0000hola") === 2 * tapRow, "next-word trigram tap accumulates");
    }
    {
        const rig = learningStub(["alfa"]);
        const learnTarget = ["alfa", "beta", "gama", "beta", "gama", "beta"];
        rig.control.beginRecording();
        const pass1 = simulate("greedy", learnTarget, 3, rig.adapter, { ...learnBase, learning: rig.control });
        const ops1 = rig.control.endRecording();
        check(pass1.success, "learning greedy pass1 completes");
        rig.control.reset();
        rig.control.replay(ops1);
        const pass2 = simulate("greedy", learnTarget, 3, rig.adapter, { ...learnBase, learning: rig.control });
        check(pass2.success, "learning greedy pass2 completes");
        check(
            pass2.actions_total < pass1.actions_total,
            `learned state reduces greedy actions (${pass1.actions_total} -> ${pass2.actions_total})`,
        );
        const rig2 = learningStub(["alfa"]);
        rig2.control.reset();
        rig2.control.replay(ops1);
        const pass2b = simulate("greedy", learnTarget, 3, rig2.adapter, { ...learnBase, learning: rig2.control });
        check(JSON.stringify(pass2b) === JSON.stringify(pass2), "learning op replay is deterministic");
    }
    {
        const sharedLearn = ["hola", "mundo", "hola", "mundo", "hola"];
        const futureLearnA = ["alfa", "beta", "gama", "delta", "tarde"];
        const futureLearnB = ["zumo", "rueda", "fuego", "coche", "barco"];
        for (const strategy of ["type", "next_word", "prefix", "greedy"] as Strategy[]) {
            const rigA = learningStub([...sharedLearn, ...futureLearnA], { nextMap });
            const rigB = learningStub([...sharedLearn, ...futureLearnB], { nextMap });
            const runA = simulate(strategy, [...sharedLearn, ...futureLearnA], 7, rigA.adapter, {
                ...learnBase,
                rng: mulberry32(99),
                collectTrace: true,
                learning: rigA.control,
            });
            const runB = simulate(strategy, [...sharedLearn, ...futureLearnB], 7, rigB.adapter, {
                ...learnBase,
                rng: mulberry32(99),
                collectTrace: true,
                learning: rigB.control,
            });
            check(runA.success && runB.success, `${strategy} learning future-prefix runs succeed`);
            const prefixA = (runA.per_word_actions ?? []).slice(0, sharedLearn.length);
            const prefixB = (runB.per_word_actions ?? []).slice(0, sharedLearn.length);
            check(JSON.stringify(prefixA) === JSON.stringify(prefixB), `${strategy} learning shared prefix actions identical`);
        }
    }

    // 8) Heldout token slicing: start skips earlier tokens (text B starts after A).
    {
        const synthetic = "1\t1\tsentencia uno dos tres\n2\t2\tcuatro cinco seis\n";
        const sliceChars = new Set(Array.from("abcdefghijklmnopqrstuvwxyz"));
        check(
            JSON.stringify(loadTargetWords(synthetic, sliceChars, false, 2, 0)) ===
                JSON.stringify(["sentencia", "uno"]),
            "token slice from start 0",
        );
        check(
            JSON.stringify(loadTargetWords(synthetic, sliceChars, false, 2, 5)) ===
                JSON.stringify(["cinco", "seis"]),
            "token slice with start offset",
        );
    }

    console.log(`self-test: PASS (${checks} checks)`);
}

// --- CLI ----------------------------------------------------------------------------

interface BaselineDoc {
    schema_version: number;
    label: string;
    strategy: Strategy;
    language: string;
    config: Record<string, unknown>;
    metrics: Record<string, MetricAgg>;
    success_rate: number;
    runs: RunResult[];
}

interface LearningPairDoc {
    seed: number;
    pass1: RunResult;
    pass2: RunResult;
    text_b_learned: RunResult;
    text_b_clean: RunResult;
}

interface LearningDoc {
    schema_version: number;
    label: string;
    strategy: Strategy;
    language: string;
    config: Record<string, unknown>;
    metrics: {
        pass1: Record<string, MetricAgg>;
        pass2: Record<string, MetricAgg>;
        text_b_learned: Record<string, MetricAgg>;
        text_b_clean: Record<string, MetricAgg>;
    };
    delta_pct: {
        pass2_vs_pass1: Record<string, number | null>;
        text_b_learned_vs_clean: Record<string, number | null>;
    };
    no_regression: {
        tolerance_pct: number;
        metric: "actions_total";
        mean_clean: number;
        mean_learned: number;
        delta_pct: number | null;
        pass: boolean;
    };
    success_rate: Record<"pass1" | "pass2" | "text_b_learned" | "text_b_clean", number>;
    runs: LearningPairDoc[];
}

const DELTA_KEYS: MetricKey[] = [
    "actions_total",
    "letters_typed",
    "spaces_typed",
    "backspaces",
    "chip_taps",
    "next_word_taps",
    "words_typed_fully",
    "words_by_next_word",
    "words_by_prefix",
    "words_by_correction",
    "next_word_top1_rate",
    "next_word_top3_rate",
    "word_chip_top1_rate",
];

function aggregateLearningRuns(runs: RunResult[]): Record<string, MetricAgg> {
    const out = aggregateRuns(runs);
    for (const key of ["learn_calls", "user_adds"] as const) {
        out[key] = aggregate(runs.map((run) => Number(run[key] ?? 0)));
    }
    return out;
}

function deltaPct(a: Record<string, MetricAgg>, b: Record<string, MetricAgg>, key: string): number | null {
    const meanA = a[key]?.mean ?? 0;
    const meanB = b[key]?.mean ?? 0;
    if (meanA === 0) return meanB === 0 ? 0 : null;
    return round(((meanB - meanA) / meanA) * 100, 4);
}

function deltaMap(a: Record<string, MetricAgg>, b: Record<string, MetricAgg>): Record<string, number | null> {
    const out: Record<string, number | null> = {};
    for (const key of DELTA_KEYS) out[key] = deltaPct(a, b, key);
    return out;
}

function fmtDelta(delta: number | null | undefined): string {
    if (delta === null || delta === undefined) return "n/a";
    return `${delta >= 0 ? "+" : ""}${delta.toFixed(2)}%`;
}

function fmtMean(agg: Record<string, MetricAgg>, key: string): string {
    return (agg[key]?.mean ?? 0).toFixed(2);
}

function runLearning(
    opts: Options,
    inp: {
        packAbs: string;
        wordChars: Set<string>;
        normalizeApostrophes: boolean;
        heldoutText: string;
        neighborMap: NeighborMap;
        libSha: string;
        heldoutSha: string;
        lexiconSha: string;
        ngramsSha: string;
        rulesSha: string;
    },
): void {
    const targetA = loadTargetWords(inp.heldoutText, inp.wordChars, inp.normalizeApostrophes, opts.words, 0);
    const targetB = loadTargetWords(
        inp.heldoutText,
        inp.wordChars,
        inp.normalizeApostrophes,
        opts.words,
        opts.heldoutBStart,
    );
    const engine = openEngine(opts.lib, inp.packAbs, inp.wordChars);
    const pairsByStrategy = new Map<Strategy, LearningPairDoc[]>();
    try {
        const learning = engine.learning;
        if (!learning) fail("learning control unavailable");
        learning.setPersonalization(true);
        for (const strategy of opts.strategies) {
            const pairs: LearningPairDoc[] = [];
            for (const seed of opts.seeds) {
                const simOpts: SimulateOptions = {
                    errorRate: opts.errorRate,
                    neighborMap: inp.neighborMap,
                    learning,
                };
                // Pass 1: clean state on text A; the ops it records are the app's
                // persisted learning/promotion rows.
                learning.reset();
                learning.beginRecording();
                const pass1 = simulate(strategy, targetA, seed, engine.adapter, simOpts);
                const ops1 = learning.endRecording();
                if (!pass1.success) fail(`strategy ${strategy} seed ${seed} pass1 did not complete`);
                // Pass 2: same target and seed on the state learned in pass 1.
                learning.reset();
                learning.replay(ops1);
                learning.beginRecording();
                const pass2 = simulate(strategy, targetA, seed, engine.adapter, simOpts);
                const ops2 = learning.endRecording();
                if (!pass2.success) fail(`strategy ${strategy} seed ${seed} pass2 did not complete`);
                // Text B with the state learned from both passes of text A.
                learning.reset();
                learning.replay([...ops1, ...ops2]);
                const bLearned = simulate(strategy, targetB, seed, engine.adapter, simOpts);
                if (!bLearned.success) fail(`strategy ${strategy} seed ${seed} text B learned did not complete`);
                // Text B from a clean state: same conditions, different initial state.
                learning.reset();
                const bClean = simulate(strategy, targetB, seed, engine.adapter, simOpts);
                if (!bClean.success) fail(`strategy ${strategy} seed ${seed} text B clean did not complete`);
                pairs.push({ seed, pass1, pass2, text_b_learned: bLearned, text_b_clean: bClean });
            }
            pairsByStrategy.set(strategy, pairs);
        }
    } finally {
        engine.close();
    }

    const textSelectionA = `tokens 1..${opts.words} of the heldout token stream`;
    const textSelectionB = `tokens ${opts.heldoutBStart + 1}..${opts.heldoutBStart + opts.words} of the heldout token stream`;
    const config: Record<string, unknown> = {
        words_target: opts.words,
        seeds: opts.seeds,
        error_rate: opts.errorRate,
        error_layout: inp.neighborMap.layout,
        adjacency_rule: ADJACENCY_RULE,
        neighbors: inp.neighborMap.neighbors,
        strategies: opts.strategies,
        text_selection_a: textSelectionA,
        text_selection_b: textSelectionB,
        heldout_b_start: opts.heldoutBStart,
        heldout: { file: basename(opts.heldout), sha256: inp.heldoutSha },
        pack: {
            dir: basename(inp.packAbs),
            lexicon_sha256: inp.lexiconSha,
            ngrams_sha256: inp.ngramsSha,
            rules_sha256: inp.rulesSha,
        },
        lib: { file: basename(opts.lib), sha256: inp.libSha },
        visible_chips: `at most ${MAX_SUGGESTIONS}, app buildWordChips/nextWordVisibleChips order (no reordering)`,
        engine_api:
            "teclado_blood_suggest_ex_ctx + teclado_blood_next_words + teclado_blood_learn + teclado_blood_user_add + teclado_blood_is_known + teclado_blood_set_personalization",
        lookahead_boundary: "reads only target[committed] plus target[committed-1], target[committed-2] as context",
        next_word_chip_effect: "commits the word and its trailing boundary without a separate space action",
        word_chip_effect: "replaces/completes the current word and commits its trailing space in the same tap (commitTextForChip); no separate space action",
        learning_model:
            "app LearningPolicy/LearningPromotionStore on an ordinary text field: boundary commits of typed words learn COMMIT_DELTA=1 (bigram, plus trigram when prev2 is learnable) and confirm promotion; chip taps learn TAP_DELTA=4 and never confirm; 3 unknown confirmations call teclado_blood_user_add; learnable token <= 32 scalars and <= 128 UTF-8 bytes of pack word chars",
        phases:
            "pass1 clean; pass2 with learning ops from pass1; text B with learning ops from pass1+pass2; text B clean after reset; personalization enabled in every phase",
        no_regression_tolerance_pct: NO_REGRESSION_TOLERANCE_PCT,
    };

    const docs = new Map<Strategy, LearningDoc>();
    for (const strategy of opts.strategies) {
        const pairs = pairsByStrategy.get(strategy)!;
        const metrics = {
            pass1: aggregateLearningRuns(pairs.map((pair) => pair.pass1)),
            pass2: aggregateLearningRuns(pairs.map((pair) => pair.pass2)),
            text_b_learned: aggregateLearningRuns(pairs.map((pair) => pair.text_b_learned)),
            text_b_clean: aggregateLearningRuns(pairs.map((pair) => pair.text_b_clean)),
        };
        const meanClean = metrics.text_b_clean.actions_total?.mean ?? 0;
        const meanLearned = metrics.text_b_learned.actions_total?.mean ?? 0;
        const bDelta = deltaPct(metrics.text_b_clean, metrics.text_b_learned, "actions_total");
        const bPass = bDelta === null ? meanLearned === 0 : bDelta <= NO_REGRESSION_TOLERANCE_PCT;
        const rate = (key: keyof LearningPairDoc): number =>
            round(pairs.filter((pair) => (pair[key] as RunResult).success).length / pairs.length, 4);
        docs.set(strategy, {
            schema_version: 1,
            label: opts.label,
            strategy,
            language: opts.lang,
            config,
            metrics,
            delta_pct: {
                pass2_vs_pass1: deltaMap(metrics.pass1, metrics.pass2),
                text_b_learned_vs_clean: deltaMap(metrics.text_b_clean, metrics.text_b_learned),
            },
            no_regression: {
                tolerance_pct: NO_REGRESSION_TOLERANCE_PCT,
                metric: "actions_total",
                mean_clean: meanClean,
                mean_learned: meanLearned,
                delta_pct: bDelta,
                pass: bPass,
            },
            success_rate: {
                pass1: rate("pass1"),
                pass2: rate("pass2"),
                text_b_learned: rate("text_b_learned"),
                text_b_clean: rate("text_b_clean"),
            },
            runs: pairs,
        });
    }

    if (opts.outDir) {
        mkdirSync(opts.outDir, { recursive: true });
        for (const [strategy, doc] of docs) {
            writeFileSync(
                join(opts.outDir, `learning-${strategy}.json`),
                JSON.stringify(doc, null, 2) + "\n",
                "utf8",
            );
        }
    }

    const md: string[] = [];
    md.push(`# Typing-goal benchmark (learning): ${opts.label} (${opts.lang})`);
    md.push("");
    md.push(
        `- Target A: ${opts.words} words, ${textSelectionA}: ${basename(opts.heldout)} (sha256 ${inp.heldoutSha})`,
    );
    md.push(`- Target B: ${opts.words} words, ${textSelectionB} (disjoint from A)`);
    md.push(`- Error model: ${opts.errorRate * 100}% adjacent-key substitution on ${inp.neighborMap.layout}; ${ADJACENCY_RULE}`);
    md.push(
        `- Engine: ${config.engine_api}; pack ${basename(inp.packAbs)} (lexicon ${inp.lexiconSha.slice(0, 16)}…, ngrams ${inp.ngramsSha.slice(0, 16)}…, rules ${inp.rulesSha.slice(0, 16)}…); lib ${basename(opts.lib)} (sha256 ${inp.libSha})`,
    );
    md.push(`- Learning model: ${config.learning_model}`);
    md.push(`- Phases: ${config.phases}`);
    md.push(`- Seeds: ${opts.seeds.join(", ")}`);
    md.push("");
    md.push("## Pass 1 (clean) vs pass 2 (learned from pass 1) on text A");
    md.push("");
    md.push(
        "| Strategy | Actions p1 | Actions p2 | Δ actions | Next-word top1 p1 | Next-word top1 p2 | Next-word top3 p1 | Next-word top3 p2 | Word-chip top1 p1 | Word-chip top1 p2 | Learn calls p2 | User adds p2 | Success p1/p2 |",
    );
    md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const [strategy, doc] of docs) {
        const m = doc.metrics;
        md.push(
            `| ${strategy} | ${fmtMean(m.pass1, "actions_total")} | ${fmtMean(m.pass2, "actions_total")} | ${fmtDelta(doc.delta_pct.pass2_vs_pass1.actions_total)} | ${pct(m.pass1.next_word_top1_rate?.mean ?? 0)} | ${pct(m.pass2.next_word_top1_rate?.mean ?? 0)} | ${pct(m.pass1.next_word_top3_rate?.mean ?? 0)} | ${pct(m.pass2.next_word_top3_rate?.mean ?? 0)} | ${pct(m.pass1.word_chip_top1_rate?.mean ?? 0)} | ${pct(m.pass2.word_chip_top1_rate?.mean ?? 0)} | ${fmtMean(m.pass2, "learn_calls")} | ${fmtMean(m.pass2, "user_adds")} | ${pct(doc.success_rate.pass1)}/${pct(doc.success_rate.pass2)} |`,
        );
    }
    md.push("");
    md.push("## Text B: learned-from-A state vs clean state");
    md.push("");
    md.push(
        "| Strategy | Actions clean | Actions learned | Δ actions | Δ letters | Δ taps | Next-word top1 clean | Next-word top1 learned | Word-chip top1 clean | Word-chip top1 learned | Within +0.5% (actions) |",
    );
    md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const [strategy, doc] of docs) {
        const m = doc.metrics;
        const d = doc.delta_pct.text_b_learned_vs_clean;
        md.push(
            `| ${strategy} | ${fmtMean(m.text_b_clean, "actions_total")} | ${fmtMean(m.text_b_learned, "actions_total")} | ${fmtDelta(doc.no_regression.delta_pct)} | ${fmtDelta(d.letters_typed)} | ${fmtDelta(d.chip_taps)} | ${pct(m.text_b_clean.next_word_top1_rate?.mean ?? 0)} | ${pct(m.text_b_learned.next_word_top1_rate?.mean ?? 0)} | ${pct(m.text_b_clean.word_chip_top1_rate?.mean ?? 0)} | ${pct(m.text_b_learned.word_chip_top1_rate?.mean ?? 0)} | ${doc.no_regression.pass ? "PASS" : "FAIL"} |`,
        );
    }
    md.push("");
    md.push("Values are means across seeds; JSON files carry mean ± sample standard deviation and per-seed runs.");
    md.push(
        `No-regression criterion: learned mean actions_total on text B may exceed clean by at most ${NO_REGRESSION_TOLERANCE_PCT}% (higher is worse); deltas are relative percentages of the first (baseline) column.`,
    );
    md.push("Rates: next-word top1/top3 = goal word among the visible next-word chips at queried word boundaries; word-chip top1 = matching goal chip was the first visible word chip.");
    md.push("");
    md.push("## No-regression verdicts");
    md.push("");
    for (const [strategy, doc] of docs) {
        md.push(`- ${strategy}: ${doc.no_regression.pass ? "PASS" : "FAIL"} (actions Δ ${fmtDelta(doc.no_regression.delta_pct)})`);
    }
    md.push("");
    if (opts.outDir) {
        md.push("## Output hashes");
        md.push("");
        for (const strategy of opts.strategies) {
            const file = join(opts.outDir, `learning-${strategy}.json`);
            md.push(`- learning-${strategy}.json sha256 ${sha256Bytes(readFileSync(file))}`);
        }
        md.push("");
        writeFileSync(join(opts.outDir, "resumen.md"), md.join("\n"), "utf8");
    }
    console.log(md.join("\n"));
}

function main(): void {
    const opts = parseArgs();
    if (opts.selfTest) {
        selfTest();
        return;
    }
    if (!opts.lib) fail("missing --lib");
    const packAbs = resolve(opts.pack);
    const rulesPath = join(packAbs, "rules.json");
    const lexiconPath = join(packAbs, "lexicon.txt");
    const ngramsPath = join(packAbs, "ngrams.txt");
    for (const path of [rulesPath, lexiconPath, ngramsPath, opts.heldout, opts.lib]) {
        if (!existsSync(path)) fail(`missing file: ${path}`);
    }
    if (!LAYOUTS[opts.lang]) fail(`no keyboard layout for language: ${opts.lang}`);

    const rulesText = readFileSync(rulesPath, "utf8");
    const rules = JSON.parse(rulesText) as RulesJson;
    const wordChars = new Set(Array.from(rules.word_chars.toLowerCase()));
    const heldoutText = readFileSync(opts.heldout, "utf8");
    const normalizeApostrophes = opts.lang === "en";
    const alphabet = Array.from(wordChars);
    const neighborMap = buildNeighborMap(opts.lang, alphabet);
    const libSha = sha256Bytes(readFileSync(opts.lib));
    const heldoutSha = sha256Text(heldoutText);
    const lexiconSha = sha256Text(readFileSync(lexiconPath, "utf8"));
    const ngramsSha = sha256Text(readFileSync(ngramsPath, "utf8"));
    const rulesSha = sha256Text(rulesText);

    if (opts.learning) {
        runLearning(opts, {
            packAbs,
            wordChars,
            normalizeApostrophes,
            heldoutText,
            neighborMap,
            libSha,
            heldoutSha,
            lexiconSha,
            ngramsSha,
            rulesSha,
        });
        return;
    }

    const target = loadTargetWords(heldoutText, wordChars, normalizeApostrophes, opts.words);

    const engine = openEngine(opts.lib, packAbs);
    const runsByStrategy = new Map<Strategy, RunResult[]>();
    try {
        for (const strategy of opts.strategies) {
            const runs: RunResult[] = [];
            for (const seed of opts.seeds) {
                const run = simulate(strategy, target, seed, engine.adapter, {
                    errorRate: opts.errorRate,
                    neighborMap,
                });
                if (!run.success) fail(`strategy ${strategy} seed ${seed} did not complete the target`);
                runs.push(run);
            }
            runsByStrategy.set(strategy, runs);
        }
    } finally {
        engine.close();
    }

    const textSelection = `first ${opts.words} lowercase tokens of the heldout token stream`;
    const config: Record<string, unknown> = {
        words_target: opts.words,
        seeds: opts.seeds,
        error_rate: opts.errorRate,
        error_layout: neighborMap.layout,
        adjacency_rule: ADJACENCY_RULE,
        neighbors: neighborMap.neighbors,
        strategies: opts.strategies,
        text_selection: textSelection,
        heldout: { file: basename(opts.heldout), sha256: heldoutSha },
        pack: {
            dir: basename(packAbs),
            lexicon_sha256: lexiconSha,
            ngrams_sha256: ngramsSha,
            rules_sha256: rulesSha,
        },
        lib: { file: basename(opts.lib), sha256: libSha },
        visible_chips: `at most ${MAX_SUGGESTIONS}, app buildWordChips/nextWordVisibleChips order (no reordering)`,
        engine_api: "teclado_blood_suggest_ex_ctx + teclado_blood_next_words",
        lookahead_boundary:
            "reads only target[committed] plus target[committed-1], target[committed-2] as context",
        next_word_chip_effect: "commits the word and its trailing boundary without a separate space action",
        word_chip_effect: "replaces/completes the current word and commits its trailing space in the same tap (commitTextForChip); no separate space action",
    };

    const docs = new Map<Strategy, BaselineDoc>();
    for (const strategy of opts.strategies) {
        const runs = runsByStrategy.get(strategy)!;
        const successes = runs.filter((run) => run.success).length;
        docs.set(strategy, {
            schema_version: 1,
            label: opts.label,
            strategy,
            language: opts.lang,
            config,
            metrics: aggregateRuns(runs),
            success_rate: round(successes / runs.length, 4),
            runs,
        });
    }

    if (opts.outDir) {
        mkdirSync(opts.outDir, { recursive: true });
        for (const [strategy, doc] of docs) {
            writeFileSync(join(opts.outDir, `baseline-${strategy}.json`), JSON.stringify(doc, null, 2) + "\n", "utf8");
        }
    }

    // Summary: metrics only, no corpus words.
    const md: string[] = [];
    md.push(`# Typing-goal benchmark: ${opts.label} (${opts.lang})`);
    md.push("");
    md.push(`- Target: ${opts.words} words, ${textSelection}: ${basename(opts.heldout)} (sha256 ${heldoutSha})`);
    md.push(`- Error model: ${opts.errorRate * 100}% adjacent-key substitution on ${neighborMap.layout}; ${ADJACENCY_RULE}`);
    md.push(`- Engine: ${config.engine_api}; pack ${basename(packAbs)} (lexicon ${lexiconSha.slice(0, 16)}…, ngrams ${ngramsSha.slice(0, 16)}…, rules ${rulesSha.slice(0, 16)}…); lib ${basename(opts.lib)} (sha256 ${libSha})`);
    md.push(`- Seeds: ${opts.seeds.join(", ")}`);
    md.push("");
    md.push(
        "| Strategy | Actions | Letters | Spaces | Backspaces | Taps | By next word | By prefix | By correction | Next-word top1 | Next-word top3 | Word-chip top1 | Success |",
    );
    md.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const [strategy, doc] of docs) {
        const m = doc.metrics;
        md.push(
            `| ${strategy} | ${fmt(m.actions_total)} | ${fmt(m.letters_typed)} | ${fmt(m.spaces_typed)} | ${fmt(m.backspaces)} | ${fmt(m.chip_taps)} | ${fmt(m.words_by_next_word)} | ${fmt(m.words_by_prefix)} | ${fmt(m.words_by_correction)} | ${pct(m.next_word_top1_rate?.mean ?? 0)} | ${pct(m.next_word_top3_rate?.mean ?? 0)} | ${pct(m.word_chip_top1_rate?.mean ?? 0)} | ${pct(doc.success_rate)} |`,
        );
    }
    md.push("");
    md.push("Values are mean ± sample standard deviation across seeds; tap counts sum next-word, prefix and correction taps.");
    md.push("Rates: next-word top1/top3 = goal word among the visible next-word chips at queried word boundaries; word-chip top1 = matching goal chip was the first visible word chip.");
    md.push("");
    if (opts.outDir) {
        md.push("## Output hashes");
        md.push("");
        for (const strategy of opts.strategies) {
            const file = join(opts.outDir, `baseline-${strategy}.json`);
            md.push(`- baseline-${strategy}.json sha256 ${sha256Bytes(readFileSync(file))}`);
        }
        md.push("");
        writeFileSync(join(opts.outDir, "resumen.md"), md.join("\n"), "utf8");
    }
    console.log(md.join("\n"));
}

try {
    main();
} catch (error) {
    console.error(`sim_typing_goal: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
