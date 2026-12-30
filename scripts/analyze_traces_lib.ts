// Offline, privacy-safe analyzer for `bloodboard-traces-v1`/`v2` traces.
//
// Reuses the shared parser from replay_traces_lib.ts and produces only counters,
// integer-millisecond percentiles and whitelisted enum values. Raw trace text
// (before/after/word/composition/prev1/prev2/char/label/chips labels) never
// leaves this module; percentile method is nearest-rank over the sorted sample
// (rank = ceil(p/100 * n), 1-based, clamped to [1, n]).

import {
    TRACE_ACTIONS,
    TRACE_CAPS,
    TRACE_CHIP_KINDS,
    TRACE_CHIP_ORIGINS,
    TRACE_DECISIONS,
    TRACE_FORMAT_V1,
    TRACE_FORMAT_V2,
    TRACE_HOST_FAILURES,
    TRACE_HOST_OPS,
    TRACE_OUTCOMES,
    TRACE_STOP_REASONS,
    cpCount,
    parseTrace,
    safeKind,
    safeRequest,
    type ParsedTrace,
    type TraceEvent,
} from "./replay_traces_lib";

export type AnalyzeFormat = "auto" | "v1" | "v2";
export const ANALYZE_FORMATS: readonly AnalyzeFormat[] = ["auto", "v1", "v2"];
export const PERCENTILE_METHOD = "nearest-rank";

const EMPTY_STATS: PercentileStats = { n: 0, p50: null, p90: null, p95: null, max: null };

export class AnalyzeError extends Error {}

export interface PercentileStats {
    n: number;
    p50: number | null;
    p90: number | null;
    p95: number | null;
    max: number | null;
}

export function percentileStats(values: number[]): PercentileStats {
    const sorted = values.slice().sort((a, b) => a - b);
    const n = sorted.length;
    if (n === 0) return { n: 0, p50: null, p90: null, p95: null, max: null };
    const at = (p: number): number => {
        const rank = Math.ceil((p / 100) * n);
        const index = Math.min(n - 1, Math.max(0, rank - 1));
        return sorted[index]!;
    };
    return { n, p50: at(50), p90: at(90), p95: at(95), max: sorted[n - 1]! };
}

// Field segments mirror replay_traces_lib.extractEpisodes: `START` opens a
// field and `STOP` closes it; events outside any explicit START..STOP range
// form an implicit segment. Epochs are split first (see splitEpochs), so the
// `t` decrease cut here is only a defensive safeguard inside one epoch; `t` is
// relative to trace activation and does not restart per field.
function splitSegments(events: TraceEvent[]): { segments: TraceEvent[][]; implicit: number } {
    const segments: TraceEvent[][] = [];
    let current: TraceEvent[] | null = null;
    let lastT: number | null = null;
    const close = (): void => {
        if (current !== null && current.length > 0) segments.push(current);
        current = null;
    };
    for (const event of events) {
        if (current !== null && lastT !== null && event.t < lastT) close();
        if (event.action === "START") {
            close();
            current = [event];
        } else {
            if (current === null) current = [];
            current.push(event);
            if (event.action === "STOP") close();
        }
        lastT = event.t;
    }
    close();
    const implicit = segments.filter((segment) => segment[0]!.action !== "START").length;
    return { segments, implicit };
}

export type EpochRestartCause = "t_decrease" | "request_id_decrease" | "t_and_request_id_decrease";

export interface EpochRestart {
    epoch: number;
    event_index: number;
    event_line: number;
    cause: EpochRestartCause;
}

interface EpochSlice {
    events: TraceEvent[];
    restart: EpochRestart | null;
}

// An epoch is one trace/service activation: `t` is relative to activation and
// `request_id` restarts with it, so a `t` decrease or a `request_id` decrease
// against the current epoch opens a new one (service/trace restart). The first
// RESULT of an epoch that already rotated on `t` normally carries a lower
// request_id than the previous epoch; the per-epoch counter starts fresh so
// that expected decrease never opens a second epoch.
function splitEpochs(events: TraceEvent[]): EpochSlice[] {
    const slices: EpochSlice[] = [];
    if (events.length === 0) return slices;
    let current: TraceEvent[] = [];
    let prevT: number | null = null;
    let lastRequestId: number | null = null;
    const open = (restart: EpochRestart | null): void => {
        current = [];
        slices.push({ events: current, restart });
        lastRequestId = null;
    };
    open(null);
    for (let i = 0; i < events.length; i++) {
        const event = events[i]!;
        if (prevT !== null) {
            const tDecreased = event.t < prevT;
            const requestDecreased =
                event.request_id !== undefined && lastRequestId !== null && event.request_id < lastRequestId;
            if (tDecreased || requestDecreased) {
                const cause: EpochRestartCause = tDecreased
                    ? requestDecreased
                        ? "t_and_request_id_decrease"
                        : "t_decrease"
                    : "request_id_decrease";
                open({ epoch: slices.length, event_index: i, event_line: event.line, cause });
            }
        }
        current.push(event);
        if (event.request_id !== undefined && (lastRequestId === null || event.request_id > lastRequestId)) {
            lastRequestId = event.request_id;
        }
        prevT = event.t;
    }
    return slices;
}

function zeroRecord<K extends string>(keys: readonly K[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const key of keys) out[key] = 0;
    return out;
}

