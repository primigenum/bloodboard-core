// Offline evaluation helpers for `bloodboard-traces-v1`/`v2` typing traces.
//
// Parses exported traces the way the app's TraceRecorder.load does (one
// `format` header line; corrupt, wrong-typed or unknown-action lines are
// skipped and counted) and reconstructs word episodes from the recorded states
// and actions. The replay request construction mirrors the app
// (EditorSession/SuggestionPolicy/BloodEngine): `ForWord` states call
// `suggest_ex_ctx(word, prev1, prev2, max_edits, want_corrections)` with
// `max_edits = 2` for words of 7+ scalars and `want_corrections` from 2 scalars,
// `ForNextWord` states call `next_words(prev=prev2, current=prev1)`, and the
// visible chips are rebuilt with `placeInSlots` rules (centre = first chip).
//
// Privacy: every exported aggregate contains only counters, ratios and
// whitelisted enum/metadata strings. Raw words, chip labels, characters and
// before/after text from the trace never leave this module.

export const TRACE_FORMAT_V1 = "bloodboard-traces-v1";
export const TRACE_FORMAT_V2 = "bloodboard-traces-v2";
// Legacy export kept for the replay CLI report; the parser accepts both formats.
export const TRACE_FORMAT = TRACE_FORMAT_V1;
export const TRACE_FORMATS = [TRACE_FORMAT_V1, TRACE_FORMAT_V2] as const;
export type TraceFormat = (typeof TRACE_FORMATS)[number];
export const TRACE_ACTIONS = [
    "START",
    "LETTER",
    "BOUNDARY",
    "BACKSPACE",
    "CHIP",
    "ADD_WORD",
    "COMMIT",
    "SELECTION",
    "STOP",
    "RESULT",
    "HOST",
] as const;
export type TraceActionName = (typeof TRACE_ACTIONS)[number];
export const TRACE_OUTCOMES = ["ok", "stale", "error", "cancelled"] as const;
export type TraceOutcome = (typeof TRACE_OUTCOMES)[number];
export const TRACE_HOST_OPS = ["chip_apply", "sync_composition", "reset_composition"] as const;
export type TraceHostOp = (typeof TRACE_HOST_OPS)[number];
export const TRACE_HOST_FAILURES = [
    "finish_composing",
    "delete_surrounding",
    "commit_text",
    "set_composing",
    "set_composing_region",
] as const;
export const TRACE_DECISIONS = ["Replace", "Insert", "Ignore"] as const;
export const TRACE_STOP_REASONS = ["field_end", "disabled", "destroy"] as const;

export const MAX_BEFORE_SCALARS = 256;
export const MAX_AFTER_SCALARS = 64;
export const MAX_FIELD_SCALARS = 64;
export const MAX_WORD_CHARS = 32;
export const MIN_CORRECTION_SCALARS = 2;
export const MIN_AUTOCORRECT_LENGTH = 4;
export const WORD_LONG_MIN_LETTERS = 7;
export const WORD_MAX_EDITS_SHORT = 1;
export const WORD_MAX_EDITS_LONG = 2;
export const MAX_SUGGESTIONS = 3;
// App recorder caps (TypingTrace.kt): used to count saturated snapshots.
export const TRACE_CAPS = {
    before: MAX_BEFORE_SCALARS,
    after: MAX_AFTER_SCALARS,
    word: MAX_FIELD_SCALARS,
    composition: MAX_FIELD_SCALARS,
    chips: 8,
} as const;

export const TRACE_CHIP_KINDS = ["CORRECTION", "SPLIT", "PREFIX", "NEXT_WORD", "ADD_WORD", "OTHER"] as const;
export const TRACE_CHIP_ORIGINS = ["pack", "user", "learned"] as const;
export type TraceChipOrigin = (typeof TRACE_CHIP_ORIGINS)[number] | "unknown";
const KNOWN_KINDS = new Set(["CORRECTION", "SPLIT", "PREFIX", "NEXT_WORD", "ADD_WORD"]);
const KNOWN_REQUESTS = new Set(["ForWord", "ForNextWord", "None"]);
const KNOWN_ENGINES = new Set(["READY", "IDLE", "UNAVAILABLE"]);
const PACK_RE = /^[a-z]{2,3} [0-9]+\.[0-9]+\.[0-9]+$/;
const META_RE = /^[0-9A-Za-z._+-]{1,32}$/;

export class TraceError extends Error {}

function fail(message: string): never {
    throw new TraceError(message);
}

export interface TraceHeader {
    format: string;
    app: string;
    app_code: number;
    android_api: number;
    abi: string;
}

export interface TraceChip {
    kind: string;
    slot: number;
    label: string;
    // Optional provenance (pack/user/learned) of the candidate behind the chip.
    // Older traces have no field and unrecognized values normalize to "unknown"
    // so the raw string never leaks into outputs.
    origin?: TraceChipOrigin;
}

export interface TraceEvent {
    line: number;
    t: number;
    action: TraceActionName;
    char?: string;
    kind?: string;
    slot?: number;
    label?: string;
    before: string;
    after: string;
    word: string;
    composition: string;
    prev1: string;
    prev2: string;
    request: string;
    pack: string;
    engine: string;
    autocorrect: boolean;
    suggestions: boolean;
    chips: TraceChip[];
    // v2 optional fields (absent on v1 traces).
    request_id?: number;
    latency_ms?: number;
    outcome?: string;
    op?: string;
    host_ok?: boolean;
    failed?: string[];
    decision?: string;
    delete_count?: number;
    reason?: string;
}

export interface ParseStats {
    lines: number;
    blank_lines: number;
    corrupt_lines: number;
    invalid_events: number;
    unknown_actions: number;
    events: number;
    ignored_lines: number;
}

export interface ParsedTrace {
    header: TraceHeader;
    events: TraceEvent[];
    stats: ParseStats;
}

export function cpCount(text: string): number {
    return Array.from(text).length;
}

export function cmpText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

export function safeKind(kind: string): string {
    return KNOWN_KINDS.has(kind) ? kind : "OTHER";
}

export function safeRequest(request: string): string {
    return KNOWN_REQUESTS.has(request) ? request : "Other";
}

export function safeEngine(engine: string): string {
    return KNOWN_ENGINES.has(engine) ? engine : "OTHER";
}

export function safePack(pack: string): string {
    return PACK_RE.test(pack) ? pack : "other";
}

function safeMeta(value: string): string {
    return META_RE.test(value) ? value : "other";
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
    return typeof value === "number" && Number.isSafeInteger(value);
}

export function parseTrace(text: string): ParsedTrace {
    const rawLines = text.split("\n");
    const stats: ParseStats = {
        lines: rawLines.length,
        blank_lines: 0,
        corrupt_lines: 0,
        invalid_events: 0,
        unknown_actions: 0,
        events: 0,
        ignored_lines: 0,
    };
    let header: TraceHeader | null = null;
    const events: TraceEvent[] = [];
    for (let index = 0; index < rawLines.length; index++) {
        const raw = rawLines[index]!;
        const line = raw.replace(/\r$/, "").trim();
        if (line.length === 0) {
            stats.blank_lines += 1;
            continue;
        }
        let parsed: unknown;
        try {
            parsed = JSON.parse(line);
        } catch {
            stats.corrupt_lines += 1;
            continue;
        }
        if (!isRecord(parsed)) {
            stats.corrupt_lines += 1;
            continue;
        }
        if (Object.prototype.hasOwnProperty.call(parsed, "format")) {
            if (header !== null) {
                stats.ignored_lines += 1;
                continue;
            }
            if (typeof parsed.format !== "string" || !(TRACE_FORMATS as readonly string[]).includes(parsed.format)) {
                // Never echo the raw value: a malformed header could carry user text.
                fail(`unsupported trace format (expected ${TRACE_FORMAT_V1} or ${TRACE_FORMAT_V2})`);
            }
            if (
                typeof parsed.app !== "string" ||
                !isInt(parsed.app_code) ||
                !isInt(parsed.android_api) ||
                typeof parsed.abi !== "string"
            ) {
                fail(`malformed ${parsed.format} header`);
            }
            header = {
                format: parsed.format,
                app: safeMeta(parsed.app),
                app_code: parsed.app_code,
                android_api: parsed.android_api,
                abi: safeMeta(parsed.abi),
            };
            continue;
        }
        if (header === null) {
            fail(`missing trace header line (${TRACE_FORMAT_V1} or ${TRACE_FORMAT_V2}) before event at line ${index + 1}`);
        }
        const event = parseEvent(parsed, index + 1, stats);
        if (event !== null) {
            events.push(event);
            stats.events += 1;
        }
    }
    if (header === null) fail(`missing trace header line (${TRACE_FORMAT_V1} or ${TRACE_FORMAT_V2})`);
    return { header, events, stats };
}

