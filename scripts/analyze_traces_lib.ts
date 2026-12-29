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
    TRACE_DECISIONS,
    TRACE_FORMAT_V1,
    TRACE_FORMAT_V2,
    TRACE_HOST_FAILURES,
    TRACE_HOST_OPS,
    TRACE_OUTCOMES,
    TRACE_STOP_REASONS,
    cpCount,
    parseTrace,
    safeRequest,
    type ParsedTrace,
    type TraceEvent,
} from "./replay_traces_lib";

export type AnalyzeFormat = "auto" | "v1" | "v2";
export const ANALYZE_FORMATS: readonly AnalyzeFormat[] = ["auto", "v1", "v2"];
export const PERCENTILE_METHOD = "nearest-rank";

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
// form an implicit segment. `t` is relative to trace activation and does not
// restart per field, so a decrease only flags a trace reactivation and acts as
// an additional safety cut, never as the primary delimiter.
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

function zeroRecord<K extends string>(keys: readonly K[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const key of keys) out[key] = 0;
    return out;
}

export interface TraceSummary {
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
    segments: {
        total: number;
        with_stop: number;
        implicit: number;
        stop_reasons: Record<string, number>;
    };
    timings_ms: {
        letter_to_letter: PercentileStats;
        boundary_to_next: PercentileStats;
        selection_to_next: PercentileStats;
        chip_to_commit: PercentileStats;
        chip_to_host: PercentileStats;
        result_latency: PercentileStats;
    };
    results: {
        total: number;
        by_outcome: Record<string, number>;
        by_request: Record<string, number>;
        latency_ms: Record<string, PercentileStats>;
        request_id_gaps: number;
    };
    chips: {
        events: number;
        decisions: Record<string, number>;
        without_host: number;
        without_commit: number;
        commit_without_chip: number;
    };
    host: {
        events: number;
        by_op: Record<string, number>;
        failures: {
            total: number;
            by_op: Record<string, number>;
            by_failed: Record<string, number>;
        };
    };
    anomalies: {
        selection_collapse_with_composition: number;
        composition_cleared_after_selection_collapse: number;
        chip_without_host: number;
        host_failures: number;
        request_id_gaps: number;
        stop_missing: number;
        caps_hit: {
            before_256: number;
            after_64: number;
            word_64: number;
            composition_64: number;
            chips_8: number;
        };
    };
}