export interface SegmentSummary {
    total: number;
    with_stop: number;
    implicit: number;
    stop_reasons: Record<string, number>;
}

export interface TimingsSummary {
    letter_to_letter: PercentileStats;
    boundary_to_next: PercentileStats;
    selection_to_next: PercentileStats;
    chip_to_commit: PercentileStats;
    chip_to_host: PercentileStats;
    result_latency: PercentileStats;
}

export interface ResultsSummary {
    total: number;
    by_outcome: Record<string, number>;
    by_request: Record<string, number>;
    latency_ms: Record<string, PercentileStats>;
    request_id_gaps: number;
}

export interface ResultChipsSummary {
    total: number;
    results_with_chips: number;
    by_origin: Record<string, number>;
    by_kind: Record<string, number>;
}

export interface ChipsSummary {
    events: number;
    decisions: Record<string, number>;
    without_host: number;
    without_commit: number;
    commit_without_chip: number;
}

export interface AddWordSummary {
    events: number;
    distinct: number;
    later_in_chips: number;
    by_kind: Record<string, number>;
}

export interface HostFailuresSummary {
    total: number;
    by_op: Record<string, number>;
    by_failed: Record<string, number>;
}

export interface HostSummary {
    events: number;
    by_op: Record<string, number>;
    failures: HostFailuresSummary;
}

export interface CapsHitSummary {
    before_256: number;
    after_64: number;
    word_64: number;
    composition_64: number;
    chips_8: number;
}

export interface AnomaliesSummary {
    selection_collapse_with_composition: number;
    composition_cleared_after_selection_collapse: number;
    chip_without_host: number;
    host_failures: number;
    request_id_gaps: number;
    stop_missing: number;
    caps_hit: CapsHitSummary;
}

export interface MetricsSummary {
    segments: SegmentSummary;
    timings_ms: TimingsSummary;
    results: ResultsSummary;
    result_chips: ResultChipsSummary;
    chips: ChipsSummary;
    add_word: AddWordSummary;
    host: HostSummary;
    anomalies: AnomaliesSummary;
}

export interface EpochSummary extends MetricsSummary {
    index: number;
    events: number;
    duration_ms: number;
    starts: number;
    stops: number;
    orphan_starts: number;
    orphan_stops: number;
}

export interface EpochsSummary {
    total: number;
    restarts: EpochRestart[];
    items: EpochSummary[];
}

export interface TraceSummary extends MetricsSummary {
    schema_version: 1;
    percentile_method: string;
    trace: {
        format: string;
        app: string;
        app_code: number;
        android_api: number;
        abi: string;
        lines: number;
        events: number;
        corrupt_lines: number;
        invalid_events: number;
        skipped_unknown_actions: number;
        action_counts: Record<string, number>;
    };
    epochs: EpochsSummary;
}

function expectedFormat(requested: AnalyzeFormat): string | null {
    if (requested === "v1") return TRACE_FORMAT_V1;
    if (requested === "v2") return TRACE_FORMAT_V2;
    return null;
}

interface EpochAccumulator {
    events: number;
    durationMs: number;
    starts: number;
    stops: number;
    segmentsTotal: number;
    segmentsWithStop: number;
    implicitSegments: number;
    orphanStarts: number;
    orphanStops: number;
    stopReasons: Record<string, number>;
    resultsTotal: number;
    resultsByOutcome: Record<string, number>;
    resultsByRequest: Record<string, number>;
    latencyByOutcome: Record<string, number[]>;
    resultLatencies: number[];
    requestIdGaps: number;
    resultChipsTotal: number;
    resultsWithChips: number;
    resultChipsByOrigin: Record<string, number>;
    resultChipsByKind: Record<string, number>;
    chipsEvents: number;
    chipsDecisions: Record<string, number>;
    chipsWithoutHost: number;
    chipsWithoutCommit: number;
    commitWithoutChip: number;
    addWordEvents: number;
    // Folded ADD_WORD words -> kinds of chips seen after the add within the
    // epoch. Words stay in memory for the run and are never rendered.
    addWordKinds: Map<string, Set<string>>;
    hostEvents: number;
    hostByOp: Record<string, number>;
    hostFailures: number;
    hostFailuresByOp: Record<string, number>;
    hostFailuresByFailed: Record<string, number>;
    letterToLetter: number[];
    boundaryToNext: number[];
    selectionToNext: number[];
    chipToCommit: number[];
    chipToHost: number[];
    selectionCollapseWithComposition: number;
    compositionClearedAfterCollapse: number;
    caps: CapsHitSummary;
}