function parseEvent(obj: Record<string, unknown>, line: number, stats: ParseStats): TraceEvent | null {
    if (!isInt(obj.t) || typeof obj.action !== "string") {
        stats.invalid_events += 1;
        return null;
    }
    if (!(TRACE_ACTIONS as readonly string[]).includes(obj.action)) {
        stats.unknown_actions += 1;
        return null;
    }
    // TraceRecorder.load (TypingTrace.kt) treats JSON null like an absent key:
    // optional strings/ints are dropped, chips becomes {}, state strings default
    // to "", booleans to false. Only wrong non-null types are invalid events.
    const optionalString = (key: string): string | undefined | null => {
        const value = obj[key];
        if (value === undefined || value === null) return undefined;
        return typeof value === "string" ? value : null;
    };
    const stateString = (key: string): string | null => {
        const value = obj[key];
        if (value === undefined || value === null) return "";
        return typeof value === "string" ? value : null;
    };
    const stateBool = (key: string): boolean | null => {
        const value = obj[key];
        if (value === undefined || value === null) return false;
        return typeof value === "boolean" ? value : null;
    };
    const char = optionalString("char");
    const kind = optionalString("kind");
    const label = optionalString("label");
    if (char === null || kind === null || label === null) {
        stats.invalid_events += 1;
        return null;
    }
    let slot: number | undefined;
    if (obj.slot !== undefined && obj.slot !== null) {
        if (!isInt(obj.slot)) {
            stats.invalid_events += 1;
            return null;
        }
        slot = obj.slot;
    }
    let chips: TraceChip[] = [];
    if (obj.chips !== undefined && obj.chips !== null) {
        if (!Array.isArray(obj.chips)) {
            stats.invalid_events += 1;
            return null;
        }
        const list: TraceChip[] = [];
        for (const item of obj.chips) {
            if (!isRecord(item) || typeof item.kind !== "string" || !isInt(item.slot) || typeof item.label !== "string") {
                stats.invalid_events += 1;
                return null;
            }
            let origin: TraceChipOrigin | undefined;
            if (item.origin !== undefined && item.origin !== null) {
                if (typeof item.origin !== "string") {
                    stats.invalid_events += 1;
                    return null;
                }
                origin = (TRACE_CHIP_ORIGINS as readonly string[]).includes(item.origin)
                    ? (item.origin as TraceChipOrigin)
                    : "unknown";
            }
            list.push(
                origin === undefined
                    ? { kind: item.kind, slot: item.slot, label: item.label }
                    : { kind: item.kind, slot: item.slot, label: item.label, origin },
            );
        }
        chips = list;
    }
    const before = stateString("before");
    const after = stateString("after");
    const word = stateString("word");
    const composition = stateString("composition");
    const prev1 = stateString("prev1");
    const prev2 = stateString("prev2");
    const request = stateString("request");
    const pack = stateString("pack");
    const engine = stateString("engine");
    const autocorrect = stateBool("autocorrect");
    const suggestions = stateBool("suggestions");
    if (
        before === null ||
        after === null ||
        word === null ||
        composition === null ||
        prev1 === null ||
        prev2 === null ||
        request === null ||
        pack === null ||
        engine === null ||
        autocorrect === null ||
        suggestions === null
    ) {
        stats.invalid_events += 1;
        return null;
    }
    const action = obj.action as TraceActionName;
    let requestId: number | undefined;
    let latencyMs: number | undefined;
    let outcome: string | undefined;
    let op: string | undefined;
    let hostOk: boolean | undefined;
    let failed: string[] | undefined;
    let decision: string | undefined;
    let deleteCount: number | undefined;
    let reason: string | undefined;
    if (action === "RESULT") {
        if (
            !isInt(obj.request_id) ||
            !isInt(obj.latency_ms) ||
            obj.latency_ms < 0 ||
            typeof obj.outcome !== "string" ||
            !(TRACE_OUTCOMES as readonly string[]).includes(obj.outcome)
        ) {
            stats.invalid_events += 1;
            return null;
        }
        requestId = obj.request_id;
        latencyMs = obj.latency_ms;
        outcome = obj.outcome;
    } else if (action === "HOST") {
        if (
            typeof obj.op !== "string" ||
            !(TRACE_HOST_OPS as readonly string[]).includes(obj.op) ||
            typeof obj.ok !== "boolean"
        ) {
            stats.invalid_events += 1;
            return null;
        }
        const failedList: string[] = [];
        if (obj.failed !== undefined && obj.failed !== null) {
            if (!Array.isArray(obj.failed)) {
                stats.invalid_events += 1;
                return null;
            }
            for (const entry of obj.failed) {
                if (typeof entry !== "string") {
                    stats.invalid_events += 1;
                    return null;
                }
                failedList.push((TRACE_HOST_FAILURES as readonly string[]).includes(entry) ? entry : "other");
            }
        }
        if (obj.decision !== undefined && obj.decision !== null && typeof obj.decision !== "string") {
            stats.invalid_events += 1;
            return null;
        }
        if (obj.delete_count !== undefined && obj.delete_count !== null) {
            if (!isInt(obj.delete_count) || obj.delete_count < 0) {
                stats.invalid_events += 1;
                return null;
            }
            deleteCount = obj.delete_count;
        }
        op = obj.op;
        hostOk = obj.ok;
        failed = failedList;
        if (typeof obj.decision === "string") {
            decision = (TRACE_DECISIONS as readonly string[]).includes(obj.decision) ? obj.decision : "other";
        }
    } else if (action === "STOP") {
        reason = "unspecified";
        if (obj.reason !== undefined && obj.reason !== null) {
            if (typeof obj.reason !== "string") {
                stats.invalid_events += 1;
                return null;
            }
            reason = (TRACE_STOP_REASONS as readonly string[]).includes(obj.reason) ? obj.reason : "unspecified";
        }
    }
    return {
        line,
        t: obj.t,
        action,
        char,
        kind,
        slot,
        label,
        before,
        after,
        word,
        composition,
        prev1,
        prev2,
        request,
        pack,
        engine,
        autocorrect,
        suggestions,
        chips,
        request_id: requestId,
        latency_ms: latencyMs,
        outcome,
        op,
        host_ok: hostOk,
        failed,
        decision,
        delete_count: deleteCount,
        reason,
    };
}

// --- App word-character predicate (PackRules.kt) --------------------------------

export function isWordChar(ch: string, wordChars: string): boolean {
    if (ch.length === 0) return false;
    if (wordChars.includes(ch)) return true;
    if (ch === "\u2019" && wordChars.includes("'")) return true;
    const lower = ch.toLowerCase();
    if (lower.length === 1 && wordChars.includes(lower)) return true;
    const upper = ch.toUpperCase();
    if (upper.length === 1 && wordChars.includes(upper)) return true;
    return false;
}

// Mirrors TextContextParser.extractLastWords (UTF-16 scanning, 32-unit cap).
export function extractLastWords(text: string, limit: number, wordChars: string): string[] {
    const result: string[] = [];
    let i = text.length;
    while (i > 0 && result.length < limit) {
        while (i > 0 && !isWordChar(text[i - 1]!, wordChars)) i--;
        if (i === 0) break;
        const end = i;
        while (i > 0 && isWordChar(text[i - 1]!, wordChars)) i--;
        let word = text.slice(i, end);
        if (word.length > MAX_WORD_CHARS) word = word.slice(-MAX_WORD_CHARS);
        result.push(word);
    }
    return result;
}

// --- Episodes --------------------------------------------------------------------

export interface Unit {
    source: string;
    letters: number;
    prefix: string;
    request: string;
    prev1: string;
    prev2: string;
    autocorrect: boolean;
    suggestions: boolean;
    pack: string;
    engine: string;
    chips: TraceChip[];
}

export interface ChipTap {
    kind: string;
    slot: number | null;
    label: string;
    letters: number;
    request: string;
    accepted: boolean;
}

export interface WordEpisode {
    field: number;
    index: number;
    completed: boolean;
    final: string;
    typed: string;
    letter_events: number;
    backspaces: number;
    units: Unit[];
    chip_taps: ChipTap[];
    add_word_taps: number;
    autocorrect: boolean;
    suggestions: boolean;
    pack: string;
    engine: string;
    inactive: boolean;
    truncated_word: boolean;
    accepted_chip_kind: string | null;
    zero_letter: boolean;
    primary_request: string;
    altered_by_boundary: boolean;
}