function expectedFormat(requested: AnalyzeFormat): string | null {
    if (requested === "v1") return TRACE_FORMAT_V1;
    if (requested === "v2") return TRACE_FORMAT_V2;
    return null;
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

    const stopReasons = zeroRecord([...TRACE_STOP_REASONS, "unspecified"]);
    const resultsByOutcome = zeroRecord(TRACE_OUTCOMES);
    const resultsByRequest = zeroRecord(["ForWord", "ForNextWord", "Other"]);
    const latencyByOutcome: Record<string, number[]> = {};
    for (const outcome of TRACE_OUTCOMES) latencyByOutcome[outcome] = [];
    const hostByOp = zeroRecord(TRACE_HOST_OPS);
    const hostFailuresByOp = zeroRecord(TRACE_HOST_OPS);
    const hostFailuresByFailed = zeroRecord([...TRACE_HOST_FAILURES, "other"]);
    const decisions = zeroRecord([...TRACE_DECISIONS, "other"]);

    const letterToLetter: number[] = [];
    const boundaryToNext: number[] = [];
    const selectionToNext: number[] = [];
    const chipToCommit: number[] = [];
    const chipToHost: number[] = [];
    const resultLatencies: number[] = [];

    let resultsTotal = 0;
    let requestIdGaps = 0;
    let prevRequestId: number | null = null;
    let chipsEvents = 0;
    let chipsWithoutHost = 0;
    let chipsWithoutCommit = 0;
    let commitWithoutChip = 0;
    let hostEvents = 0;
    let hostFailures = 0;
    let selectionCollapseWithComposition = 0;
    let compositionClearedAfterCollapse = 0;
    let segmentsWithStop = 0;
    let segmentsWithoutStop = 0;
    const caps = { before_256: 0, after_64: 0, word_64: 0, composition_64: 0, chips_8: 0 };

    for (const event of parsed.events) {
        if (cpCount(event.before) >= TRACE_CAPS.before) caps.before_256 += 1;
        if (cpCount(event.after) >= TRACE_CAPS.after) caps.after_64 += 1;
        if (cpCount(event.word) >= TRACE_CAPS.word) caps.word_64 += 1;
        if (cpCount(event.composition) >= TRACE_CAPS.composition) caps.composition_64 += 1;
        if (event.chips.length >= TRACE_CAPS.chips) caps.chips_8 += 1;

        if (event.action === "RESULT") {
            resultsTotal += 1;
            const outcome = event.outcome ?? "other";
            resultsByOutcome[outcome] = (resultsByOutcome[outcome] ?? 0) + 1;
            const request = safeRequest(event.request);
            resultsByRequest[request] = (resultsByRequest[request] ?? 0) + 1;
            if (event.latency_ms !== undefined) {
                resultLatencies.push(event.latency_ms);
                (latencyByOutcome[outcome] ??= []).push(event.latency_ms);
            }
            if (event.request_id !== undefined) {
                if (prevRequestId !== null && event.request_id > prevRequestId + 1) {
                    requestIdGaps += event.request_id - prevRequestId - 1;
                }
                if (prevRequestId === null || event.request_id > prevRequestId) prevRequestId = event.request_id;
            }
        } else if (event.action === "HOST") {
            hostEvents += 1;
            const op = event.op ?? "other";
            hostByOp[op] = (hostByOp[op] ?? 0) + 1;
            if (event.host_ok === false) {
                hostFailures += 1;
                hostFailuresByOp[op] = (hostFailuresByOp[op] ?? 0) + 1;
            }
            for (const failed of event.failed ?? []) {
                hostFailuresByFailed[failed] = (hostFailuresByFailed[failed] ?? 0) + 1;
            }
            if (op === "chip_apply" && event.decision !== undefined) {
                decisions[event.decision] = (decisions[event.decision] ?? 0) + 1;
            }
        }
    }

    const { segments, implicit: implicitSegments } = splitSegments(parsed.events);
    for (const segment of segments) {
        const withStop = segment[segment.length - 1]!.action === "STOP";
        let lastLetterT: number | null = null;
        let chipSinceCommit = false;
        for (let i = 0; i < segment.length; i++) {
            const event = segment[i]!;
            const next = i + 1 < segment.length ? segment[i + 1]! : null;
            if (event.action === "STOP") {
                stopReasons[event.reason ?? "unspecified"] = (stopReasons[event.reason ?? "unspecified"] ?? 0) + 1;
            }
            if (event.action === "LETTER") {
                if (lastLetterT !== null) letterToLetter.push(event.t - lastLetterT);
                lastLetterT = event.t;
            } else if (event.action === "BOUNDARY" && next !== null) {
                boundaryToNext.push(next.t - event.t);
            } else if (event.action === "SELECTION") {
                if (next !== null) selectionToNext.push(next.t - event.t);
                if (event.kind === "range") {
                    const prev = i > 0 ? segment[i - 1]! : null;
                    if (prev !== null && prev.composition !== "") {
                        selectionCollapseWithComposition += 1;
                        if (next !== null && next.composition === "") compositionClearedAfterCollapse += 1;
                    }
                }
            } else if (event.action === "CHIP") {
                chipsEvents += 1;
                chipSinceCommit = true;
                let sawCommit = false;
                let sawHost = false;
                for (let j = i + 1; j < segment.length; j++) {
                    const later = segment[j]!;
                    if (later.action === "CHIP" || later.action === "STOP") break;
                    if (later.action === "COMMIT" && !sawCommit) {
                        sawCommit = true;
                        chipToCommit.push(later.t - event.t);
                    } else if (later.action === "HOST" && later.op === "chip_apply" && !sawHost) {
                        sawHost = true;
                        chipToHost.push(later.t - event.t);
                    }
                }
                if (!sawCommit) chipsWithoutCommit += 1;
                if (isV2 && !sawHost) chipsWithoutHost += 1;
            } else if (event.action === "COMMIT") {
                if (!chipSinceCommit) commitWithoutChip += 1;
                chipSinceCommit = false;
            } else if (event.action === "START") {
                chipSinceCommit = false;
            }
        }
        if (withStop) segmentsWithStop += 1;
        else segmentsWithoutStop += 1;
    }

    const latencyStats: Record<string, PercentileStats> = {};
    for (const outcome of TRACE_OUTCOMES) {
        latencyStats[outcome] = percentileStats(latencyByOutcome[outcome] ?? []);
    }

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
        segments: {
            total: segments.length,
            with_stop: segmentsWithStop,
            implicit: implicitSegments,
            stop_reasons: stopReasons,
        },
        timings_ms: {
            letter_to_letter: percentileStats(letterToLetter),
            boundary_to_next: percentileStats(boundaryToNext),
            selection_to_next: percentileStats(selectionToNext),
            chip_to_commit: percentileStats(chipToCommit),
            chip_to_host: percentileStats(chipToHost),
            result_latency: percentileStats(resultLatencies),
        },
        results: {
            total: resultsTotal,
            by_outcome: resultsByOutcome,
            by_request: resultsByRequest,
            latency_ms: latencyStats,
            request_id_gaps: requestIdGaps,
        },
        chips: {
            events: chipsEvents,
            decisions,
            without_host: chipsWithoutHost,
            without_commit: chipsWithoutCommit,
            commit_without_chip: commitWithoutChip,
        },
        host: {
            events: hostEvents,
            by_op: hostByOp,
            failures: {
                total: hostFailures,
                by_op: hostFailuresByOp,
                by_failed: hostFailuresByFailed,
            },
        },
        anomalies: {
            selection_collapse_with_composition: selectionCollapseWithComposition,
            composition_cleared_after_selection_collapse: compositionClearedAfterCollapse,
            chip_without_host: chipsWithoutHost,
            host_failures: hostFailures,
            request_id_gaps: requestIdGaps,
            stop_missing: isV2 ? segmentsWithoutStop : 0,
            caps_hit: caps,
        },
    };
}