function emptyAccumulator(): EpochAccumulator {
    const latencyByOutcome: Record<string, number[]> = {};
    for (const outcome of TRACE_OUTCOMES) latencyByOutcome[outcome] = [];
    return {
        events: 0,
        durationMs: 0,
        starts: 0,
        stops: 0,
        segmentsTotal: 0,
        segmentsWithStop: 0,
        implicitSegments: 0,
        orphanStarts: 0,
        orphanStops: 0,
        stopReasons: zeroRecord([...TRACE_STOP_REASONS, "unspecified"]),
        resultsTotal: 0,
        resultsByOutcome: zeroRecord(TRACE_OUTCOMES),
        resultsByRequest: zeroRecord(["ForWord", "ForNextWord", "Other"]),
        latencyByOutcome,
        resultLatencies: [],
        requestIdGaps: 0,
        resultChipsTotal: 0,
        resultsWithChips: 0,
        resultChipsByOrigin: zeroRecord([...TRACE_CHIP_ORIGINS, "unknown"]),
        resultChipsByKind: zeroRecord(TRACE_CHIP_KINDS),
        chipsEvents: 0,
        chipsDecisions: zeroRecord([...TRACE_DECISIONS, "other"]),
        chipsWithoutHost: 0,
        chipsWithoutCommit: 0,
        commitWithoutChip: 0,
        addWordEvents: 0,
        addWordKinds: new Map(),
        hostEvents: 0,
        hostByOp: zeroRecord(TRACE_HOST_OPS),
        hostFailures: 0,
        hostFailuresByOp: zeroRecord(TRACE_HOST_OPS),
        hostFailuresByFailed: zeroRecord([...TRACE_HOST_FAILURES, "other"]),
        letterToLetter: [],
        boundaryToNext: [],
        selectionToNext: [],
        chipToCommit: [],
        chipToHost: [],
        selectionCollapseWithComposition: 0,
        compositionClearedAfterCollapse: 0,
        caps: { before_256: 0, after_64: 0, word_64: 0, composition_64: 0, chips_8: 0 },
    };
}

function collectEpoch(events: TraceEvent[], isV2: boolean): EpochAccumulator {
    const acc = emptyAccumulator();
    acc.events = events.length;
    let hasDuration = false;
    let prevRequestId: number | null = null;
    // ADD_WORD words and chip labels are folded and matched in memory only to
    // count whether an added word reappears later as a chip; they never leave
    // this function. v2 chip sources are RESULT events with outcome "ok"; v1
    // has no RESULT and records chips on LETTER/CHIP events.
    const addWords: { index: number; word: string }[] = [];
    const chipsByLabel = new Map<string, { index: number; kind: string }[]>();
    const collectChipLabels = (index: number, chips: TraceEvent["chips"]): void => {
        for (const chip of chips) {
            const label = chip.label.toLowerCase();
            if (label === "") continue;
            const list = chipsByLabel.get(label);
            const entry = { index, kind: safeKind(chip.kind) };
            if (list === undefined) chipsByLabel.set(label, [entry]);
            else list.push(entry);
        }
    };
    for (let index = 0; index < events.length; index++) {
        const event = events[index]!;
        if (!hasDuration || event.t > acc.durationMs) {
            acc.durationMs = event.t;
            hasDuration = true;
        }
        if (event.action === "START") acc.starts += 1;
        if (event.action === "STOP") acc.stops += 1;
        if (cpCount(event.before) >= TRACE_CAPS.before) acc.caps.before_256 += 1;
        if (cpCount(event.after) >= TRACE_CAPS.after) acc.caps.after_64 += 1;
        if (cpCount(event.word) >= TRACE_CAPS.word) acc.caps.word_64 += 1;
        if (cpCount(event.composition) >= TRACE_CAPS.composition) acc.caps.composition_64 += 1;
        if (event.chips.length >= TRACE_CAPS.chips) acc.caps.chips_8 += 1;

        if (event.action === "ADD_WORD") {
            acc.addWordEvents += 1;
            const source = event.label !== undefined && event.label !== "" ? event.label : event.word;
            const folded = source.toLowerCase();
            if (folded !== "") {
                addWords.push({ index, word: folded });
                if (!acc.addWordKinds.has(folded)) acc.addWordKinds.set(folded, new Set());
            }
        }

        if (event.action === "RESULT") {
            acc.resultsTotal += 1;
            const outcome = event.outcome ?? "other";
            acc.resultsByOutcome[outcome] = (acc.resultsByOutcome[outcome] ?? 0) + 1;
            const request = safeRequest(event.request);
            acc.resultsByRequest[request] = (acc.resultsByRequest[request] ?? 0) + 1;
            if (event.latency_ms !== undefined) {
                acc.resultLatencies.push(event.latency_ms);
                (acc.latencyByOutcome[outcome] ??= []).push(event.latency_ms);
            }
            if (event.request_id !== undefined) {
                if (prevRequestId !== null && event.request_id > prevRequestId + 1) {
                    acc.requestIdGaps += event.request_id - prevRequestId - 1;
                }
                if (prevRequestId === null || event.request_id > prevRequestId) prevRequestId = event.request_id;
            }
            if (event.chips.length > 0) acc.resultsWithChips += 1;
            for (const chip of event.chips) {
                acc.resultChipsTotal += 1;
                const origin = chip.origin ?? "unknown";
                acc.resultChipsByOrigin[origin] = (acc.resultChipsByOrigin[origin] ?? 0) + 1;
                const kind = safeKind(chip.kind);
                acc.resultChipsByKind[kind] = (acc.resultChipsByKind[kind] ?? 0) + 1;
            }
            if (isV2 && event.outcome === "ok") collectChipLabels(index, event.chips);
        } else if (event.action === "HOST") {
            acc.hostEvents += 1;
            const op = event.op ?? "other";
            acc.hostByOp[op] = (acc.hostByOp[op] ?? 0) + 1;
            if (event.host_ok === false) {
                acc.hostFailures += 1;
                acc.hostFailuresByOp[op] = (acc.hostFailuresByOp[op] ?? 0) + 1;
            }
            for (const failed of event.failed ?? []) {
                acc.hostFailuresByFailed[failed] = (acc.hostFailuresByFailed[failed] ?? 0) + 1;
            }
            if (op === "chip_apply" && event.decision !== undefined) {
                acc.chipsDecisions[event.decision] = (acc.chipsDecisions[event.decision] ?? 0) + 1;
            }
        } else if (!isV2 && (event.action === "LETTER" || event.action === "CHIP")) {
            collectChipLabels(index, event.chips);
        }
    }

    for (const add of addWords) {
        const hits = chipsByLabel.get(add.word);
        if (hits === undefined) continue;
        const kinds = acc.addWordKinds.get(add.word)!;
        for (const hit of hits) {
            if (hit.index > add.index) kinds.add(hit.kind);
        }
    }

    const { segments, implicit } = splitSegments(events);
    acc.implicitSegments = implicit;
    acc.segmentsTotal = segments.length;
    for (const segment of segments) {
        const withStop = segment[segment.length - 1]!.action === "STOP";
        const startsWithStart = segment[0]!.action === "START";
        if (withStop) acc.segmentsWithStop += 1;
        // Unpaired START: a field opened but replaced by another START or cut
        // by the epoch end. Unpaired STOP: closed without an open START.
        if (startsWithStart && !withStop) acc.orphanStarts += 1;
        if (!startsWithStart && withStop) acc.orphanStops += 1;
        let lastLetterT: number | null = null;
        let chipSinceCommit = false;
        for (let i = 0; i < segment.length; i++) {
            const event = segment[i]!;
            const next = i + 1 < segment.length ? segment[i + 1]! : null;
            if (event.action === "STOP") {
                const reason = event.reason ?? "unspecified";
                acc.stopReasons[reason] = (acc.stopReasons[reason] ?? 0) + 1;
            }
            if (event.action === "LETTER") {
                if (lastLetterT !== null) acc.letterToLetter.push(event.t - lastLetterT);
                lastLetterT = event.t;
            } else if (event.action === "BOUNDARY" && next !== null) {
                acc.boundaryToNext.push(next.t - event.t);
            } else if (event.action === "SELECTION") {
                if (next !== null) acc.selectionToNext.push(next.t - event.t);
                if (event.kind === "range") {
                    const prev = i > 0 ? segment[i - 1]! : null;
                    if (prev !== null && prev.composition !== "") {
                        acc.selectionCollapseWithComposition += 1;
                        if (next !== null && next.composition === "") acc.compositionClearedAfterCollapse += 1;
                    }
                }
            } else if (event.action === "CHIP") {
                acc.chipsEvents += 1;
                chipSinceCommit = true;
                let sawCommit = false;
                let sawHost = false;
                for (let j = i + 1; j < segment.length; j++) {
                    const later = segment[j]!;
                    if (later.action === "CHIP" || later.action === "STOP") break;
                    if (later.action === "COMMIT" && !sawCommit) {
                        sawCommit = true;
                        acc.chipToCommit.push(later.t - event.t);
                    } else if (later.action === "HOST" && later.op === "chip_apply" && !sawHost) {
                        sawHost = true;
                        acc.chipToHost.push(later.t - event.t);
                    }
                }
                if (!sawCommit) acc.chipsWithoutCommit += 1;
                if (isV2 && !sawHost) acc.chipsWithoutHost += 1;
            } else if (event.action === "COMMIT") {
                if (!chipSinceCommit) acc.commitWithoutChip += 1;
                chipSinceCommit = false;
            } else if (event.action === "START") {
                chipSinceCommit = false;
            }
        }
    }
    return acc;
}