export interface ExtractionResult {
    episodes: WordEpisode[];
    chip_taps: ChipTap[];
    add_word_taps: number;
    backspaces_total: number;
    backspaces_outside: number;
    boundary_orphans: number;
    harness_commits: number;
    direct_commits: number;
    segments: number;
    segments_with_stop: number;
    implicit_segments: number;
    events_by_action: Record<string, number>;
    events_by_request: Record<string, number>;
    packs_seen: string[];
    engines_seen: string[];
}

interface NextContext {
    request: string;
    prev1: string;
    prev2: string;
    chips: TraceChip[];
    autocorrect: boolean;
    suggestions: boolean;
    pack: string;
    engine: string;
}

interface OpenEpisode {
    field: number;
    letter_events: number;
    backspaces: number;
    units: Unit[];
    chip_taps: ChipTap[];
    add_word_taps: number;
    typed: string;
    lastFlags: {
        autocorrect: boolean;
        suggestions: boolean;
        pack: string;
        engine: string;
        request: string;
    };
    initialContext: NextContext | null;
    lastAcceptedChipKind: string | null;
}

// A chip can only be visible/accepted on the 3-slot strip; an absent slot is
// tolerated (unknown), any other value is malformed and counts as ignored.
function isValidSlot(slot: number | null): boolean {
    return slot === null || (slot >= 0 && slot <= MAX_SUGGESTIONS - 1);
}

function prefixOf(e: TraceEvent): string {
    return e.composition !== "" ? e.composition : e.word;
}

function boundaryWord(e: TraceEvent, wordChars: string): string {
    // Full word before the boundary char, without the app's 32-scalar context
    // cap: the trace keeps up to 256 scalars of `before`, so a longer word can
    // still be measured as committed. `word` in the event is capped by the app.
    let text = e.before;
    if (e.char !== undefined && e.char.length > 0 && text.endsWith(e.char)) {
        text = text.slice(0, text.length - e.char.length);
    }
    let start = text.length;
    while (start > 0 && isWordChar(text[start - 1]!, wordChars)) start--;
    if (start < text.length) return text.slice(start);
    const words = extractLastWords(text, 1, wordChars);
    if (words.length > 0) return words[0]!;
    if (e.request === "ForNextWord" || e.request === "ForWord") return e.prev1;
    return "";
}

function contextFromBoundary(e: TraceEvent, wordChars: string, includeEventChips: boolean): NextContext {
    let prev1 = e.prev1;
    let prev2 = e.prev2;
    if (e.request !== "ForNextWord") {
        let text = e.before;
        if (e.char !== undefined && e.char.length > 0 && text.endsWith(e.char)) {
            text = text.slice(0, text.length - e.char.length);
        }
        const words = extractLastWords(text, 2, wordChars);
        prev1 = e.prev1 !== "" ? e.prev1 : (words[0] ?? "");
        prev2 = e.prev2 !== "" ? e.prev2 : (words[1] ?? "");
    }
    return {
        request: e.request,
        prev1,
        prev2,
        // v2 keeps the visible strip only on RESULT events; the state snapshots
        // of BOUNDARY/CHIP events must not feed recorded candidates.
        chips: includeEventChips ? e.chips : [],
        autocorrect: e.autocorrect,
        suggestions: e.suggestions,
        pack: e.pack,
        engine: e.engine,
    };
}

function contextFromEvent(e: TraceEvent, includeEventChips: boolean): NextContext {
    return {
        request: e.request,
        prev1: e.prev1,
        prev2: e.prev2,
        chips: includeEventChips ? e.chips : [],
        autocorrect: e.autocorrect,
        suggestions: e.suggestions,
        pack: e.pack,
        engine: e.engine,
    };
}

function makeUnit(e: TraceEvent, source: string, prefix: string, chips: TraceChip[]): Unit {
    return {
        source,
        letters: cpCount(prefix),
        prefix,
        request: e.request,
        prev1: e.prev1,
        prev2: e.prev2,
        autocorrect: e.autocorrect,
        suggestions: e.suggestions,
        pack: e.pack,
        engine: e.engine,
        chips,
    };
}