export function analyzeTraceText(text: string, requested: AnalyzeFormat = "auto"): TraceSummary {
    return analyzeParsedTrace(parseTrace(text), requested);
}

function pctLine(label: string, stats: PercentileStats): string {
    return `- ${label}: n ${stats.n}, p50 ${stats.p50 ?? "n/a"}, p90 ${stats.p90 ?? "n/a"}, p95 ${stats.p95 ?? "n/a"}, max ${stats.max ?? "n/a"} (ms)`;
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
    md.push(
        "Definitions: a segment is a field delimited by START (open) and STOP (close); events outside an explicit START..STOP range form an implicit segment; t is relative to trace activation and keeps running across fields, so a decrease is only a reactivation safety cut; LETTER->LETTER is the delta between consecutive LETTER events in a segment; BOUNDARY/SELECTION->next is the delta to the immediately following event in the segment; CHIP->COMMIT and CHIP->HOST consider the first COMMIT / HOST chip_apply after the CHIP before the next CHIP or STOP in the segment; latencies are integer ms; percentiles are nearest-rank (ceil(p/100*n), 1-based); selection collapse counts a SELECTION with kind range whose previous event in the segment had non-empty composition, and cleared-after-collapse counts those whose next event has empty composition; stop_missing counts v2 segments without a trailing STOP. Only counters, percentiles and whitelisted enums are reported; raw trace text is never written.",
    );
    md.push("");
    return md.join("\n");
}