function addRecord(target: Record<string, number>, source: Record<string, number>): void {
    for (const key of Object.keys(source)) target[key] = (target[key] ?? 0) + source[key]!;
}

// Global metrics pool the per-epoch accumulators: counters and sample arrays
// are summed/concatenated, but no delta or pairing is ever computed across an
// epoch boundary, so latencies and request_id gaps from different epochs are
// never mixed.
function mergeAccumulators(parts: EpochAccumulator[]): EpochAccumulator {
    const merged = emptyAccumulator();
    for (const part of parts) {
        merged.events += part.events;
        merged.durationMs = Math.max(merged.durationMs, part.durationMs);
        merged.starts += part.starts;
        merged.stops += part.stops;
        merged.segmentsTotal += part.segmentsTotal;
        merged.segmentsWithStop += part.segmentsWithStop;
        merged.implicitSegments += part.implicitSegments;
        merged.orphanStarts += part.orphanStarts;
        merged.orphanStops += part.orphanStops;
        addRecord(merged.stopReasons, part.stopReasons);
        merged.resultsTotal += part.resultsTotal;
        addRecord(merged.resultsByOutcome, part.resultsByOutcome);
        addRecord(merged.resultsByRequest, part.resultsByRequest);
        for (const outcome of TRACE_OUTCOMES) {
            merged.latencyByOutcome[outcome]!.push(...(part.latencyByOutcome[outcome] ?? []));
        }
        merged.resultLatencies.push(...part.resultLatencies);
        merged.requestIdGaps += part.requestIdGaps;
        merged.resultChipsTotal += part.resultChipsTotal;
        merged.resultsWithChips += part.resultsWithChips;
        addRecord(merged.resultChipsByOrigin, part.resultChipsByOrigin);
        addRecord(merged.resultChipsByKind, part.resultChipsByKind);
        merged.chipsEvents += part.chipsEvents;
        addRecord(merged.chipsDecisions, part.chipsDecisions);
        merged.chipsWithoutHost += part.chipsWithoutHost;
        merged.chipsWithoutCommit += part.chipsWithoutCommit;
        merged.commitWithoutChip += part.commitWithoutChip;
        merged.addWordEvents += part.addWordEvents;
        for (const [word, kinds] of part.addWordKinds) {
            let set = merged.addWordKinds.get(word);
            if (set === undefined) {
                set = new Set();
                merged.addWordKinds.set(word, set);
            }
            for (const kind of kinds) set.add(kind);
        }
        merged.hostEvents += part.hostEvents;
        addRecord(merged.hostByOp, part.hostByOp);
        merged.hostFailures += part.hostFailures;
        addRecord(merged.hostFailuresByOp, part.hostFailuresByOp);
        addRecord(merged.hostFailuresByFailed, part.hostFailuresByFailed);
        merged.letterToLetter.push(...part.letterToLetter);
        merged.boundaryToNext.push(...part.boundaryToNext);
        merged.selectionToNext.push(...part.selectionToNext);
        merged.chipToCommit.push(...part.chipToCommit);
        merged.chipToHost.push(...part.chipToHost);
        merged.selectionCollapseWithComposition += part.selectionCollapseWithComposition;
        merged.compositionClearedAfterCollapse += part.compositionClearedAfterCollapse;
        merged.caps.before_256 += part.caps.before_256;
        merged.caps.after_64 += part.caps.after_64;
        merged.caps.word_64 += part.caps.word_64;
        merged.caps.composition_64 += part.caps.composition_64;
        merged.caps.chips_8 += part.caps.chips_8;
    }
    return merged;
}