export function extractEpisodes(trace: ParsedTrace, wordChars: string): ExtractionResult {
    const episodes: WordEpisode[] = [];
    const chipTapsAll: ChipTap[] = [];
    const eventsByAction: Record<string, number> = {};
    const eventsByRequest: Record<string, number> = {};
    const packsSeen = new Set<string>();
    const enginesSeen = new Set<string>();
    let addWordTaps = 0;
    let backspacesTotal = 0;
    let backspacesOutside = 0;
    let boundaryOrphans = 0;
    let harnessCommits = 0;
    let directCommits = 0;
    let segments = 0;
    let segmentsWithStop = 0;
    let implicitSegments = 0;

    // Segments: START opens a new field and STOP closes it; events outside an
    // explicit START..STOP range form an implicit segment so nothing is
    // silently dropped.
    const groups: TraceEvent[][] = [];
    let current: TraceEvent[] | null = null;
    for (const e of trace.events) {
        eventsByAction[e.action] = (eventsByAction[e.action] ?? 0) + 1;
        if (e.action === "START") {
            if (current !== null) {
                groups.push(current);
                current = null;
            }
            current = [e];
            continue;
        }
        if (current === null) current = [];
        current.push(e);
        if (e.action === "STOP") {
            groups.push(current);
            current = null;
        }
    }
    if (current !== null) groups.push(current);

    // v2 records the visible chip strip on RESULT events (only when outcome is
    // "ok"); the state snapshots on LETTER/CHIP/ADD_WORD events are not the
    // prediction source. v1 has no RESULT and keeps its chips on LETTER events.
    const isV2 = trace.header.format === TRACE_FORMAT_V2;

    let fieldIndex = 0;
    for (const group of groups) {
        segments += 1;
        fieldIndex += 1;
        const first = group[0]!;
        const sawStart = first.action === "START";
        const sawStop = group[group.length - 1]!.action === "STOP";
        if (sawStop) segmentsWithStop += 1;
        if (!sawStart) implicitSegments += 1;

        let open: OpenEpisode | null = null;
        let pendingChip: { tap: ChipTap; event: TraceEvent } | null = null;
        let lastNextCtx: NextContext | null = null;
        // Units created in this field (open or already closed) in order, and
        // the subset that already received a RESULT, so a late RESULT attaches
        // to the most recent unit with matching request/prefix.
        const groupUnits: Unit[] = [];
        const attachedUnits = new Set<Unit>();
        const trackUnit = (unit: Unit): Unit => {
            groupUnits.push(unit);
            return unit;
        };
        const unitChips = (e: TraceEvent): TraceChip[] => (isV2 ? [] : e.chips);

        const pushEpisode = (episode: WordEpisode): void => {
            episode.index = episodes.length;
            episodes.push(episode);
        };

        const closeOpen = (
            ep: OpenEpisode,
            completed: boolean,
            finalWord: string,
            boundaryEvent: TraceEvent | null,
        ): void => {
            const units = ep.units.slice();
            // A word typed after a ForNextWord state gets a 0-letter unit using
            // that state's recorded chips (in v2 the chips attached to the
            // context by the ForNextWord RESULT with outcome ok).
            if (completed && ep.initialContext !== null && ep.initialContext.request === "ForNextWord") {
                const hasZero = units.some((u) => u.letters === 0 && u.request === "ForNextWord");
                if (!hasZero) {
                    const ctx = ep.initialContext;
                    units.unshift(
                        trackUnit({
                            source: "next_word_context",
                            letters: 0,
                            prefix: "",
                            request: ctx.request,
                            prev1: ctx.prev1,
                            prev2: ctx.prev2,
                            autocorrect: ctx.autocorrect,
                            suggestions: ctx.suggestions,
                            pack: ctx.pack,
                            engine: ctx.engine,
                            chips: ctx.chips,
                        }),
                    );
                }
            }
            const flags = boundaryEvent !== null
                ? {
                    autocorrect: boundaryEvent.autocorrect,
                    suggestions: boundaryEvent.suggestions,
                    pack: boundaryEvent.pack,
                    engine: boundaryEvent.engine,
                }
                : {
                    autocorrect: ep.lastFlags.autocorrect,
                    suggestions: ep.lastFlags.suggestions,
                    pack: ep.lastFlags.pack,
                    engine: ep.lastFlags.engine,
                };
            const acceptedChipKind = ep.chip_taps.some((t) => t.accepted) ? ep.lastAcceptedChipKind : null;
            const typed = ep.typed;
            const zeroLetter = typed === "" && completed && ep.letter_events === 0;
            const inactive = units.some((u) => u.engine !== "READY" || u.pack === "");
            const truncatedWord = ep.units.some((u) => cpCount(u.prefix) >= MAX_FIELD_SCALARS);
            let primaryRequest = "None";
            for (let i = units.length - 1; i >= 0; i--) {
                const u = units[i]!;
                if (u.request !== "None") {
                    primaryRequest = u.request;
                    break;
                }
            }
            if (zeroLetter && primaryRequest === "ForNextWord") primaryRequest = "ForNextWord";
            const alteredByBoundary =
                completed &&
                acceptedChipKind === null &&
                typed !== "" &&
                finalWord !== typed;
            pushEpisode({
                field: fieldIndex,
                index: episodes.length,
                completed,
                final: completed ? finalWord : "",
                typed,
                letter_events: ep.letter_events,
                backspaces: ep.backspaces,
                units,
                chip_taps: ep.chip_taps.slice(),
                add_word_taps: ep.add_word_taps,
                autocorrect: flags.autocorrect,
                suggestions: flags.suggestions,
                pack: flags.pack,
                engine: flags.engine,
                inactive,
                truncated_word: truncatedWord,
                accepted_chip_kind: acceptedChipKind,
                zero_letter: zeroLetter,
                primary_request: primaryRequest,
                altered_by_boundary: alteredByBoundary,
            });
        };

        const newOpen = (e: TraceEvent): OpenEpisode => ({
            field: fieldIndex,
            letter_events: 0,
            backspaces: 0,
            units: [],
            chip_taps: [],
            add_word_taps: 0,
            typed: "",
            lastFlags: {
                autocorrect: e.autocorrect,
                suggestions: e.suggestions,
                pack: e.pack,
                engine: e.engine,
                request: e.request,
            },
            initialContext: lastNextCtx,
            lastAcceptedChipKind: null,
        });

        for (const e of group) {
            if (e.request !== "") eventsByRequest[safeRequest(e.request)] = (eventsByRequest[safeRequest(e.request)] ?? 0) + 1;
            if (e.pack !== "") packsSeen.add(safePack(e.pack));
            if (e.engine !== "") enginesSeen.add(safeEngine(e.engine));

            // v2 metadata events (RESULT/HOST) interleave engine/host outcomes
            // between CHIP and COMMIT; they must not cancel a pending chip or
            // alter the v1 episode state machine.
            const isV2Metadata = e.action === "RESULT" || e.action === "HOST";
            if (pendingChip !== null && !isV2Metadata) {
                const isCommit =
                    e.action === "COMMIT" &&
                    (e.kind === "replace" || e.kind === "insert") &&
                    e.label === pendingChip.tap.label &&
                    isValidSlot(pendingChip.tap.slot);
                if (!isCommit) {
                    pendingChip.tap.accepted = false;
                    chipTapsAll.push(pendingChip.tap);
                    pendingChip = null;
                }
            }

            switch (e.action) {
                case "START":
                    lastNextCtx = null;
                    break;
                case "STOP":
                    if (open !== null) {
                        closeOpen(open, false, "", null);
                        open = null;
                    }
                    break;
                case "LETTER": {
                    const prefix = prefixOf(e);
                    if (prefix !== "") {
                        if (open === null) open = newOpen(e);
                        open.letter_events += 1;
                        open.typed = prefix;
                        open.units.push(trackUnit(makeUnit(e, "LETTER", prefix, unitChips(e))));
                        open.lastFlags = {
                            autocorrect: e.autocorrect,
                            suggestions: e.suggestions,
                            pack: e.pack,
                            engine: e.engine,
                            request: e.request,
                        };
                    }
                    break;
                }
                case "BACKSPACE": {
                    backspacesTotal += 1;
                    if (open !== null) {
                        open.backspaces += 1;
                        const prefix = prefixOf(e);
                        if (prefix !== "") {
                            open.typed = prefix;
                            open.units.push(trackUnit(makeUnit(e, "BACKSPACE", prefix, unitChips(e))));
                            open.lastFlags = {
                                autocorrect: e.autocorrect,
                                suggestions: e.suggestions,
                                pack: e.pack,
                                engine: e.engine,
                                request: e.request,
                            };
                        } else {
                            closeOpen(open, false, "", null);
                            open = null;
                        }
                    } else {
                        backspacesOutside += 1;
                    }
                    break;
                }
                case "CHIP": {
                    const prefix = prefixOf(e);
                    const tap: ChipTap = {
                        kind: safeKind(e.kind ?? ""),
                        slot: e.slot ?? null,
                        label: e.label ?? "",
                        letters: cpCount(prefix),
                        request: safeRequest(e.request),
                        accepted: false,
                    };
                    if (open !== null) {
                        open.chip_taps.push(tap);
                        open.units.push(trackUnit(makeUnit(e, "CHIP", prefix, unitChips(e))));
                        open.lastFlags = {
                            autocorrect: e.autocorrect,
                            suggestions: e.suggestions,
                            pack: e.pack,
                            engine: e.engine,
                            request: e.request,
                        };
                    }
                    pendingChip = { tap, event: e };
                    break;
                }
                case "ADD_WORD": {
                    addWordTaps += 1;
                    if (open !== null) {
                        open.add_word_taps += 1;
                        const prefix = prefixOf(e);
                        if (prefix !== "") open.units.push(trackUnit(makeUnit(e, "ADD_WORD", prefix, unitChips(e))));
                    }
                    break;
                }
                case "COMMIT": {
                    const kind = e.kind ?? "";
                    if (
                        pendingChip !== null &&
                        (kind === "replace" || kind === "insert") &&
                        e.label === pendingChip.tap.label &&
                        isValidSlot(pendingChip.tap.slot)
                    ) {
                        pendingChip.tap.accepted = true;
                        chipTapsAll.push(pendingChip.tap);
                        const finalLabel = pendingChip.tap.label;
                        if (open !== null) {
                            open.lastAcceptedChipKind = pendingChip.tap.kind;
                            // Chip-closed episodes keep the flags of the CHIP/last
                            // unit, not the COMMIT event's snapshot.
                            closeOpen(open, true, finalLabel, null);
                            open = null;
                        } else {
                            const ce = pendingChip.event;
                            const ep = newOpen(ce);
                            ep.initialContext = contextFromEvent(ce, !isV2);
                            const prefix = prefixOf(ce);
                            if (prefix !== "") ep.typed = prefix;
                            ep.units.push(trackUnit(makeUnit(ce, "CHIP", prefix, unitChips(ce))));
                            ep.chip_taps.push(pendingChip.tap);
                            ep.lastAcceptedChipKind = pendingChip.tap.kind;
                            if (prefix !== "") ep.letter_events = 0;
                            closeOpen(ep, true, finalLabel, null);
                        }
                        pendingChip = null;
                    } else {
                        if (kind === "direct") directCommits += 1;
                        else harnessCommits += 1;
                        if (open !== null) {
                            closeOpen(open, false, "", null);
                            open = null;
                        }
                    }
                    break;
                }
                case "RESULT": {
                    // v2: only RESULT events with outcome "ok" record what the
                    // user actually saw; attach those chips to the matching
                    // unit (or next-word context), never to state snapshots.
                    if (isV2 && e.outcome === "ok") {
                        const prefix = prefixOf(e);
                        let target: Unit | null = null;
                        for (let i = groupUnits.length - 1; i >= 0; i--) {
                            const u = groupUnits[i]!;
                            if (!attachedUnits.has(u) && u.request === e.request && u.prefix === prefix) {
                                target = u;
                                break;
                            }
                        }
                        if (target !== null) {
                            target.chips = e.chips;
                            attachedUnits.add(target);
                        } else if (
                            e.request === "ForNextWord" &&
                            lastNextCtx !== null &&
                            lastNextCtx.request === "ForNextWord"
                        ) {
                            lastNextCtx.chips = e.chips;
                        }
                    }
                    break;
                }
                case "BOUNDARY": {
                    const word = boundaryWord(e, wordChars);
                    if (open !== null) {
                        if (word !== "") closeOpen(open, true, word, e);
                        else closeOpen(open, false, "", null);
                        open = null;
                    } else if (word !== "") {
                        boundaryOrphans += 1;
                    }
                    lastNextCtx = e.request === "ForNextWord" ? contextFromBoundary(e, wordChars, !isV2) : null;
                    break;
                }
                case "SELECTION": {
                    if (open !== null) {
                        const prefix = prefixOf(e);
                        if (e.kind === "range" && prefix === "") {
                            closeOpen(open, false, "", null);
                            open = null;
                        } else if (prefix !== "") {
                            open.units.push(trackUnit(makeUnit(e, "SELECTION", prefix, unitChips(e))));
                            open.lastFlags = {
                                autocorrect: e.autocorrect,
                                suggestions: e.suggestions,
                                pack: e.pack,
                                engine: e.engine,
                                request: e.request,
                            };
                        }
                    }
                    break;
                }
            }

            // Only a committed chip (COMMIT) or SELECTION announcing ForNextWord
            // carries the context for the next word; boundary is handled above and
            // ignored CHIP taps cannot overwrite it (CHIP/ADD_WORD/LETTER/None do not).
            if ((e.action === "COMMIT" || e.action === "SELECTION") && e.request === "ForNextWord") {
                lastNextCtx = contextFromEvent(e, !isV2);
            }
        }
        if (pendingChip !== null) {
            pendingChip.tap.accepted = false;
            chipTapsAll.push(pendingChip.tap);
            pendingChip = null;
        }
        if (open !== null) {
            closeOpen(open, false, "", null);
            open = null;
        }
    }

    return {
        episodes,
        chip_taps: chipTapsAll,
        add_word_taps: addWordTaps,
        backspaces_total: backspacesTotal,
        backspaces_outside: backspacesOutside,
        boundary_orphans: boundaryOrphans,
        harness_commits: harnessCommits,
        direct_commits: directCommits,
        segments,
        segments_with_stop: segmentsWithStop,
        implicit_segments: implicitSegments,
        events_by_action: eventsByAction,
        events_by_request: eventsByRequest,
        packs_seen: Array.from(packsSeen).sort(cmpText),
        engines_seen: Array.from(enginesSeen).sort(cmpText),
    };
}

// --- Chip building (SuggestionPolicy.kt) -------------------------------------------

export interface SuggestItem {
    kind: "C" | "S" | "P";
    text: string;
    score: number;
    auto: boolean;
    origin: TraceChipOrigin;
}

export interface NextWordItem {
    text: string;
    origin: TraceChipOrigin;
}

// Maps the C ABI origin byte (`suggest_ex_ctx`/`next_words` wire) to the trace
// provenance enum so replay chips carry the same values the app records.
export function chipOriginOf(code: "p" | "u" | "l"): TraceChipOrigin {
    if (code === "u") return "user";
    if (code === "l") return "learned";
    return "pack";
}

export function hasValidCompletion(word: string, prefixSuggestions: string[]): boolean {
    return prefixSuggestions.some((p) => p.length > word.length && p.startsWith(word));
}

export function isAllowedCorrection(word: string, item: SuggestItem, prefixes: string[]): boolean {
    if (item.text === "" || item.text === word) return false;
    if (!hasValidCompletion(word, prefixes)) return true;
    return prefixes.includes(item.text);
}

export type ChipKind = "CORRECTION" | "SPLIT" | "PREFIX" | "NEXT_WORD" | "ADD_WORD";

export interface VisibleChip {
    kind: ChipKind;
    text: string;
    origin: TraceChipOrigin;
}

// Mirrors SuggestionPolicy.buildWordChips: priority correction > split > prefix,
// deduplicated by visible text, a visible split keeps a slot (limit - 1
// corrections before it), then remaining corrections/splits/prefixes. Each
// visible chip keeps the origin of the candidate that produced it.
export function buildWordChipsWithKinds(word: string, items: SuggestItem[], wantCorrections: boolean): VisibleChip[] {
    const limit = MAX_SUGGESTIONS;
    const chips: VisibleChip[] = [];
    const seen = new Set<string>();
    const add = (item: SuggestItem, kind: ChipKind): boolean => {
        if (chips.length >= limit) return false;
        if (item.text === "" || seen.has(item.text)) return false;
        seen.add(item.text);
        chips.push({ kind, text: item.text, origin: item.origin });
        return true;
    };
    const prefixes = items.filter((i) => i.kind === "P").map((i) => i.text);
    const corrections = wantCorrections
        ? items.filter((i) => i.kind === "C").filter((i) => isAllowedCorrection(word, i, prefixes))
        : [];
    const splits = items.filter((i) => i.kind === "S");
    const hasSplit = splits.some((i) => i.text !== "");
    const effective = wantCorrections
        ? (() => {
            const top = items.find((i) => i.kind === "C");
            return top !== undefined && isAllowedCorrection(word, top, prefixes) ? top : null;
        })()
        : null;
    const correctionLimit = hasSplit ? limit - 1 : limit;
    let ci = 0;
    while (ci < corrections.length && chips.length < correctionLimit) add(corrections[ci++]!, "CORRECTION");
    let si = 0;
    if (hasSplit) {
        while (si < splits.length) {
            if (add(splits[si++]!, "SPLIT")) break;
        }
    }
    while (ci < corrections.length) add(corrections[ci++]!, "CORRECTION");
    while (si < splits.length) add(splits[si++]!, "SPLIT");
    for (const item of items) {
        if (item.kind !== "P") continue;
        if (effective !== null && (item.text === word || item.text === effective.text)) continue;
        add(item, "PREFIX");
    }
    return chips;
}

export function buildWordChips(word: string, items: SuggestItem[], wantCorrections: boolean): string[] {
    return buildWordChipsWithKinds(word, items, wantCorrections).map((c) => c.text);
}

// Mirrors SuggestionPolicy.placeInSlots: fixed three-slot strip, centre (slot
// 1) is the most likely suggestion (chips[0]); the next chips go right (slot 2)
// for NEXT_WORD/ADD_WORD and left (slot 0) for the rest, falling back to the
// other side; extra chips are ignored and the input is not mutated.
export function placeInSlots(chips: VisibleChip[]): Array<VisibleChip | null> {
    const slots: Array<VisibleChip | null> = [null, null, null];
    slots[1] = chips[0] ?? null;
    const limit = Math.min(chips.length, MAX_SUGGESTIONS);
    for (let index = 1; index < limit; index++) {
        const chip = chips[index]!;
        const prefersRight = chip.kind === "NEXT_WORD" || chip.kind === "ADD_WORD";
        const preferred = prefersRight ? 2 : 0;
        const fallback = 2 - preferred;
        if (slots[preferred] === null) slots[preferred] = chip;
        else if (slots[fallback] === null) slots[fallback] = chip;
    }
    return slots;
}

// Visible strip reading order left-to-right as the evaluation reports it:
// centre first, then left, then right (slot [1, 0, 2]).
function orderedVisibleLabels(chips: VisibleChip[]): string[] {
    const slots = placeInSlots(chips);
    const labels: string[] = [];
    for (const slot of [1, 0, 2]) {
        const chip = slots[slot];
        if (chip !== null && chip !== undefined) labels.push(chip.text);
    }
    return labels;
}

// --- Evaluation ---------------------------------------------------------------------

export interface EngineAdapter {
    suggestExCtx(
        word: string,
        prev1: string,
        prev2: string,
        maxEdits: number,
        wantCorrections: boolean,
    ): SuggestItem[];
    nextWords(prev: string, current: string): NextWordItem[];
}

export interface UnitEvaluation {
    bucket: string;
    request: string;
    letters: number;
    top1: boolean;
    top3: boolean;
    rank: number;
    candidateCount: number;
    recordedCandidates: string[] | null;
    replayCandidates: string[] | null;
    recordedTop3: string[] | null;
    replayTop3: string[] | null;
}

interface UnitCandidates {
    candidates: string[];
    chips: string[];
}

function recordedCandidates(unit: Unit): UnitCandidates {
    const usable = unit.chips.filter((c) => c.label !== "" && c.kind !== "ADD_WORD" && c.slot >= 0 && c.slot <= 2);
    const ordered: TraceChip[] = [];
    for (const slot of [1, 0, 2]) {
        for (const chip of usable) {
            if (chip.slot === slot) ordered.push(chip);
        }
    }
    const labels = ordered.map((c) => c.label);
    return { candidates: labels, chips: labels.slice(0, MAX_SUGGESTIONS) };
}

function replayNextItems(unit: Unit, engine: EngineAdapter): NextWordItem[] | null {
    if (unit.letters !== 0) return null;
    if (unit.request !== "ForNextWord" || unit.suggestions === false) return null;
    if (unit.prev1 === "" && unit.prev2 === "") return null;
    if (unit.engine !== "READY" || unit.pack === "") return null;
    return engine.nextWords(unit.prev2, unit.prev1);
}

function replayWordItems(unit: Unit, engine: EngineAdapter): SuggestItem[] | null {
    if (unit.letters === 0) return null;
    if (unit.request !== "ForWord" || unit.suggestions === false) return null;
    if (unit.engine !== "READY" || unit.pack === "") return null;
    if (unit.prefix === "" || cpCount(unit.prefix) > MAX_WORD_CHARS) return null;
    const scalars = cpCount(unit.prefix);
    const maxEdits = scalars >= WORD_LONG_MIN_LETTERS ? WORD_MAX_EDITS_LONG : WORD_MAX_EDITS_SHORT;
    const wantCorrections = scalars >= MIN_CORRECTION_SCALARS;
    return engine.suggestExCtx(unit.prefix, unit.prev1, unit.prev2, maxEdits, wantCorrections);
}