function buildMetrics(acc: EpochAccumulator, isV2: boolean): MetricsSummary {
    const latencyStats: Record<string, PercentileStats> = {};
    for (const outcome of TRACE_OUTCOMES) {
        latencyStats[outcome] = percentileStats(acc.latencyByOutcome[outcome] ?? []);
    }
    const segmentsWithoutStop = acc.segmentsTotal - acc.segmentsWithStop;
    const addWordByKind = zeroRecord(TRACE_CHIP_KINDS);
    let addWordLater = 0;
    for (const kinds of acc.addWordKinds.values()) {
        if (kinds.size > 0) addWordLater += 1;
        for (const kind of kinds) addWordByKind[kind] = (addWordByKind[kind] ?? 0) + 1;
    }
    return {
        segments: {
            total: acc.segmentsTotal,
            with_stop: acc.segmentsWithStop,
            implicit: acc.implicitSegments,
            stop_reasons: acc.stopReasons,
        },
        timings_ms: {
            letter_to_letter: percentileStats(acc.letterToLetter),
            boundary_to_next: percentileStats(acc.boundaryToNext),
            selection_to_next: percentileStats(acc.selectionToNext),
            chip_to_commit: percentileStats(acc.chipToCommit),
            chip_to_host: percentileStats(acc.chipToHost),
            result_latency: percentileStats(acc.resultLatencies),
        },
        results: {
            total: acc.resultsTotal,
            by_outcome: acc.resultsByOutcome,
            by_request: acc.resultsByRequest,
            latency_ms: latencyStats,
            request_id_gaps: acc.requestIdGaps,
        },
        result_chips: {
            total: acc.resultChipsTotal,
            results_with_chips: acc.resultsWithChips,
            by_origin: acc.resultChipsByOrigin,
            by_kind: acc.resultChipsByKind,
        },
        chips: {
            events: acc.chipsEvents,
            decisions: acc.chipsDecisions,
            without_host: acc.chipsWithoutHost,
            without_commit: acc.chipsWithoutCommit,
            commit_without_chip: acc.commitWithoutChip,
        },
        add_word: {
            events: acc.addWordEvents,
            distinct: acc.addWordKinds.size,
            later_in_chips: addWordLater,
            by_kind: addWordByKind,
        },
        host: {
            events: acc.hostEvents,
            by_op: acc.hostByOp,
            failures: {
                total: acc.hostFailures,
                by_op: acc.hostFailuresByOp,
                by_failed: acc.hostFailuresByFailed,
            },
        },
        anomalies: {
            selection_collapse_with_composition: acc.selectionCollapseWithComposition,
            composition_cleared_after_selection_collapse: acc.compositionClearedAfterCollapse,
            chip_without_host: acc.chipsWithoutHost,
            host_failures: acc.hostFailures,
            request_id_gaps: acc.requestIdGaps,
            stop_missing: isV2 ? segmentsWithoutStop : 0,
            caps_hit: acc.caps,
        },
    };
}

export function analyzeParsedTrace(parsed: ParsedTrace, requested: AnalyzeFormat = "auto"): TraceSummary {
    const expected = expectedFormat(requested);
    if (expected !== null && parsed.header.format !== expected) {
        // Both values are whitelisted format identifiers, never trace text.
        throw new AnalyzeError(`trace format ${parsed.header.format} does not match --format ${requested} (expected ${expected})`);
    }
    const format = parsed.header.format;
    const isV2 = format === TRACE_FORMAT_V2;

    const actionCounts = zeroRecord(TRACE_ACTIONS);
    for (const event of parsed.events) actionCounts[event.action] = (actionCounts[event.action] ?? 0) + 1;

    const slices = splitEpochs(parsed.events);
    const accumulators = slices.map((slice) => collectEpoch(slice.events, isV2));
    const restarts: EpochRestart[] = [];
    const items: EpochSummary[] = [];
    for (let i = 0; i < slices.length; i++) {
        const slice = slices[i]!;
        const acc = accumulators[i]!;
        if (slice.restart !== null) restarts.push(slice.restart);
        items.push({
            index: i,
            events: acc.events,
            duration_ms: acc.durationMs,
            starts: acc.starts,
            stops: acc.stops,
            orphan_starts: acc.orphanStarts,
            orphan_stops: acc.orphanStops,
            ...buildMetrics(acc, isV2),
        });
    }
    const globalMetrics = buildMetrics(mergeAccumulators(accumulators), isV2);

    return {
        schema_version: 1,
        percentile_method: PERCENTILE_METHOD,
        trace: {
            format,
            app: parsed.header.app,
            app_code: parsed.header.app_code,
            android_api: parsed.header.android_api,
            abi: parsed.header.abi,
            lines: parsed.stats.lines,
            events: parsed.stats.events,
            corrupt_lines: parsed.stats.corrupt_lines,
            invalid_events: parsed.stats.invalid_events,
            skipped_unknown_actions: parsed.stats.unknown_actions,
            action_counts: actionCounts,
        },
        epochs: {
            total: slices.length,
            restarts,
            items,
        },
        ...globalMetrics,
    };
}

export function analyzeTraceText(text: string, requested: AnalyzeFormat = "auto"): TraceSummary {
    return analyzeParsedTrace(parseTrace(text), requested);
}

function pctInline(stats: PercentileStats): string {
    return `n ${stats.n}, p50 ${stats.p50 ?? "n/a"}, p90 ${stats.p90 ?? "n/a"}, p95 ${stats.p95 ?? "n/a"}, max ${stats.max ?? "n/a"}`;
}

function pctLine(label: string, stats: PercentileStats): string {
    return `- ${label}: ${pctInline(stats)} (ms)`;
}

function recordInline(record: Record<string, number>, keys: readonly string[]): string {
    const names = keys.length > 0 ? keys : Object.keys(record);
    return names.map((key) => `${key} ${record[key] ?? 0}`).join(", ");
}

const EPOCH_COLUMNS = [
    "Epoch",
    "Events",
    "Duration max t (ms)",
    "START",
    "STOP",
    "Orphan START",
    "Orphan STOP",
    "Segments",
    "With STOP",
    "Implicit",
    "RESULTS",
    "request_id gaps",
];
const EPOCHS_TABLE_HEADER = `| ${EPOCH_COLUMNS.join(" | ")} |`;
const EPOCHS_TABLE_SEPARATOR = `| ${EPOCH_COLUMNS.map(() => "---:").join(" | ")} |`;

function epochTableRow(e: EpochSummary): string {
    const cells = [
        e.index,
        e.events,
        e.duration_ms,
        e.starts,
        e.stops,
        e.orphan_starts,
        e.orphan_stops,
        e.segments.total,
        e.segments.with_stop,
        e.segments.implicit,
        e.results.total,
        e.results.request_id_gaps,
    ];
    return `| ${cells.join(" | ")} |`;
}

// Epochs overview: restart offsets and a per-epoch counter table.
function renderEpochsSection(ep: EpochsSummary): string[] {
    const md: string[] = [];
    md.push(
        `- Epochs: ${ep.total}, restarts ${ep.restarts.length} (one epoch is one trace/service activation: a t decrease or a request_id decrease against the current epoch opens a new one)`,
    );
    md.push(
        "- Global metrics pool per-epoch samples and counters and never pair events across an epoch boundary; per-epoch metrics follow under Per-epoch metrics",
    );
    if (ep.restarts.length === 0) {
        md.push("- Restarts: none");
    } else {
        md.push("- Restarts (event_index 0-based in parsed events, line 1-based in trace):");
        for (const r of ep.restarts) {
            md.push(`  - epoch ${r.epoch}: event_index ${r.event_index}, line ${r.event_line}, cause ${r.cause}`);
        }
    }
    md.push("");
    md.push(EPOCHS_TABLE_HEADER);
    md.push(EPOCHS_TABLE_SEPARATOR);
    for (const e of ep.items) md.push(epochTableRow(e));
    return md;
}