// Visible NEXT_WORD chips mirror SuggestionPolicy.buildChips: first three
// non-empty candidates, deduplicated by text, each keeping its origin.
export function nextWordVisibleChips(nexts: NextWordItem[]): VisibleChip[] {
    const chips: VisibleChip[] = [];
    const seen = new Set<string>();
    for (const item of nexts) {
        if (item.text === "" || seen.has(item.text)) continue;
        seen.add(item.text);
        chips.push({ kind: "NEXT_WORD", text: item.text, origin: item.origin });
        if (chips.length >= MAX_SUGGESTIONS) break;
    }
    return chips;
}

function replayCandidates(unit: Unit, engine: EngineAdapter): UnitCandidates {
    if (unit.letters === 0) {
        const nexts = replayNextItems(unit, engine);
        if (nexts === null) return { candidates: [], chips: [] };
        return {
            candidates: nexts.map((n) => n.text),
            chips: orderedVisibleLabels(nextWordVisibleChips(nexts)),
        };
    }
    const items = replayWordItems(unit, engine);
    if (items === null) return { candidates: [], chips: [] };
    const wantCorrections = cpCount(unit.prefix) >= MIN_CORRECTION_SCALARS;
    const candidates = items.map((i) => i.text);
    const chips = orderedVisibleLabels(buildWordChipsWithKinds(unit.prefix, items, wantCorrections));
    return { candidates, chips };
}

export interface ProbeCandidate {
    kind: string;
    text: string;
    origin: TraceChipOrigin;
}

export interface ProbeChip {
    slot: number;
    kind: ChipKind;
    text: string;
    origin: TraceChipOrigin;
}

export interface ProbeUnit {
    letters: number;
    request: string;
    prefix: string;
    prev1: string;
    prev2: string;
    candidates: ProbeCandidate[];
    visible_chips: ProbeChip[];
}

export interface ProbeEpisode {
    final: string;
    typed: string;
    pack: string;
    autocorrect: boolean;
    suggestions: boolean;
    units: ProbeUnit[];
}

// Raw-word replay probe for explicit diagnostics (--chips-out): mirrors
// replayCandidates exactly but keeps every candidate and visible chip with its
// origin and strip slot. Never include this in metrics.json or report.md.
export function collectReplayProbe(extraction: ExtractionResult, engine: EngineAdapter): ProbeEpisode[] {
    const out: ProbeEpisode[] = [];
    for (const ep of usableEpisodes(extraction)) {
        const units: ProbeUnit[] = [];
        for (const unit of ep.units) {
            let candidates: ProbeCandidate[] = [];
            let visible: VisibleChip[] = [];
            if (unit.letters === 0) {
                const nexts = replayNextItems(unit, engine);
                if (nexts !== null) {
                    candidates = nexts.map((n) => ({ kind: "NEXT_WORD", text: n.text, origin: n.origin }));
                    visible = nextWordVisibleChips(nexts);
                }
            } else {
                const items = replayWordItems(unit, engine);
                if (items !== null) {
                    const wantCorrections = cpCount(unit.prefix) >= MIN_CORRECTION_SCALARS;
                    candidates = items.map((i) => ({ kind: i.kind, text: i.text, origin: i.origin }));
                    visible = buildWordChipsWithKinds(unit.prefix, items, wantCorrections);
                }
            }
            const slots = placeInSlots(visible);
            const visibleChips: ProbeChip[] = [];
            for (const slot of [1, 0, 2]) {
                const chip = slots[slot];
                if (chip !== null && chip !== undefined) {
                    visibleChips.push({ slot, kind: chip.kind, text: chip.text, origin: chip.origin });
                }
            }
            units.push({
                letters: unit.letters,
                request: safeRequest(unit.request),
                prefix: unit.prefix,
                prev1: unit.prev1,
                prev2: unit.prev2,
                candidates,
                visible_chips: visibleChips,
            });
        }
        out.push({
            final: ep.final,
            typed: ep.typed,
            pack: safePack(ep.pack),
            autocorrect: ep.autocorrect,
            suggestions: ep.suggestions,
            units,
        });
    }
    return out;
}

function bucketOf(letters: number): string {
    if (letters <= 0) return "0";
    if (letters === 1) return "1";
    if (letters === 2) return "2";
    return "3+";
}

function pct(num: number, den: number): number {
    return den === 0 ? 0 : round((num / den) * 100, 2);
}