// Per-epoch detail reuses the global metric names so each epoch is readable
// on its own; the global sections above keep the same layout as single-epoch
// reports.
function renderEpochMetrics(e: EpochSummary): string[] {
    const md: string[] = [];
    md.push(`### Epoch ${e.index}`);
    md.push(
        `- Events: ${e.events}, duration max t ${e.duration_ms} ms; START ${e.starts}, STOP ${e.stops}; orphan START ${e.orphan_starts}, orphan STOP ${e.orphan_stops}`,
    );
    const seg = e.segments;
    md.push(
        `- Segments: total ${seg.total}, with STOP ${seg.with_stop}, implicit ${seg.implicit}; STOP ${recordInline(seg.stop_reasons, [...TRACE_STOP_REASONS, "unspecified"])}`,
    );
    const tm = e.timings_ms;
    md.push(
        `- Timings (ms): LETTER -> LETTER ${pctInline(tm.letter_to_letter)}; BOUNDARY -> next ${pctInline(tm.boundary_to_next)}; SELECTION -> next ${pctInline(tm.selection_to_next)}; CHIP -> COMMIT ${pctInline(tm.chip_to_commit)}; CHIP -> HOST ${pctInline(tm.chip_to_host)}; RESULT latency ${pctInline(tm.result_latency)}`,
    );
    const r = e.results;
    md.push(
        `- Results: total ${r.total}, request_id gaps ${r.request_id_gaps}; by outcome ${recordInline(r.by_outcome, TRACE_OUTCOMES)}; by request ${recordInline(r.by_request, ["ForWord", "ForNextWord", "Other"])}`,
    );
    const lat = TRACE_OUTCOMES.map((outcome) => `latency ${outcome} ${pctInline(r.latency_ms[outcome] ?? EMPTY_STATS)}`).join("; ");
    md.push(`- Result latencies (ms): ${lat}`);
    const c = e.chips;
    md.push(
        `- Chips: events ${c.events}; without HOST ${c.without_host}; without COMMIT ${c.without_commit}; COMMIT without CHIP ${c.commit_without_chip}; decisions ${recordInline(c.decisions, [...TRACE_DECISIONS, "other"])}`,
    );
    const rc = e.result_chips;
    md.push(
        `- RESULT chips: total ${rc.total}; RESULTS with chips ${rc.results_with_chips}; by origin ${recordInline(rc.by_origin, [...TRACE_CHIP_ORIGINS, "unknown"])}; by kind ${recordInline(rc.by_kind, TRACE_CHIP_KINDS)}`,
    );
    const aw = e.add_word;
    md.push(
        `- ADD_WORD: events ${aw.events}; distinct words ${aw.distinct}; seen later as chip ${aw.later_in_chips}; by kind ${recordInline(aw.by_kind, TRACE_CHIP_KINDS)}`,
    );
    const h = e.host;
    md.push(
        `- HOST: events ${h.events}; by op ${recordInline(h.by_op, TRACE_HOST_OPS)}; failures ${h.failures.total}; by failed ${recordInline(h.failures.by_failed, [...TRACE_HOST_FAILURES, "other"])}`,
    );
    const a = e.anomalies;
    md.push(
        `- Anomalies: SELECTION collapse with composition ${a.selection_collapse_with_composition}; composition cleared after collapse ${a.composition_cleared_after_selection_collapse}; CHIP without HOST ${a.chip_without_host}; HOST failures ${a.host_failures}; request_id gaps ${a.request_id_gaps}; stop missing ${a.stop_missing}; caps hit before>=${TRACE_CAPS.before} ${a.caps_hit.before_256}, after>=${TRACE_CAPS.after} ${a.caps_hit.after_64}, word>=${TRACE_CAPS.word} ${a.caps_hit.word_64}, composition>=${TRACE_CAPS.composition} ${a.caps_hit.composition_64}, chips>=${TRACE_CAPS.chips} ${a.caps_hit.chips_8}`,
    );
    return md;
}


export function renderReport(summary: TraceSummary): string {
    const md: string[] = [];
    const t = summary.trace;
    md.push(`# Trace analysis: ${t.format}`);
    md.push("");
    md.push(`- Header: app ${t.app} (${t.app_code}), api ${t.android_api}, abi ${t.abi}`);
    md.push(
        `- Lines: ${t.lines}, events ${t.events}, corrupt ${t.corrupt_lines}, invalid events ${t.invalid_events}, skipped unknown actions ${t.skipped_unknown_actions}`,
    );
    md.push("");
    md.push("## Action counts");
    md.push("");
    md.push("| Action | Count |");
    md.push("| --- | ---: |");
    for (const action of TRACE_ACTIONS) md.push(`| ${action} | ${t.action_counts[action] ?? 0} |`);
    md.push("");
    md.push("## Segments");
    md.push("");
    md.push(
        `- Segments: ${summary.segments.total}, with STOP ${summary.segments.with_stop}, implicit ${summary.segments.implicit}`,
    );
    for (const reason of [...TRACE_STOP_REASONS, "unspecified"]) {
        md.push(`  - STOP ${reason}: ${summary.segments.stop_reasons[reason] ?? 0}`);
    }
    md.push("");
    md.push("## Epochs");
    md.push("");
    md.push(...renderEpochsSection(summary.epochs));
    md.push("");
    md.push(`## Timings (${summary.percentile_method} percentiles)`);
    md.push("");
    md.push(pctLine("LETTER -> LETTER", summary.timings_ms.letter_to_letter));
    md.push(pctLine("BOUNDARY -> next event", summary.timings_ms.boundary_to_next));
    md.push(pctLine("SELECTION -> next event", summary.timings_ms.selection_to_next));
    md.push(pctLine("CHIP -> COMMIT", summary.timings_ms.chip_to_commit));
    md.push(pctLine("CHIP -> HOST chip_apply", summary.timings_ms.chip_to_host));
    md.push(pctLine("RESULT latency", summary.timings_ms.result_latency));
    md.push("");
    md.push("## Engine results (v2)");
    md.push("");
    md.push(`- Results: ${summary.results.total}; request_id gaps ${summary.results.request_id_gaps}`);
    md.push(
        `- By outcome: ${Object.keys(summary.results.by_outcome)
            .map((k) => `${k} ${summary.results.by_outcome[k]}`)
            .join(", ")}`,
    );
    md.push(
        `- By request: ${Object.keys(summary.results.by_request)
            .map((k) => `${k} ${summary.results.by_request[k]}`)
            .join(", ")}`,
    );
    for (const outcome of TRACE_OUTCOMES) {
        md.push(pctLine(`latency ${outcome}`, summary.results.latency_ms[outcome]!));
    }
    md.push("");
    md.push("## Chips and host (v2)");
    md.push("");
    md.push(
        `- CHIP events: ${summary.chips.events}; without HOST ${summary.chips.without_host}; without COMMIT ${summary.chips.without_commit}; COMMIT without CHIP ${summary.chips.commit_without_chip}`,
    );
    md.push(
        `- Chip decisions: ${Object.keys(summary.chips.decisions)
            .map((k) => `${k} ${summary.chips.decisions[k]}`)
            .join(", ")}`,
    );
    md.push(
        `- RESULT chips: total ${summary.result_chips.total}; RESULTS with chips ${summary.result_chips.results_with_chips}; by origin: ${Object.keys(summary.result_chips.by_origin)
            .map((k) => `${k} ${summary.result_chips.by_origin[k]}`)
            .join(", ")}; by kind: ${Object.keys(summary.result_chips.by_kind)
            .map((k) => `${k} ${summary.result_chips.by_kind[k]}`)
            .join(", ")}`,
    );
    md.push(
        `- ADD_WORD: events ${summary.add_word.events}; distinct words ${summary.add_word.distinct}; seen later as chip ${summary.add_word.later_in_chips}; by kind: ${Object.keys(summary.add_word.by_kind)
            .map((k) => `${k} ${summary.add_word.by_kind[k]}`)
            .join(", ")}`,
    );
    md.push(
        `- HOST events: ${summary.host.events}; by op: ${Object.keys(summary.host.by_op)
            .map((k) => `${k} ${summary.host.by_op[k]}`)
            .join(", ")}`,
    );
    md.push(
        `- HOST failures: ${summary.host.failures.total}; by failed: ${Object.keys(summary.host.failures.by_failed)
            .map((k) => `${k} ${summary.host.failures.by_failed[k]}`)
            .join(", ")}`,
    );
    md.push("");
    md.push("## Anomalies");
    md.push("");
    const a = summary.anomalies;
    md.push(`- SELECTION collapse with composition: ${a.selection_collapse_with_composition}`);
    md.push(`- Composition cleared after SELECTION collapse: ${a.composition_cleared_after_selection_collapse}`);
    md.push(`- CHIP without HOST: ${a.chip_without_host}`);
    md.push(`- HOST failures: ${a.host_failures}`);
    md.push(`- request_id gaps: ${a.request_id_gaps}`);
    md.push(`- Stop missing (v2 segments without STOP): ${a.stop_missing}`);
    md.push(
        `- Caps hit: before>=${TRACE_CAPS.before} ${a.caps_hit.before_256}, after>=${TRACE_CAPS.after} ${a.caps_hit.after_64}, word>=${TRACE_CAPS.word} ${a.caps_hit.word_64}, composition>=${TRACE_CAPS.composition} ${a.caps_hit.composition_64}, chips>=${TRACE_CAPS.chips} ${a.caps_hit.chips_8}`,
    );
    md.push("");
    md.push("## Per-epoch metrics");
    md.push("");
    if (summary.epochs.items.length === 0) {
        md.push("- No events: no epochs");
    } else {
        for (const epoch of summary.epochs.items) md.push(...renderEpochMetrics(epoch));
    }
    md.push("");
    md.push(
        "Definitions: a segment is a field delimited by START (open) and STOP (close); events outside an explicit START..STOP range form an implicit segment; t is relative to trace activation and keeps running across fields within an epoch; LETTER->LETTER is the delta between consecutive LETTER events in a segment; BOUNDARY/SELECTION->next is the delta to the immediately following event in the segment; CHIP->COMMIT and CHIP->HOST consider the first COMMIT / HOST chip_apply after the CHIP before the next CHIP or STOP in the segment; latencies are integer ms; percentiles are nearest-rank (ceil(p/100*n), 1-based); selection collapse counts a SELECTION with kind range whose previous event in the segment had non-empty composition, and cleared-after-collapse counts those whose next event has empty composition; an epoch is one trace/service activation: a t decrease or a request_id decrease against the current epoch opens a new epoch (restart with event_index 0-based and line 1-based), an epoch rotated by t starts its request_id count fresh, and epoch duration is the max t of the epoch; orphan START counts segments opened by START without a trailing STOP and orphan STOP counts segments closed by STOP without an opening START; the global metric sections pool per-epoch samples and counters and never pair events across an epoch boundary, so global request_id gaps are the sum of per-epoch gaps; stop_missing counts v2 segments without a trailing STOP; result_chips counts every chip carried by RESULT events (any outcome) with kind normalized to the chip kind enum and origin taken from the optional field, where missing or unrecognized values count as unknown; add_word counts ADD_WORD events and their distinct words folded with toLowerCase() (kept in memory only, never written), later_in_chips counts how many of those folded words reappear later in the same epoch as a chip label in chip-source events (v2: RESULT events with outcome ok; v1: LETTER and CHIP events), and by_kind counts distinct added words per chip kind so one word can count under several kinds; the global add_word block unions folded words across epochs without matching chips across an epoch boundary. Only counters, percentiles and whitelisted enums are reported; raw trace text is never written.",
    );
    md.push("");
    return md.join("\n");
}