export function round(value: number, digits: number): number {
    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

interface UnitRecord {
    bucket: string;
    request: string;
    top1: boolean;
    top3: boolean;
    rank: number;
    candidateCount: number;
    recordedCandidates: string[] | null;
    replayCandidates: string[] | null;
    recordedTop3: string[] | null;
    replayTop3: string[] | null;
}

export interface UnitAggregate {
    pairs: number;
    top1_hits: number;
    top1_pct: number;
    top3_hits: number;
    top3_pct: number;
    recall_at_5_pct: number;
    recall_at_10_pct: number;
    mrr: number;
    empty_pairs: number;
    empty_pct: number;
    no_hit_pairs: number;
    avg_candidates: number;
    conditional: {
        pairs: number;
        top1_pct: number;
        top3_pct: number;
        recall_at_5_pct: number;
        recall_at_10_pct: number;
        mrr: number;
    };
}

function aggregateUnits(records: UnitRecord[]): UnitAggregate {
    let top1 = 0;
    let top3 = 0;
    let r5 = 0;
    let r10 = 0;
    let mrr = 0;
    let empty = 0;
    let noHit = 0;
    let candTotal = 0;
    let condPairs = 0;
    let condTop1 = 0;
    let condTop3 = 0;
    let condR5 = 0;
    let condR10 = 0;
    let condMrr = 0;
    for (const r of records) {
        candTotal += r.candidateCount;
        if (r.top1) top1 += 1;
        if (r.top3) top3 += 1;
        if (r.rank > 0) {
            mrr += 1 / r.rank;
            if (r.rank <= 5) r5 += 1;
            if (r.rank <= 10) r10 += 1;
        } else {
            noHit += 1;
        }
        if (r.candidateCount === 0) {
            empty += 1;
            continue;
        }
        condPairs += 1;
        if (r.top1) condTop1 += 1;
        if (r.top3) condTop3 += 1;
        if (r.rank > 0) {
            condMrr += 1 / r.rank;
            if (r.rank <= 5) condR5 += 1;
            if (r.rank <= 10) condR10 += 1;
        }
    }
    const pairs = records.length;
    return {
        pairs,
        top1_hits: top1,
        top1_pct: pct(top1, pairs),
        top3_hits: top3,
        top3_pct: pct(top3, pairs),
        recall_at_5_pct: pct(r5, pairs),
        recall_at_10_pct: pct(r10, pairs),
        mrr: pairs === 0 ? 0 : round(mrr / pairs, 4),
        empty_pairs: empty,
        empty_pct: pct(empty, pairs),
        no_hit_pairs: noHit,
        avg_candidates: pairs === 0 ? 0 : round(candTotal / pairs, 3),
        conditional: {
            pairs: condPairs,
            top1_pct: pct(condTop1, condPairs),
            top3_pct: pct(condTop3, condPairs),
            recall_at_5_pct: pct(condR5, condPairs),
            recall_at_10_pct: pct(condR10, condPairs),
            mrr: condPairs === 0 ? 0 : round(condMrr / condPairs, 4),
        },
    };
}

export interface WordAggregate {
    words: number;
    top1_reached_words: number;
    top1_reached_pct: number;
    top3_reached_words: number;
    top3_reached_pct: number;
    mean_letters_top1_reached: number;
    mean_letters_top3_reached: number;
    mean_letters_top1_all: number;
    mean_letters_top3_all: number;
    saved_top1_total: number;
    saved_top3_total: number;
    mean_saved_top1_reached: number;
    mean_saved_top3_reached: number;
    saved_top1_per_word_all: number;
    saved_top3_per_word_all: number;
    no_hit_words: number;
    empty_candidate_words: number;
}

interface WordRecord {
    finalLen: number;
    top1Letters: number | null;
    top3Letters: number | null;
    savedTop1: number;
    savedTop3: number;
    anyCandidates: boolean;
}

function savedOf(finalLen: number, letters: number | null): number {
    if (letters === null) return 0;
    return Math.max(0, finalLen - letters);
}

function aggregateWords(records: WordRecord[]): WordAggregate {
    let top1Reached = 0;
    let top3Reached = 0;
    let sumL1 = 0;
    let sumL3 = 0;
    let sumL1All = 0;
    let sumL3All = 0;
    let saved1 = 0;
    let saved3 = 0;
    let saved1All = 0;
    let saved3All = 0;
    let noHit = 0;
    let emptyWords = 0;
    for (const r of records) {
        if (r.top1Letters !== null) {
            top1Reached += 1;
            sumL1 += r.top1Letters;
            sumL1All += r.top1Letters;
            saved1 += r.savedTop1;
            saved1All += r.savedTop1;
        } else {
            sumL1All += r.finalLen;
        }
        if (r.top3Letters !== null) {
            top3Reached += 1;
            sumL3 += r.top3Letters;
            sumL3All += r.top3Letters;
            saved3 += r.savedTop3;
            saved3All += r.savedTop3;
        } else {
            sumL3All += r.finalLen;
        }
        if (r.top1Letters === null && r.top3Letters === null) noHit += 1;
        if (!r.anyCandidates) emptyWords += 1;
    }
    const words = records.length;
    return {
        words,
        top1_reached_words: top1Reached,
        top1_reached_pct: pct(top1Reached, words),
        top3_reached_words: top3Reached,
        top3_reached_pct: pct(top3Reached, words),
        mean_letters_top1_reached: top1Reached === 0 ? 0 : round(sumL1 / top1Reached, 3),
        mean_letters_top3_reached: top3Reached === 0 ? 0 : round(sumL3 / top3Reached, 3),
        mean_letters_top1_all: words === 0 ? 0 : round(sumL1All / words, 3),
        mean_letters_top3_all: words === 0 ? 0 : round(sumL3All / words, 3),
        saved_top1_total: saved1,
        saved_top3_total: saved3,
        mean_saved_top1_reached: top1Reached === 0 ? 0 : round(saved1 / top1Reached, 3),
        mean_saved_top3_reached: top3Reached === 0 ? 0 : round(saved3 / top3Reached, 3),
        saved_top1_per_word_all: words === 0 ? 0 : round(saved1All / words, 3),
        saved_top3_per_word_all: words === 0 ? 0 : round(saved3All / words, 3),
        no_hit_words: noHit,
        empty_candidate_words: emptyWords,
    };
}

export interface ModeEvaluation {
    overall: WordAggregate;
    buckets: Record<string, UnitAggregate>;
    by_request: Record<string, UnitAggregate>;
    by_pack: Record<string, WordAggregate>;
    by_settings: Record<string, WordAggregate>;
}

function usableEpisodes(extraction: ExtractionResult): WordEpisode[] {
    return extraction.episodes.filter(
        (ep) => ep.completed && !ep.inactive && !ep.truncated_word && ep.final !== "",
    );
}

export function evaluateMode(extraction: ExtractionResult, mode: "recorded" | "replay", engine: EngineAdapter | null): ModeEvaluation {
    const episodes = usableEpisodes(extraction);
    const wordRecords: WordRecord[] = [];
    const allUnitRecords: UnitRecord[] = [];
    const byPack = new Map<string, WordRecord[]>();
    const bySettings = new Map<string, WordRecord[]>();

    for (const ep of episodes) {
        const candidatesFor = (unit: Unit): UnitCandidates =>
            mode === "recorded" ? recordedCandidates(unit) : replayCandidates(unit, engine!);
        let top1Letters: number | null = null;
        let top3Letters: number | null = null;
        let anyCandidates = false;
        for (const unit of ep.units) {
            const { candidates, chips } = candidatesFor(unit);
            if (candidates.length > 0) anyCandidates = true;
            const idx = candidates.indexOf(ep.final);
            const rank = idx < 0 ? 0 : idx + 1;
            const top1 = chips.length > 0 && chips[0] === ep.final;
            const top3 = chips.slice(0, MAX_SUGGESTIONS).includes(ep.final);
            const rec = mode === "recorded";
            allUnitRecords.push({
                bucket: bucketOf(unit.letters),
                request: safeRequest(unit.request),
                top1,
                top3,
                rank,
                candidateCount: candidates.length,
                recordedCandidates: rec ? candidates : null,
                replayCandidates: rec ? null : candidates,
                recordedTop3: rec ? chips.slice(0, MAX_SUGGESTIONS) : null,
                replayTop3: rec ? null : chips.slice(0, MAX_SUGGESTIONS),
            });
            if (top1 && (top1Letters === null || unit.letters < top1Letters)) top1Letters = unit.letters;
            if (top3 && (top3Letters === null || unit.letters < top3Letters)) top3Letters = unit.letters;
        }
        const finalLen = cpCount(ep.final);
        const wordRecord: WordRecord = {
            finalLen,
            top1Letters,
            top3Letters,
            savedTop1: savedOf(finalLen, top1Letters),
            savedTop3: savedOf(finalLen, top3Letters),
            anyCandidates,
        };
        wordRecords.push(wordRecord);
        const packKey = safePack(ep.pack);
        if (!byPack.has(packKey)) byPack.set(packKey, []);
        byPack.get(packKey)!.push(wordRecord);
        const settingsKey = `suggestions=${ep.suggestions};autocorrect=${ep.autocorrect}`;
        if (!bySettings.has(settingsKey)) bySettings.set(settingsKey, []);
        bySettings.get(settingsKey)!.push(wordRecord);
    }

    const buckets: Record<string, UnitAggregate> = {};
    for (const b of ["0", "1", "2", "3+"]) {
        buckets[b] = aggregateUnits(allUnitRecords.filter((r) => r.bucket === b));
    }
    const byRequest: Record<string, UnitAggregate> = {};
    for (const req of ["ForWord", "ForNextWord", "None", "Other"]) {
        const rows = allUnitRecords.filter((r) => r.request === req);
        if (rows.length > 0) byRequest[req] = aggregateUnits(rows);
    }
    const byPackOut: Record<string, WordAggregate> = {};
    for (const key of Array.from(byPack.keys()).sort(cmpText)) byPackOut[key] = aggregateWords(byPack.get(key)!);
    const bySettingsOut: Record<string, WordAggregate> = {};
    for (const key of Array.from(bySettings.keys()).sort(cmpText)) bySettingsOut[key] = aggregateWords(bySettings.get(key)!);

    return {
        overall: aggregateWords(wordRecords),
        buckets,
        by_request: byRequest,
        by_pack: byPackOut,
        by_settings: bySettingsOut,
    };
}

// --- Comparison, chips, backspaces, alterations, proxies ----------------------------

export interface ComparisonResult {
    words_compared: number;
    top1_both_reached: number;
    top1_agree_letters: number;
    top1_diverge_letters: number;
    top1_replay_only: number;
    top1_recorded_only: number;
    top1_neither: number;
    top3_both_reached: number;
    top3_agree_letters: number;
    top3_diverge_letters: number;
    shared_recorded_snapshots: number;
    snapshot_top1_same: number;
    snapshot_top3_set_same: number;
    snapshot_visible_list_same: number;
}

export function compareModes(extraction: ExtractionResult, engine: EngineAdapter): ComparisonResult {
    const episodes = usableEpisodes(extraction);
    let both = 0;
    let agree = 0;
    let diverge = 0;
    let replayOnly = 0;
    let recordedOnly = 0;
    let neither = 0;
    let t3Both = 0;
    let t3Agree = 0;
    let t3Diverge = 0;
    let shared = 0;
    let sameTop1 = 0;
    let sameTop3 = 0;
    let sameList = 0;
    for (const ep of episodes) {
        let rec1: number | null = null;
        let rep1: number | null = null;
        let rec3: number | null = null;
        let rep3: number | null = null;
        for (const unit of ep.units) {
            const rec = recordedCandidates(unit);
            const rep = replayCandidates(unit, engine);
            if (rec.chips.length > 0) {
                shared += 1;
                // Trace only stores the visible strip (max 3 chips); compare the
                // visible strip of both modes, never recorded chips vs the full
                // engine candidate list.
                const recChips = rec.chips.slice(0, MAX_SUGGESTIONS);
                const repChips = rep.chips.slice(0, MAX_SUGGESTIONS);
                if (recChips[0] === repChips[0]) sameTop1 += 1;
                const recSet = new Set(recChips);
                const repSet = new Set(repChips);
                if (recSet.size === repSet.size && Array.from(recSet).every((v) => repSet.has(v))) sameTop3 += 1;
                if (recChips.length === repChips.length && recChips.every((v, i) => v === repChips[i])) {
                    sameList += 1;
                }
            }
            if (rec.chips.length > 0 && rec.chips[0] === ep.final) {
                if (rec1 === null || unit.letters < rec1) rec1 = unit.letters;
            }
            if (rec.chips.slice(0, MAX_SUGGESTIONS).includes(ep.final)) {
                if (rec3 === null || unit.letters < rec3) rec3 = unit.letters;
            }
            if (rep.chips.length > 0 && rep.chips[0] === ep.final) {
                if (rep1 === null || unit.letters < rep1) rep1 = unit.letters;
            }
            if (rep.chips.slice(0, MAX_SUGGESTIONS).includes(ep.final)) {
                if (rep3 === null || unit.letters < rep3) rep3 = unit.letters;
            }
        }
        const r1 = rec1 as number | null;
        const p1 = rep1 as number | null;
        if (r1 !== null && p1 !== null) {
            both += 1;
            if (r1 === p1) agree += 1;
            else diverge += 1;
        } else if (r1 === null && p1 !== null) replayOnly += 1;
        else if (r1 !== null && p1 === null) recordedOnly += 1;
        else neither += 1;
        const r3 = rec3 as number | null;
        const p3 = rep3 as number | null;
        if (r3 !== null && p3 !== null) {
            t3Both += 1;
            if (r3 === p3) t3Agree += 1;
            else t3Diverge += 1;
        }
    }
    return {
        words_compared: episodes.length,
        top1_both_reached: both,
        top1_agree_letters: agree,
        top1_diverge_letters: diverge,
        top1_replay_only: replayOnly,
        top1_recorded_only: recordedOnly,
        top1_neither: neither,
        top3_both_reached: t3Both,
        top3_agree_letters: t3Agree,
        top3_diverge_letters: t3Diverge,
        shared_recorded_snapshots: shared,
        snapshot_top1_same: sameTop1,
        snapshot_top3_set_same: sameTop3,
        snapshot_visible_list_same: sameList,
    };
}

export interface ChipsStats {
    taps: number;
    accepted: number;
    ignored: number;
    acceptance_pct: number;
    by_kind: Record<string, { taps: number; accepted: number; ignored: number; acceptance_pct: number }>;
    taps_at_0_letters: number;
    add_word_taps: number;
}

export function chipsStats(extraction: ExtractionResult): ChipsStats {
    const byKind = new Map<string, { taps: number; accepted: number; ignored: number }>();
    let accepted = 0;
    let atZero = 0;
    for (const tap of extraction.chip_taps) {
        // Every tap counts with its kind, including invalid slots (ignored);
        // taps = accepted + ignored = sum(by_kind.taps).
        let row = byKind.get(tap.kind);
        if (!row) {
            row = { taps: 0, accepted: 0, ignored: 0 };
            byKind.set(tap.kind, row);
        }
        row.taps += 1;
        if (tap.accepted) {
            row.accepted += 1;
            accepted += 1;
        } else {
            row.ignored += 1;
        }
        if (tap.letters === 0) atZero += 1;
    }
    const out: Record<string, { taps: number; accepted: number; ignored: number; acceptance_pct: number }> = {};
    for (const key of Array.from(byKind.keys()).sort(cmpText)) {
        const row = byKind.get(key)!;
        out[key] = { ...row, acceptance_pct: pct(row.accepted, row.taps) };
    }
    const taps = extraction.chip_taps.length;
    return {
        taps,
        accepted,
        ignored: taps - accepted,
        acceptance_pct: pct(accepted, taps),
        by_kind: out,
        taps_at_0_letters: atZero,
        add_word_taps: extraction.add_word_taps,
    };
}

export interface AlterationStats {
    words_with_typed: number;
    altered_words: number;
    altered_pct: number;
    by_chip_correction: number;
    by_chip_split: number;
    by_chip_prefix: number;
    by_boundary_autocorrect: number;
    unexplained: number;
    next_word_0_letter_accepts: number;
    unchanged_words: number;
}

export function alterationStats(extraction: ExtractionResult): AlterationStats {
    const episodes = usableEpisodes(extraction);
    let typed = 0;
    let altered = 0;
    let corr = 0;
    let split = 0;
    let prefix = 0;
    let auto = 0;
    let unexplained = 0;
    let nextWord = 0;
    let unchanged = 0;
    for (const ep of episodes) {
        if (ep.zero_letter || (ep.typed === "" && ep.accepted_chip_kind === "NEXT_WORD")) {
            nextWord += 1;
            continue;
        }
        if (ep.typed === "") continue;
        typed += 1;
        if (ep.final === ep.typed) {
            unchanged += 1;
            continue;
        }
        altered += 1;
        if (ep.accepted_chip_kind === "CORRECTION") corr += 1;
        else if (ep.accepted_chip_kind === "SPLIT") split += 1;
        else if (ep.accepted_chip_kind === "PREFIX") prefix += 1;
        else if (ep.autocorrect) auto += 1;
        else unexplained += 1;
    }
    return {
        words_with_typed: typed,
        altered_words: altered,
        altered_pct: pct(altered, typed),
        by_chip_correction: corr,
        by_chip_split: split,
        by_chip_prefix: prefix,
        by_boundary_autocorrect: auto,
        unexplained,
        next_word_0_letter_accepts: nextWord,
        unchanged_words: unchanged,
    };
}

export interface FalsePositiveProxy {
    recorded_boundary_autocorrect_words: number;
    recorded_boundary_autocorrect_pct: number;
    replay_checked_unchanged_words: number;
    replay_auto_would_change_words: number;
    replay_auto_would_change_pct: number;
}

export function falsePositiveProxy(
    extraction: ExtractionResult,
    engine: EngineAdapter | null,
): FalsePositiveProxy {
    const episodes = usableEpisodes(extraction);
    let boundaryAuto = 0;
    let checked = 0;
    let wouldChange = 0;
    for (const ep of episodes) {
        if (ep.altered_by_boundary && ep.autocorrect === true) boundaryAuto += 1;
        if (engine === null) continue;
        if (ep.final !== ep.typed || ep.typed === "") continue;
        if (ep.autocorrect !== true || ep.suggestions === false) continue;
        if (cpCount(ep.typed) < MIN_AUTOCORRECT_LENGTH) continue;
        let full: Unit | null = null;
        for (const unit of ep.units) {
            if (unit.letters > 0 && unit.prefix === ep.typed && unit.request === "ForWord") full = unit;
        }
        if (full === null) continue;
        checked += 1;
        const scalars = cpCount(full.prefix);
        const maxEdits = scalars >= WORD_LONG_MIN_LETTERS ? WORD_MAX_EDITS_LONG : WORD_MAX_EDITS_SHORT;
        const items = engine.suggestExCtx(full.prefix, full.prev1, full.prev2, maxEdits, true);
        const prefixes = items.filter((i) => i.kind === "P").map((i) => i.text);
        const top = items.find((i) => i.kind === "C");
        if (top !== undefined && top.auto && isAllowedCorrection(full.prefix, top, prefixes)) {
            wouldChange += 1;
        }
    }
    return {
        recorded_boundary_autocorrect_words: boundaryAuto,
        recorded_boundary_autocorrect_pct: pct(boundaryAuto, episodes.length),
        replay_checked_unchanged_words: checked,
        replay_auto_would_change_words: wouldChange,
        replay_auto_would_change_pct: pct(wouldChange, checked),
    };
}

export interface BackspaceStats {
    backspaces_total: number;
    backspaces_in_completed_words: number;
    backspaces_in_incomplete_words: number;
    backspaces_outside_words: number;
    words_with_backspace: number;
    words_with_backspace_pct: number;
    mean_backspaces_per_word: number;
}

export function backspaceStats(extraction: ExtractionResult): BackspaceStats {
    // Reconcile groups with total: completed + incomplete episodes cover every
    // BACKSPACE inside an episode (inactive/truncated/empty included), outside
    // covers the rest; words_with_backspace and mean stay over usable words.
    let completed = 0;
    let incomplete = 0;
    for (const ep of extraction.episodes) {
        if (ep.completed) completed += ep.backspaces;
        else incomplete += ep.backspaces;
    }
    const episodes = usableEpisodes(extraction);
    let usableBs = 0;
    let withBs = 0;
    for (const ep of episodes) {
        usableBs += ep.backspaces;
        if (ep.backspaces > 0) withBs += 1;
    }
    return {
        backspaces_total: extraction.backspaces_total,
        backspaces_in_completed_words: completed,
        backspaces_in_incomplete_words: incomplete,
        backspaces_outside_words: extraction.backspaces_outside,
        words_with_backspace: withBs,
        words_with_backspace_pct: pct(withBs, episodes.length),
        mean_backspaces_per_word: episodes.length === 0 ? 0 : round(usableBs / episodes.length, 3),
    };
}
