import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeTraceText, percentileStats, renderReport } from "./analyze_traces_lib";
import {
    chipOriginOf,
    evaluateMode,
    extractEpisodes,
    parseTrace,
    TRACE_FORMAT_V1,
    TRACE_FORMAT_V2,
    TRACE_FORMATS,
} from "./replay_traces_lib";

const ROOT = join(import.meta.dir, "..");
const V1_FIXTURE = join(ROOT, "eval/predictions/traces-synthetic/es/traces.jsonl");
const V2_FIXTURE = join(ROOT, "eval/predictions/traces-synthetic/v2/es/traces.jsonl");
const CLI = join(import.meta.dir, "analyze_traces.ts");
const REPLAY_CLI = join(import.meta.dir, "replay_traces.ts");
const WORD_CHARS = "abcdefghijklmnopqrstuvwxyz";

const HEADER_V1 = `{"format":"${TRACE_FORMAT_V1}","app":"0.1.26-blood","app_code":27,"android_api":35,"abi":"arm64-v8a"}`;
const HEADER_V2 = `{"format":"${TRACE_FORMAT_V2}","app":"0.1.28-blood","app_code":29,"android_api":35,"abi":"arm64-v8a"}`;

function runScript(
    script: string,
    args: string[],
): { code: number; stdout: string; stderr: string } {
    const result = Bun.spawnSync([process.execPath, script, ...args], { stdout: "pipe", stderr: "pipe" });
    return {
        code: result.exitCode,
        stdout: result.stdout.toString(),
        stderr: result.stderr.toString(),
    };
}

function runCli(args: string[]): { code: number; stdout: string; stderr: string } {
    return runScript(CLI, args);
}

function withTempDir<T>(fn: (dir: string) => T): T {
    const dir = mkdtempSync(join(tmpdir(), "analyze-traces-"));
    try {
        return fn(dir);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

describe("parseTrace v1/v2", () => {
    test("accepts both known formats", () => {
        expect(TRACE_FORMATS).toEqual([TRACE_FORMAT_V1, TRACE_FORMAT_V2]);
        const v1 = parseTrace(readFileSync(V1_FIXTURE, "utf8"));
        expect(v1.header.format).toBe(TRACE_FORMAT_V1);
        const v2 = parseTrace(readFileSync(V2_FIXTURE, "utf8"));
        expect(v2.header.format).toBe(TRACE_FORMAT_V2);
        expect(v2.stats.corrupt_lines).toBe(0);
        expect(v2.stats.invalid_events).toBe(0);
        expect(v2.stats.unknown_actions).toBe(0);
    });

    test("rejects unknown format without echoing the raw value", () => {
        const sentinel = "CENTINELA_FORMAT_XYZ";
        const header = JSON.stringify({
            format: sentinel,
            app: "app",
            app_code: 1,
            android_api: 35,
            abi: "arm64-v8a",
        });
        expect(() => parseTrace(`${header}\n`)).toThrow(/unsupported trace format/);
        try {
            parseTrace(`${header}\n`);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            expect(message).not.toContain(sentinel);
        }
    });

    test("tolerates corrupt lines, unknown actions, extra keys and optional null", () => {
        const text = [
            HEADER_V2,
            "{not json",
            "",
            JSON.stringify({ t: 0, action: "START", extra: { nested: true } }),
            JSON.stringify({ t: 10, action: "FUTURE_ACTION", before: "secret" }),
            JSON.stringify({ t: 20, action: "STOP", reason: null }),
            JSON.stringify({ t: 30, action: "LETTER", char: "a", word: null, chips: null }),
        ].join("\n");
        const parsed = parseTrace(text);
        expect(parsed.stats.corrupt_lines).toBe(1);
        expect(parsed.stats.unknown_actions).toBe(1);
        expect(parsed.stats.invalid_events).toBe(0);
        expect(parsed.events.map((e) => e.action)).toEqual(["START", "STOP", "LETTER"]);
        expect(parsed.events[1]!.reason).toBe("unspecified");
    });

    test("keeps STOP reason destroy and normalizes unknown reasons to unspecified", () => {
        const text = [
            HEADER_V2,
            JSON.stringify({ t: 0, action: "START" }),
            JSON.stringify({ t: 10, action: "STOP", reason: "destroy" }),
            JSON.stringify({ t: 20, action: "START" }),
            JSON.stringify({ t: 30, action: "STOP", reason: "future_reason" }),
        ].join("\n");
        const parsed = parseTrace(text);
        expect(parsed.stats.invalid_events).toBe(0);
        const stops = parsed.events.filter((e) => e.action === "STOP");
        expect(stops.map((e) => e.reason)).toEqual(["destroy", "unspecified"]);
        const summary = analyzeTraceText(text);
        expect(summary.segments.stop_reasons).toEqual({ field_end: 0, disabled: 0, destroy: 1, unspecified: 1 });
    });

    test("validates v2 RESULT and HOST fields as invalid events", () => {
        const text = [
            HEADER_V2,
            JSON.stringify({ t: 0, action: "START" }),
            JSON.stringify({ t: 10, action: "RESULT", request: "ForWord", request_id: 1, latency_ms: -1, outcome: "ok" }),
            JSON.stringify({ t: 20, action: "RESULT", request: "ForWord", request_id: 2, latency_ms: 5, outcome: "weird" }),
            JSON.stringify({ t: 30, action: "HOST", op: "nope", ok: true }),
            JSON.stringify({ t: 40, action: "HOST", op: "chip_apply", ok: "yes", decision: "Replace" }),
            JSON.stringify({ t: 50, action: "HOST", op: "chip_apply", ok: true, decision: "Ignore", delete_count: 0, failed: ["commit_text"] }),
            JSON.stringify({ t: 60, action: "STOP", reason: "disabled" }),
        ].join("\n");
        const parsed = parseTrace(text);
        expect(parsed.stats.invalid_events).toBe(4);
        const host = parsed.events.find((e) => e.action === "HOST");
        expect(host?.op).toBe("chip_apply");
        expect(host?.host_ok).toBe(true);
        expect(host?.decision).toBe("Ignore");
        expect(host?.delete_count).toBe(0);
        expect(host?.failed).toEqual(["commit_text"]);
    });

    test("chip origin is optional, validated and unrecognized values normalize to unknown", () => {
        const sentinel = "CENTINELA_ORIGIN_QZ";
        const text = [
            HEADER_V2,
            JSON.stringify({ t: 0, action: "START" }),
            JSON.stringify({
                t: 10,
                action: "RESULT",
                request: "ForWord",
                request_id: 1,
                latency_ms: 1,
                outcome: "ok",
                chips: [{ kind: "PREFIX", slot: 0, label: "aa", origin: "user" }],
            }),
            JSON.stringify({
                t: 20,
                action: "RESULT",
                request: "ForWord",
                request_id: 2,
                latency_ms: 1,
                outcome: "ok",
                chips: [
                    { kind: "PREFIX", slot: 0, label: "bb" },
                    { kind: "PREFIX", slot: 1, label: "cc", origin: null },
                ],
            }),
            JSON.stringify({
                t: 30,
                action: "RESULT",
                request: "ForWord",
                request_id: 3,
                latency_ms: 1,
                outcome: "ok",
                chips: [{ kind: "PREFIX", slot: 0, label: "dd", origin: sentinel }],
            }),
            JSON.stringify({
                t: 40,
                action: "RESULT",
                request: "ForWord",
                request_id: 4,
                latency_ms: 1,
                outcome: "ok",
                chips: [{ kind: "PREFIX", slot: 0, label: "ee", origin: 5 }],
            }),
            JSON.stringify({ t: 50, action: "STOP", reason: "field_end" }),
        ].join("\n");
        const parsed = parseTrace(text);
        expect(parsed.stats.invalid_events).toBe(1);
        const results = parsed.events.filter((e) => e.action === "RESULT");
        expect(results.length).toBe(3);
        expect(results[0]!.chips[0]).toEqual({ kind: "PREFIX", slot: 0, label: "aa", origin: "user" });
        // Missing or null origin keeps the chip shape without the field.
        expect(Object.keys(results[1]!.chips[0]!)).toEqual(["kind", "slot", "label"]);
        expect(Object.keys(results[1]!.chips[1]!)).toEqual(["kind", "slot", "label"]);
        // Unrecognized origin normalizes to unknown and never echoes the raw value.
        expect(results[2]!.chips[0]!.origin).toBe("unknown");
        expect(JSON.stringify(parsed.events)).not.toContain(sentinel);
        // Older traces without origin keep parsing unchanged.
        const old = parseTrace(readFileSync(V2_FIXTURE, "utf8"));
        expect(old.stats.invalid_events).toBe(0);
        const firstResultChip = old.events.find((e) => e.action === "RESULT" && e.chips.length > 0)!.chips[0]!;
        expect(Object.keys(firstResultChip)).toEqual(["kind", "slot", "label"]);
    });
});

describe("percentiles", () => {
    test("nearest-rank over integer ms", () => {
        expect(percentileStats([])).toEqual({ n: 0, p50: null, p90: null, p95: null, max: null });
        expect(percentileStats([5, 1, 4, 2, 3])).toEqual({ n: 5, p50: 3, p90: 5, p95: 5, max: 5 });
        expect(percentileStats([40, 10, 30, 20])).toEqual({ n: 4, p50: 20, p90: 40, p95: 40, max: 40 });
        expect(percentileStats([7])).toEqual({ n: 1, p50: 7, p90: 7, p95: 7, max: 7 });
    });
});

describe("fixture v2 summary", () => {
    const summary = analyzeTraceText(readFileSync(V2_FIXTURE, "utf8"));

    test("trace header and counts", () => {
        expect(summary.schema_version).toBe(1);
        expect(summary.percentile_method).toBe("nearest-rank");
        expect(summary.trace.format).toBe(TRACE_FORMAT_V2);
        expect(summary.trace.app).toBe("0.1.28-blood");
        expect(summary.trace.corrupt_lines).toBe(0);
        expect(summary.trace.invalid_events).toBe(0);
        expect(summary.trace.skipped_unknown_actions).toBe(0);
        expect(summary.trace.action_counts).toEqual({
            START: 3,
            LETTER: 7,
            BOUNDARY: 1,
            BACKSPACE: 0,
            CHIP: 4,
            ADD_WORD: 0,
            COMMIT: 2,
            SELECTION: 1,
            STOP: 3,
            RESULT: 5,
            HOST: 5,
        });
    });

    test("segments use START/STOP with implicit events and t-reactivation cut", () => {
        expect(summary.segments.total).toBe(4);
        expect(summary.segments.with_stop).toBe(3);
        expect(summary.segments.implicit).toBe(1);
        expect(summary.segments.stop_reasons).toEqual({ field_end: 2, disabled: 1, destroy: 0, unspecified: 0 });
        expect(summary.anomalies.stop_missing).toBe(1);
    });

    test("timings and latencies", () => {
        expect(summary.timings_ms.letter_to_letter).toEqual({ n: 3, p50: 80, p90: 80, p95: 80, max: 80 });
        expect(summary.timings_ms.boundary_to_next).toEqual({ n: 1, p50: 40, p90: 40, p95: 40, max: 40 });
        expect(summary.timings_ms.selection_to_next).toEqual({ n: 1, p50: 40, p90: 40, p95: 40, max: 40 });
        expect(summary.timings_ms.chip_to_commit).toEqual({ n: 2, p50: 110, p90: 120, p95: 120, max: 120 });
        expect(summary.timings_ms.chip_to_host).toEqual({ n: 3, p50: 60, p90: 60, p95: 60, max: 60 });
        expect(summary.timings_ms.result_latency).toEqual({ n: 5, p50: 25, p90: 40, p95: 40, max: 40 });
    });

    test("results, host, chips and anomalies", () => {
        expect(summary.results.total).toBe(5);
        expect(summary.results.by_outcome).toEqual({ ok: 2, stale: 1, error: 1, cancelled: 1 });
        expect(summary.results.by_request).toEqual({ ForWord: 3, ForNextWord: 2, Other: 0 });
        // Epoch 0 ids 1,2,4,5 -> gap 1; epoch 1 has a single id 7 -> 0 gaps.
        expect(summary.results.request_id_gaps).toBe(1);
        expect(summary.results.latency_ms.ok).toEqual({ n: 2, p50: 12, p90: 25, p95: 25, max: 25 });
        expect(summary.results.latency_ms.stale.max).toBe(30);
        expect(summary.results.latency_ms.error.n).toBe(1);
        expect(summary.results.latency_ms.cancelled.p50).toBe(5);

        expect(summary.host.events).toBe(5);
        expect(summary.host.by_op).toEqual({ chip_apply: 3, sync_composition: 1, reset_composition: 1 });
        expect(summary.host.failures.total).toBe(2);
        expect(summary.host.failures.by_op).toEqual({ chip_apply: 1, sync_composition: 0, reset_composition: 1 });
        expect(summary.host.failures.by_failed.commit_text).toBe(1);
        expect(summary.host.failures.by_failed.set_composing_region).toBe(1);
        expect(summary.chips.events).toBe(4);
        expect(summary.chips.decisions).toEqual({ Replace: 1, Insert: 1, Ignore: 1, other: 0 });
        expect(summary.chips.without_host).toBe(1);
        expect(summary.chips.without_commit).toBe(2);
        expect(summary.chips.commit_without_chip).toBe(0);
        expect(summary.anomalies.selection_collapse_with_composition).toBe(1);
        expect(summary.anomalies.composition_cleared_after_selection_collapse).toBe(1);
        expect(summary.anomalies.chip_without_host).toBe(1);
        expect(summary.anomalies.host_failures).toBe(2);
        expect(summary.anomalies.caps_hit).toEqual({
            before_256: 1,
            after_64: 1,
            word_64: 1,
            composition_64: 1,
            chips_8: 1,
        });
    });

    test("result chip blocks and ADD_WORD default to zero/unknown on traces without the fields", () => {
        expect(summary.result_chips.total).toBe(2);
        expect(summary.result_chips.results_with_chips).toBe(2);
        expect(summary.result_chips.by_origin).toEqual({ pack: 0, user: 0, learned: 0, unknown: 2 });
        expect(summary.result_chips.by_kind).toEqual({
            CORRECTION: 1,
            SPLIT: 0,
            PREFIX: 0,
            NEXT_WORD: 1,
            ADD_WORD: 0,
            OTHER: 0,
        });
        expect(summary.add_word).toEqual({
            events: 0,
            distinct: 0,
            later_in_chips: 0,
            by_kind: { CORRECTION: 0, SPLIT: 0, PREFIX: 0, NEXT_WORD: 0, ADD_WORD: 0, OTHER: 0 },
        });
        const [first, second] = summary.epochs.items;
        expect(first!.result_chips.total).toBe(2);
        expect(first!.result_chips.by_origin.unknown).toBe(2);
        expect(second!.result_chips.total).toBe(0);
        const report = renderReport(summary);
        expect(report).toContain(
            "- RESULT chips: total 2; RESULTS with chips 2; by origin: pack 0, user 0, learned 0, unknown 2",
        );
        expect(report).toContain("- ADD_WORD: events 0; distinct words 0; seen later as chip 0");
    });

    test("epochs split on the t reset and keep per-epoch percentiles", () => {
        expect(summary.epochs.total).toBe(2);
        expect(summary.epochs.restarts).toEqual([
            { epoch: 1, event_index: 22, event_line: 24, cause: "t_decrease" },
        ]);
        const [first, second] = summary.epochs.items;
        expect(summary.epochs.items.map((e) => e.index)).toEqual([0, 1]);
        expect(first!.events).toBe(22);
        expect(first!.duration_ms).toBe(1200);
        expect(first!.starts).toBe(2);
        expect(first!.stops).toBe(2);
        expect(first!.orphan_starts).toBe(0);
        expect(first!.orphan_stops).toBe(0);
        expect(second!.events).toBe(9);
        expect(second!.duration_ms).toBe(500);
        expect(second!.starts).toBe(1);
        expect(second!.stops).toBe(1);
        expect(first!.results.request_id_gaps).toBe(1);
        expect(second!.results.request_id_gaps).toBe(0);
        expect(first!.timings_ms.letter_to_letter).toEqual({ n: 3, p50: 80, p90: 80, p95: 80, max: 80 });
        expect(second!.timings_ms.letter_to_letter).toEqual({ n: 0, p50: null, p90: null, p95: null, max: null });
        // Global pools both epochs' samples (epoch 1 has a single LETTER, so no pairs).
        expect(summary.timings_ms.letter_to_letter).toEqual({ n: 3, p50: 80, p90: 80, p95: 80, max: 80 });
        expect(first!.events + second!.events).toBe(summary.trace.events);
    });
});

describe("fixture v1 summary", () => {
    test("v1 has no v2 results or host events and tolerates corrupt data", () => {
        const summary = analyzeTraceText(readFileSync(V1_FIXTURE, "utf8"));
        expect(summary.trace.format).toBe(TRACE_FORMAT_V1);
        expect(summary.trace.corrupt_lines).toBe(1);
        expect(summary.trace.skipped_unknown_actions).toBe(1);
        expect(summary.results.total).toBe(0);
        expect(summary.result_chips.total).toBe(0);
        expect(summary.result_chips.by_origin.unknown).toBe(0);
        expect(summary.add_word.events).toBe(1);
        expect(summary.add_word.distinct).toBe(1);
        expect(summary.add_word.later_in_chips).toBe(0);
        expect(summary.host.events).toBe(0);
        expect(summary.chips.without_host).toBe(0);
        expect(summary.timings_ms.chip_to_host.n).toBe(0);
        expect(summary.timings_ms.result_latency.p50).toBeNull();
        expect(summary.segments.stop_reasons.unspecified).toBe(4);
        expect(summary.anomalies.stop_missing).toBe(0);
        // v1 has no request_id; epochs split on the four t resets of the fixture.
        expect(summary.epochs.total).toBe(5);
        expect(summary.epochs.restarts.map((r) => r.cause)).toEqual([
            "t_decrease",
            "t_decrease",
            "t_decrease",
            "t_decrease",
        ]);
        for (const item of summary.epochs.items) expect(item.results.total).toBe(0);
    });
});

describe("segment semantics in memory", () => {
    test("two fields with field_end STOP keep t running; implicit events follow; reactivation t cut", () => {
        const text = [
            HEADER_V2,
            JSON.stringify({ t: 0, action: "START" }),
            JSON.stringify({ t: 100, action: "LETTER", char: "a", word: "a", composition: "a" }),
            JSON.stringify({ t: 200, action: "STOP", reason: "field_end" }),
            JSON.stringify({ t: 250, action: "START" }),
            JSON.stringify({ t: 300, action: "LETTER", char: "b", word: "b", composition: "b" }),
            JSON.stringify({ t: 400, action: "STOP", reason: "field_end" }),
            // Implicit events after STOP without START.
            JSON.stringify({ t: 450, action: "LETTER", char: "c", word: "c", composition: "c" }),
            // Reactivation: t goes backwards (lower t), starts a new safety-cut segment.
            JSON.stringify({ t: 5, action: "LETTER", char: "d", word: "d", composition: "d" }),
            JSON.stringify({ t: 20, action: "STOP", reason: "disabled" }),
        ].join("\n");
        const summary = analyzeTraceText(text);
        expect(summary.segments.total).toBe(4);
        expect(summary.segments.with_stop).toBe(3);
        expect(summary.segments.implicit).toBe(2);
        expect(summary.segments.stop_reasons).toEqual({ field_end: 2, disabled: 1, destroy: 0, unspecified: 0 });
        expect(summary.anomalies.stop_missing).toBe(1);
        // letter->letter pairs only inside the first field (0->100?) no: two LETTERs
        // in the same segment only when consecutive letters share a segment.
        expect(summary.timings_ms.letter_to_letter.n).toBe(0);
    });

    test("commit_without_chip and chip without commit/host", () => {
        const text = [
            HEADER_V2,
            JSON.stringify({ t: 0, action: "START" }),
            JSON.stringify({ t: 10, action: "COMMIT", kind: "direct" }),
            JSON.stringify({ t: 20, action: "CHIP", kind: "PREFIX", slot: 0, label: "x" }),
            JSON.stringify({ t: 30, action: "COMMIT", kind: "insert", label: "x" }),
            JSON.stringify({ t: 40, action: "CHIP", kind: "PREFIX", slot: 0, label: "y" }),
            JSON.stringify({ t: 50, action: "STOP", reason: "disabled" }),
        ].join("\n");
        const summary = analyzeTraceText(text);
        expect(summary.chips.events).toBe(2);
        expect(summary.chips.commit_without_chip).toBe(1);
        expect(summary.chips.without_host).toBe(2);
        expect(summary.chips.without_commit).toBe(1);
    });
});

describe("epoch analysis", () => {
    const textOf = (header: string, events: unknown[]) =>
        [header, ...events.map((event) => JSON.stringify(event))].join("\n");

    test("multi-epoch trace with t and request_id reset reports separate percentiles", () => {
        const events = [
            { t: 0, action: "START" },
            { t: 100, action: "LETTER", char: "h", word: "h", composition: "h", request: "ForWord" },
            { t: 200, action: "LETTER", char: "o", word: "ho", composition: "ho", request: "ForWord" },
            { t: 250, action: "CHIP", kind: "CORRECTION", slot: 1, label: "hola", request: "ForWord" },
            { t: 300, action: "RESULT", request: "ForWord", request_id: 5, latency_ms: 10, outcome: "ok" },
            { t: 340, action: "HOST", op: "chip_apply", ok: true, decision: "Replace", failed: [] },
            { t: 400, action: "COMMIT", kind: "replace", label: "hola", request: "ForNextWord" },
            { t: 450, action: "STOP", reason: "field_end" },
            // Service restart: t and request_id restart together.
            { t: 0, action: "START" },
            { t: 40, action: "LETTER", char: "c", word: "c", composition: "c", request: "ForWord" },
            { t: 90, action: "LETTER", char: "a", word: "ca", composition: "ca", request: "ForWord" },
            { t: 120, action: "CHIP", kind: "PREFIX", slot: 0, label: "casa", request: "ForWord" },
            { t: 130, action: "HOST", op: "chip_apply", ok: true, decision: "Insert", failed: [] },
            { t: 140, action: "COMMIT", kind: "insert", label: "casa", request: "ForNextWord" },
            { t: 200, action: "RESULT", request: "ForWord", request_id: 1, latency_ms: 60, outcome: "ok" },
            { t: 250, action: "RESULT", request: "ForNextWord", request_id: 3, latency_ms: 70, outcome: "stale" },
            { t: 300, action: "STOP", reason: "field_end" },
        ];
        const summary = analyzeTraceText(textOf(HEADER_V2, events));
        expect(summary.epochs.total).toBe(2);
        expect(summary.epochs.restarts).toEqual([{ epoch: 1, event_index: 8, event_line: 10, cause: "t_decrease" }]);
        expect(summary.epochs.items[0]!.results.request_id_gaps).toBe(0);
        expect(summary.epochs.items[1]!.results.request_id_gaps).toBe(1);
        expect(summary.results.request_id_gaps).toBe(1);
        expect(summary.results.latency_ms.ok).toEqual({ n: 2, p50: 10, p90: 60, p95: 60, max: 60 });
        expect(summary.epochs.items[0]!.results.latency_ms.ok).toEqual({ n: 1, p50: 10, p90: 10, p95: 10, max: 10 });
        expect(summary.epochs.items[1]!.results.latency_ms.ok).toEqual({ n: 1, p50: 60, p90: 60, p95: 60, max: 60 });
        expect(summary.timings_ms.letter_to_letter).toEqual({ n: 2, p50: 50, p90: 100, p95: 100, max: 100 });
        expect(summary.timings_ms.chip_to_commit).toEqual({ n: 2, p50: 20, p90: 150, p95: 150, max: 150 });
        expect(summary.timings_ms.chip_to_host).toEqual({ n: 2, p50: 10, p90: 90, p95: 90, max: 90 });
        expect(summary.timings_ms.result_latency).toEqual({ n: 3, p50: 60, p90: 70, p95: 70, max: 70 });
        expect(summary.segments.total).toBe(2);
        expect(summary.segments.with_stop).toBe(2);
        expect(summary.anomalies.stop_missing).toBe(0);
        expect(summary.epochs.items[0]!.timings_ms.letter_to_letter).toEqual({ n: 1, p50: 100, p90: 100, p95: 100, max: 100 });
        expect(summary.epochs.items[1]!.timings_ms.letter_to_letter).toEqual({ n: 1, p50: 50, p90: 50, p95: 50, max: 50 });
        expect(summary.epochs.items[0]!.duration_ms).toBe(450);
        expect(summary.epochs.items[1]!.duration_ms).toBe(300);
        expect(summary.epochs.items[0]!.events).toBe(8);
        expect(summary.epochs.items[1]!.events).toBe(9);
    });

    test("request_id reset without t reset opens a new epoch and reports orphans", () => {
        const events = [
            { t: 0, action: "START" },
            { t: 10, action: "LETTER", char: "a", word: "a", composition: "a" },
            { t: 20, action: "RESULT", request: "ForWord", request_id: 9, latency_ms: 5, outcome: "ok" },
            { t: 30, action: "LETTER", char: "b", word: "b", composition: "b" },
            { t: 40, action: "RESULT", request: "ForWord", request_id: 2, latency_ms: 7, outcome: "ok" },
            { t: 50, action: "STOP", reason: "field_end" },
        ];
        const summary = analyzeTraceText(textOf(HEADER_V2, events));
        expect(summary.epochs.total).toBe(2);
        expect(summary.epochs.restarts).toEqual([
            { epoch: 1, event_index: 4, event_line: 6, cause: "request_id_decrease" },
        ]);
        const [first, second] = summary.epochs.items;
        expect(first!.starts).toBe(1);
        expect(first!.stops).toBe(0);
        expect(first!.orphan_starts).toBe(1);
        expect(first!.orphan_stops).toBe(0);
        expect(second!.starts).toBe(0);
        expect(second!.stops).toBe(1);
        expect(second!.orphan_starts).toBe(0);
        expect(second!.orphan_stops).toBe(1);
        expect(first!.segments.total).toBe(1);
        expect(first!.segments.with_stop).toBe(0);
        expect(first!.segments.implicit).toBe(0);
        expect(second!.segments.total).toBe(1);
        expect(second!.segments.with_stop).toBe(1);
        expect(second!.segments.implicit).toBe(1);
        expect(first!.events).toBe(4);
        expect(second!.events).toBe(2);
        expect(summary.segments.total).toBe(2);
        expect(summary.segments.with_stop).toBe(1);
        expect(summary.segments.implicit).toBe(1);
        expect(summary.anomalies.stop_missing).toBe(1);
        expect(summary.epochs.items[0]!.results.latency_ms.ok).toEqual({ n: 1, p50: 5, p90: 5, p95: 5, max: 5 });
        expect(summary.epochs.items[1]!.results.latency_ms.ok).toEqual({ n: 1, p50: 7, p90: 7, p95: 7, max: 7 });
        expect(summary.results.latency_ms.ok).toEqual({ n: 2, p50: 5, p90: 7, p95: 7, max: 7 });
        expect(summary.results.request_id_gaps).toBe(0);
    });

    test("t reset mid-request breaks chip pairing and reports both causes", () => {
        const events = [
            { t: 0, action: "START" },
            { t: 50, action: "LETTER", char: "a", word: "a", composition: "a" },
            { t: 60, action: "RESULT", request: "ForWord", request_id: 4, latency_ms: 5, outcome: "ok" },
            { t: 100, action: "CHIP", kind: "CORRECTION", slot: 1, label: "x", request: "ForWord" },
            // Restart while the CHIP is pending: the new epoch starts with a RESULT.
            { t: 5, action: "RESULT", request: "ForWord", request_id: 1, latency_ms: 5, outcome: "ok" },
            { t: 10, action: "COMMIT", kind: "replace", label: "x", request: "ForNextWord" },
            { t: 20, action: "STOP", reason: "field_end" },
        ];
        const summary = analyzeTraceText(textOf(HEADER_V2, events));
        expect(summary.epochs.total).toBe(2);
        expect(summary.epochs.restarts).toEqual([
            { epoch: 1, event_index: 4, event_line: 6, cause: "t_and_request_id_decrease" },
        ]);
        const [first, second] = summary.epochs.items;
        expect(first!.orphan_starts).toBe(1);
        expect(first!.chips.events).toBe(1);
        expect(first!.chips.without_commit).toBe(1);
        expect(first!.chips.without_host).toBe(1);
        expect(second!.orphan_stops).toBe(1);
        expect(second!.chips.commit_without_chip).toBe(1);
        // The epoch 0 CHIP never pairs with the epoch 1 COMMIT.
        expect(summary.timings_ms.chip_to_commit).toEqual({ n: 0, p50: null, p90: null, p95: null, max: null });
        expect(summary.timings_ms.chip_to_host).toEqual({ n: 0, p50: null, p90: null, p95: null, max: null });
        expect(summary.chips.events).toBe(1);
        expect(summary.chips.without_commit).toBe(1);
        expect(summary.chips.commit_without_chip).toBe(1);
        expect(summary.anomalies.stop_missing).toBe(1);
        expect(summary.results.request_id_gaps).toBe(0);
    });

    test("edge cases: equal t stays in epoch, first event not START, empty trace", () => {
        const equalT = analyzeTraceText(
            textOf(HEADER_V2, [
                { t: 0, action: "START" },
                { t: 0, action: "LETTER", char: "a", word: "a", composition: "a" },
                { t: 0, action: "LETTER", char: "b", word: "ab", composition: "ab" },
                { t: 0, action: "STOP", reason: "field_end" },
            ]),
        );
        expect(equalT.epochs.total).toBe(1);
        expect(equalT.epochs.restarts).toEqual([]);
        expect(equalT.epochs.items[0]!.duration_ms).toBe(0);
        expect(equalT.timings_ms.letter_to_letter).toEqual({ n: 1, p50: 0, p90: 0, p95: 0, max: 0 });

        const noStart = analyzeTraceText(
            textOf(HEADER_V2, [
                { t: 5, action: "LETTER", char: "a", word: "a", composition: "a" },
                { t: 15, action: "STOP", reason: "disabled" },
            ]),
        );
        expect(noStart.epochs.total).toBe(1);
        expect(noStart.epochs.items[0]!.starts).toBe(0);
        expect(noStart.epochs.items[0]!.stops).toBe(1);
        expect(noStart.epochs.items[0]!.orphan_stops).toBe(1);
        expect(noStart.segments.implicit).toBe(1);
        expect(noStart.anomalies.stop_missing).toBe(0);

        const empty = analyzeTraceText(`${HEADER_V2}\n`);
        expect(empty.epochs.total).toBe(0);
        expect(empty.epochs.restarts).toEqual([]);
        expect(empty.epochs.items).toEqual([]);
        expect(empty.timings_ms.letter_to_letter.n).toBe(0);
        expect(empty.segments.total).toBe(0);
    });

    test("single-epoch metrics match the global sections and report lists epochs", () => {
        const single = analyzeTraceText(readFileSync(V2_FIXTURE, "utf8").split("\n").slice(0, 12).join("\n"));
        expect(single.epochs.total).toBe(1);
        expect(single.epochs.restarts).toEqual([]);
        const item = single.epochs.items[0]!;
        expect(item.index).toBe(0);
        expect(item.orphan_starts).toBe(0);
        expect(item.orphan_stops).toBe(0);
        expect(item.segments).toEqual(single.segments);
        expect(item.timings_ms).toEqual(single.timings_ms);
        expect(item.results).toEqual(single.results);
        expect(item.result_chips).toEqual(single.result_chips);
        expect(item.chips).toEqual(single.chips);
        expect(item.add_word).toEqual(single.add_word);
        expect(item.host).toEqual(single.host);
        expect(item.anomalies).toEqual(single.anomalies);
        expect(single.timings_ms.letter_to_letter).toEqual({ n: 2, p50: 80, p90: 80, p95: 80, max: 80 });
        expect(single.segments.total).toBe(1);
        expect(single.segments.with_stop).toBe(1);

        const report = renderReport(single);
        expect(report).toContain("## Epochs");
        expect(report).toContain("- Epochs: 1, restarts 0");
        expect(report).toContain("- Restarts: none");
        expect(report).toContain("## Per-epoch metrics");
        expect(report).toContain("### Epoch 0");
        expect(report).toContain("Global metrics pool per-epoch samples");
    });

    test("report lists restarts with event offsets and per-epoch sections", () => {
        const events = [
            { t: 0, action: "START" },
            { t: 10, action: "LETTER", char: "a", word: "a", composition: "a" },
            { t: 20, action: "STOP", reason: "field_end" },
            { t: 0, action: "START" },
            { t: 10, action: "LETTER", char: "b", word: "b", composition: "b" },
            { t: 20, action: "STOP", reason: "field_end" },
        ];
        const report = renderReport(analyzeTraceText(textOf(HEADER_V2, events)));
        expect(report).toContain("- Epochs: 2, restarts 1");
        expect(report).toContain("  - epoch 1: event_index 3, line 5, cause t_decrease");
        expect(report).toContain("### Epoch 1");
        expect(report).toContain("Events: 3, duration max t 20 ms; START 1, STOP 1; orphan START 0, orphan STOP 0");
    });
});

describe("ADD_WORD and RESULT chip counters", () => {
    const textOf = (header: string, events: unknown[]) =>
        [header, ...events.map((event) => JSON.stringify(event))].join("\n");

    test("v2 counts RESULT chip origins/kinds and later chip reappearance of ADD_WORD words", () => {
        const events = [
            { t: 0, action: "START" },
            { t: 10, action: "LETTER", char: "c", word: "ca", composition: "ca", request: "ForWord" },
            {
                t: 15,
                action: "RESULT",
                request: "ForWord",
                request_id: 1,
                latency_ms: 1,
                outcome: "ok",
                word: "ca",
                composition: "ca",
                chips: [{ kind: "CORRECTION", slot: 1, label: "nunca", origin: "learned" }],
            },
            { t: 20, action: "ADD_WORD", label: "Casa", word: "casa" },
            {
                t: 25,
                action: "RESULT",
                request: "ForWord",
                request_id: 2,
                latency_ms: 1,
                outcome: "ok",
                word: "ca",
                composition: "ca",
                chips: [
                    { kind: "PREFIX", slot: 0, label: "CaSa", origin: "user" },
                    { kind: "CORRECTION", slot: 1, label: "cosa" },
                ],
            },
            { t: 30, action: "ADD_WORD", label: "NUNCA", word: "nunca" },
            { t: 35, action: "ADD_WORD", label: "", word: "Falta" },
            {
                t: 40,
                action: "CHIP",
                kind: "PREFIX",
                slot: 0,
                label: "falta",
                word: "falta",
                composition: "falta",
                request: "ForWord",
                chips: [{ kind: "PREFIX", slot: 0, label: "Falta" }],
            },
            { t: 50, action: "STOP", reason: "field_end" },
        ];
        const summary = analyzeTraceText(textOf(HEADER_V2, events));
        expect(summary.result_chips).toEqual({
            total: 3,
            results_with_chips: 2,
            by_origin: { pack: 0, user: 1, learned: 1, unknown: 1 },
            by_kind: { CORRECTION: 2, SPLIT: 0, PREFIX: 1, NEXT_WORD: 0, ADD_WORD: 0, OTHER: 0 },
        });
        // "Casa" reappears later as PREFIX (folded match); "NUNCA" only appears
        // before its ADD_WORD; "Falta" only appears on a v2 CHIP snapshot, which
        // is not a chip source in v2.
        expect(summary.add_word).toEqual({
            events: 3,
            distinct: 3,
            later_in_chips: 1,
            by_kind: { CORRECTION: 0, SPLIT: 0, PREFIX: 1, NEXT_WORD: 0, ADD_WORD: 0, OTHER: 0 },
        });
        const report = renderReport(summary);
        expect(report).toContain(
            "- RESULT chips: total 3; RESULTS with chips 2; by origin: pack 0, user 1, learned 1, unknown 1; by kind: CORRECTION 2, SPLIT 0, PREFIX 1, NEXT_WORD 0, ADD_WORD 0, OTHER 0",
        );
        expect(report).toContain(
            "- ADD_WORD: events 3; distinct words 3; seen later as chip 1; by kind: CORRECTION 0, SPLIT 0, PREFIX 1, NEXT_WORD 0, ADD_WORD 0, OTHER 0",
        );
        const serialized = JSON.stringify(summary);
        for (const raw of ["Casa", "casa", "CaSa", "cosa", "NUNCA", "nunca", "Falta", "falta"]) {
            expect(serialized).not.toContain(raw);
        }
    });

    test("ADD_WORD chips match only later events inside the same epoch, with folded distinct words", () => {
        const events = [
            { t: 0, action: "START" },
            { t: 10, action: "ADD_WORD", label: "Solo", word: "solo" },
            { t: 20, action: "STOP", reason: "field_end" },
            // Service restart: the same folded word added in the new epoch.
            { t: 5, action: "START" },
            { t: 10, action: "LETTER", char: "s", word: "s", composition: "s", request: "ForWord" },
            { t: 15, action: "ADD_WORD", label: "SOLO", word: "solo" },
            {
                t: 20,
                action: "RESULT",
                request: "ForWord",
                request_id: 1,
                latency_ms: 1,
                outcome: "ok",
                word: "s",
                composition: "s",
                chips: [{ kind: "PREFIX", slot: 0, label: "solo" }],
            },
            { t: 30, action: "STOP", reason: "field_end" },
        ];
        const summary = analyzeTraceText(textOf(HEADER_V2, events));
        expect(summary.epochs.total).toBe(2);
        const [first, second] = summary.epochs.items;
        expect(first!.add_word).toEqual({
            events: 1,
            distinct: 1,
            later_in_chips: 0,
            by_kind: { CORRECTION: 0, SPLIT: 0, PREFIX: 0, NEXT_WORD: 0, ADD_WORD: 0, OTHER: 0 },
        });
        expect(second!.add_word.events).toBe(1);
        expect(second!.add_word.later_in_chips).toBe(1);
        expect(second!.add_word.by_kind.PREFIX).toBe(1);
        expect(second!.result_chips.total).toBe(1);
        expect(second!.result_chips.by_origin.unknown).toBe(1);
        // Global merge unions the folded word across epochs: distinct 1, events 2.
        expect(summary.add_word.events).toBe(2);
        expect(summary.add_word.distinct).toBe(1);
        expect(summary.add_word.later_in_chips).toBe(1);
        expect(summary.add_word.by_kind.PREFIX).toBe(1);
    });

    test("v1 has no RESULT chips and matches ADD_WORD words against LETTER/CHIP chip labels", () => {
        const events = [
            { t: 0, action: "START" },
            {
                t: 10,
                action: "LETTER",
                char: "h",
                word: "hol",
                composition: "hol",
                request: "ForWord",
                chips: [{ kind: "PREFIX", slot: 0, label: "HOLA" }],
            },
            { t: 20, action: "ADD_WORD", label: "hola", word: "hola" },
            {
                t: 30,
                action: "LETTER",
                char: "a",
                word: "hola",
                composition: "hola",
                request: "ForWord",
                chips: [{ kind: "PREFIX", slot: 0, label: "HolA" }],
            },
            { t: 40, action: "STOP", reason: "field_end" },
        ];
        const summary = analyzeTraceText(textOf(HEADER_V1, events));
        expect(summary.result_chips.total).toBe(0);
        expect(summary.result_chips.by_origin).toEqual({ pack: 0, user: 0, learned: 0, unknown: 0 });
        expect(summary.add_word).toEqual({
            events: 1,
            distinct: 1,
            later_in_chips: 1,
            by_kind: { CORRECTION: 0, SPLIT: 0, PREFIX: 1, NEXT_WORD: 0, ADD_WORD: 0, OTHER: 0 },
        });
    });
});

describe("CLI", () => {
    test("forced --format matches and writes deterministic output", () => {
        withTempDir((dir) => {
            const out1 = join(dir, "a", "nested");
            const out2 = join(dir, "b");
            const run1 = runCli([
                "--traces",
                V2_FIXTURE,
                "--out",
                out1,
                "--format",
                "v2",
                "--json",
            ]);
            const run2 = runCli([
                "--traces",
                V2_FIXTURE,
                "--out",
                out2,
                "--format",
                "auto",
                "--json",
            ]);
            expect(run1.code).toBe(0);
            expect(run2.code).toBe(0);
            expect(run1.stderr).toBe("");
            expect(existsSync(join(out1, "summary.json"))).toBe(true);
            expect(existsSync(join(out1, "report.md"))).toBe(true);
            expect(readFileSync(join(out1, "summary.json"), "utf8")).toBe(
                readFileSync(join(out2, "summary.json"), "utf8"),
            );
            expect(readFileSync(join(out1, "report.md"), "utf8")).toBe(
                readFileSync(join(out2, "report.md"), "utf8"),
            );
            expect(run1.stdout).toBe(readFileSync(join(out1, "summary.json"), "utf8"));

            const out3 = join(dir, "v1");
            const run3 = runCli(["--traces", V1_FIXTURE, "--out", out3, "--format", "v1"]);
            expect(run3.code).toBe(0);
            expect(existsSync(join(out3, "summary.json"))).toBe(true);
        });
    });

    test("forced --format mismatch fails without dumping content", () => {
        withTempDir((dir) => {
            const out = join(dir, "bad");
            const result = runCli(["--traces", V2_FIXTURE, "--out", out, "--format", "v1"]);
            expect(result.code).toBe(1);
            expect(result.stderr).toContain("does not match --format v1");
            expect(result.stderr).not.toContain("hola");
            expect(existsSync(out)).toBe(false);

            const result2 = runCli(["--traces", V1_FIXTURE, "--out", join(dir, "bad2"), "--format", "v2"]);
            expect(result2.code).toBe(1);
            expect(result2.stderr).toContain("does not match --format v2");
            expect(existsSync(join(dir, "bad2"))).toBe(false);
        });
    });

    test("privacy negative test: sentinels never reach files, stdout or stderr", () => {
        const sentinels = [
            "SENTINELA_BEFORE_QZ",
            "SENTINELA_AFTER_QZ",
            "SENTINELA_WORD_QZ",
            "SENTINELA_COMP_QZ",
            "SENTINELA_PREV1_QZ",
            "SENTINELA_PREV2_QZ",
            "SENTINELA_CHAR_QZ",
            "SENTINELA_LABEL_QZ",
            "SENTINELA_CHIP_QZ",
            "SENTINELA_ADDWORD_QZ",
            "SENTINELA_ADDWORD_WORD_QZ",
            "SENTINELA_ORIGIN_QZ",
        ];
        withTempDir((dir) => {
            const tracePath = join(dir, "traces.jsonl");
            const lines = [
                HEADER_V2,
                JSON.stringify({
                    t: 0,
                    action: "START",
                    before: sentinels[0],
                    after: sentinels[1],
                    word: sentinels[2],
                    prev1: sentinels[4],
                    prev2: sentinels[5],
                }),
                JSON.stringify({
                    t: 10,
                    action: "LETTER",
                    char: sentinels[6],
                    before: sentinels[0],
                    after: sentinels[1],
                    word: sentinels[2],
                    composition: sentinels[3],
                    prev1: sentinels[4],
                    prev2: sentinels[5],
                    request: "ForWord",
                    label: sentinels[7],
                    chips: [{ kind: "PREFIX", slot: 0, label: sentinels[8] }],
                }),
                JSON.stringify({
                    t: 20,
                    action: "RESULT",
                    request: "ForWord",
                    request_id: 1,
                    latency_ms: 7,
                    outcome: "ok",
                    word: sentinels[2],
                    composition: sentinels[3],
                    chips: [{ kind: "PREFIX", slot: 0, label: sentinels[8], origin: sentinels[11] }],
                }),
                JSON.stringify({
                    t: 30,
                    action: "CHIP",
                    kind: "PREFIX",
                    slot: 0,
                    label: sentinels[8],
                    word: sentinels[2],
                    composition: sentinels[3],
                }),
                JSON.stringify({
                    t: 40,
                    action: "HOST",
                    op: "chip_apply",
                    ok: false,
                    failed: ["commit_text"],
                    decision: "Insert",
                    delete_count: 0,
                }),
                JSON.stringify({ t: 50, action: "COMMIT", kind: "insert", label: sentinels[8], word: sentinels[2] }),
                JSON.stringify({
                    t: 55,
                    action: "ADD_WORD",
                    label: sentinels[9],
                    word: sentinels[10],
                    composition: sentinels[10],
                    request: "ForWord",
                }),
                JSON.stringify({
                    t: 57,
                    action: "RESULT",
                    request: "ForWord",
                    request_id: 2,
                    latency_ms: 3,
                    outcome: "ok",
                    word: sentinels[2],
                    composition: sentinels[3],
                    chips: [{ kind: "PREFIX", slot: 0, label: sentinels[9], origin: "user" }],
                }),
                JSON.stringify({ t: 60, action: "STOP", reason: "field_end" }),
            ];
            writeFileSync(tracePath, `${lines.join("\n")}\n`, "utf8");
            const outDir = join(dir, "out");
            const result = runCli(["--traces", tracePath, "--out", outDir, "--format", "auto", "--json"]);
            expect(result.code).toBe(0);
            const summary = readFileSync(join(outDir, "summary.json"), "utf8");
            const report = readFileSync(join(outDir, "report.md"), "utf8");
            for (const sentinel of sentinels) {
                expect(summary).not.toContain(sentinel);
                expect(report).not.toContain(sentinel);
                expect(result.stdout).not.toContain(sentinel);
                expect(result.stderr).not.toContain(sentinel);
            }
            for (const raw of [summary, report, result.stdout, result.stderr]) {
                expect(raw).not.toMatch(/"before"\s*:/);
                expect(raw).not.toMatch(/"after"\s*:/);
                expect(raw).not.toMatch(/\{"t":\d+/);
            }
        });
    });

    test("errors only expose index/kind and never raw trace text", () => {
        withTempDir((dir) => {
            const sentinel = "CENTINELA_ERROR_FORMAT_XY";
            const tracePath = join(dir, "bad.jsonl");
            writeFileSync(
                tracePath,
                `${JSON.stringify({ format: sentinel, app: "a", app_code: 1, android_api: 35, abi: "x" })}\n`,
                "utf8",
            );
            const result = runCli(["--traces", tracePath, "--out", join(dir, "out"), "--json"]);
            expect(result.code).toBe(1);
            expect(result.stderr).toContain("unsupported trace format");
            expect(result.stderr).not.toContain(sentinel);
            expect(result.stderr).not.toMatch(/\{"format"/);
            expect(existsSync(join(dir, "out"))).toBe(false);
        });
    });
});

describe("replay v1/v2 episode state machine", () => {
    const base = {
        before: "",
        after: "",
        word: "",
        composition: "",
        prev1: "",
        prev2: "",
        request: "None",
        pack: "es 0.2.3",
        engine: "READY",
        autocorrect: false,
        suggestions: true,
        chips: [],
    };
    const start = (t: number) => ({ ...base, t, action: "START" });
    const letter = (t: number, ch: string, word: string) => ({
        ...base,
        t,
        action: "LETTER",
        char: ch,
        before: word,
        word,
        composition: word,
        request: "ForWord",
    });
    const chip = (t: number) => ({
        ...base,
        t,
        action: "CHIP",
        kind: "CORRECTION",
        slot: 1,
        label: "hola",
        before: "hol",
        word: "hol",
        composition: "hol",
        request: "ForWord",
        chips: [{ kind: "CORRECTION", slot: 1, label: "hola" }],
    });
    const commit = (t: number) => ({
        ...base,
        t,
        action: "COMMIT",
        kind: "replace",
        label: "hola",
        before: "hola",
        word: "hola",
        request: "ForNextWord",
    });
    const stop = (t: number) => ({ t, action: "STOP", reason: "field_end" });
    const hostReplace = (t: number) => ({
        t,
        action: "HOST",
        op: "chip_apply",
        ok: true,
        failed: [],
        decision: "Replace",
        delete_count: 3,
    });
    const resultEvent = (t: number, requestId: number) => ({
        t,
        action: "RESULT",
        request: "ForWord",
        request_id: requestId,
        latency_ms: 5,
        outcome: "ok",
        word: "hol",
        composition: "hol",
        chips: [],
    });
    const textOf = (header: string, events: unknown[]) =>
        [header, ...events.map((event) => JSON.stringify(event))].join("\n");

    test("CHIP -> HOST chip_apply Replace -> COMMIT matches v1 CHIP -> COMMIT", () => {
        const v1Events = [
            start(0),
            letter(100, "h", "h"),
            letter(200, "o", "ho"),
            letter(300, "l", "hol"),
            chip(400),
            commit(500),
            stop(600),
        ];
        const v1 = extractEpisodes(parseTrace(textOf(HEADER_V1, v1Events)), WORD_CHARS);
        const v2Events = [
            start(0),
            letter(100, "h", "h"),
            letter(200, "o", "ho"),
            letter(300, "l", "hol"),
            chip(400),
            hostReplace(450),
            commit(500),
            stop(600),
        ];
        const v2 = extractEpisodes(parseTrace(textOf(HEADER_V2, v2Events)), WORD_CHARS);
        for (const extraction of [v1, v2]) {
            expect(extraction.episodes.length).toBe(1);
            const episode = extraction.episodes[0]!;
            expect(episode.completed).toBe(true);
            expect(episode.final).toBe("hola");
            expect(episode.typed).toBe("hol");
            expect(episode.letter_events).toBe(3);
            expect(episode.units.length).toBe(4);
            expect(episode.chip_taps.length).toBe(1);
            expect(episode.chip_taps[0]!.accepted).toBe(true);
            expect(episode.accepted_chip_kind).toBe("CORRECTION");
            expect(extraction.direct_commits).toBe(0);
            expect(extraction.harness_commits).toBe(0);
        }
        expect(v2.events_by_action.HOST).toBe(1);
        expect(v2.events_by_action.RESULT).toBeUndefined();
        expect(v1.events_by_action.HOST).toBeUndefined();
    });

    test("interleaved RESULT events keep the episode and ignore out-of-field metadata", () => {
        const events = [
            start(0),
            letter(100, "h", "h"),
            resultEvent(150, 1),
            letter(200, "o", "ho"),
            resultEvent(250, 2),
            letter(300, "l", "hol"),
            resultEvent(350, 3),
            chip(400),
            resultEvent(425, 4),
            hostReplace(450),
            resultEvent(475, 5),
            commit(500),
            resultEvent(550, 6),
            stop(600),
            // Metadata outside any field must not create episodes or drop text.
            resultEvent(700, 7),
        ];
        const extraction = extractEpisodes(parseTrace(textOf(HEADER_V2, events)), WORD_CHARS);
        expect(extraction.episodes.length).toBe(1);
        const episode = extraction.episodes[0]!;
        expect(episode.completed).toBe(true);
        expect(episode.final).toBe("hola");
        expect(episode.typed).toBe("hol");
        expect(episode.chip_taps.length).toBe(1);
        expect(episode.chip_taps[0]!.accepted).toBe(true);
        expect(extraction.events_by_action.RESULT).toBe(7);
    });

    test("HOST chip_apply Ignore without COMMIT stays unaccepted", () => {
        const events = [
            start(0),
            letter(100, "x", "x"),
            {
                ...base,
                t: 200,
                action: "CHIP",
                kind: "ADD_WORD",
                slot: 2,
                label: "yy",
                before: "x",
                word: "x",
                composition: "x",
                request: "ForWord",
            },
            {
                t: 250,
                action: "HOST",
                op: "chip_apply",
                ok: true,
                failed: [],
                decision: "Ignore",
                delete_count: 0,
            },
            stop(300),
        ];
        const extraction = extractEpisodes(parseTrace(textOf(HEADER_V2, events)), WORD_CHARS);
        expect(extraction.episodes.length).toBe(1);
        expect(extraction.episodes[0]!.completed).toBe(false);
        expect(extraction.episodes[0]!.chip_taps.length).toBe(1);
        expect(extraction.episodes[0]!.chip_taps[0]!.accepted).toBe(false);
        expect(extraction.episodes[0]!.accepted_chip_kind).toBeNull();
        expect(extraction.direct_commits).toBe(0);
        expect(extraction.harness_commits).toBe(0);
    });

    test("v2 recorded candidates come only from RESULT ok chips, never state snapshots", () => {
        const trap = [
            { kind: "PREFIX", slot: 0, label: "trampa0" },
            { kind: "PREFIX", slot: 1, label: "trampa1" },
            { kind: "PREFIX", slot: 2, label: "trampa2" },
        ];
        const real = [
            { kind: "CORRECTION", slot: 0, label: "otro" },
            { kind: "CORRECTION", slot: 1, label: "hola" },
            { kind: "CORRECTION", slot: 2, label: "tercero" },
        ];
        const events = [
            start(0),
            { ...letter(100, "h", "h"), chips: trap },
            { ...letter(200, "o", "ho"), chips: trap },
            { ...letter(300, "l", "hol"), chips: trap },
            {
                ...base,
                t: 340,
                action: "RESULT",
                request: "ForWord",
                request_id: 1,
                latency_ms: 5,
                outcome: "stale",
                word: "hol",
                composition: "hol",
                chips: trap,
            },
            {
                ...base,
                t: 380,
                action: "RESULT",
                request: "ForWord",
                request_id: 2,
                latency_ms: 5,
                outcome: "ok",
                word: "hol",
                composition: "hol",
                chips: real,
            },
            {
                ...base,
                t: 400,
                action: "RESULT",
                request: "ForWord",
                request_id: 3,
                latency_ms: 5,
                outcome: "cancelled",
                word: "hol",
                composition: "hol",
                chips: trap,
            },
            { ...chip(450), chips: trap },
            hostReplace(500),
            commit(550),
            stop(600),
        ];
        const extraction = extractEpisodes(parseTrace(textOf(HEADER_V2, events)), WORD_CHARS);
        expect(extraction.episodes.length).toBe(1);
        const episode = extraction.episodes[0]!;
        expect(episode.completed).toBe(true);
        expect(episode.final).toBe("hola");
        // Only the LETTER "hol" unit received the ok RESULT chips; stale and
        // cancelled RESULTs and LETTER/CHIP snapshots contribute nothing.
        const withChips = episode.units.filter((u) => u.chips.length > 0);
        expect(withChips.length).toBe(1);
        expect(withChips[0]!.source).toBe("LETTER");
        expect(withChips[0]!.prefix).toBe("hol");
        expect(withChips[0]!.chips.map((c) => c.label)).toEqual(["otro", "hola", "tercero"]);

        const recorded = evaluateMode(extraction, "recorded", null);
        expect(recorded.overall.words).toBe(1);
        expect(recorded.overall.top1_reached_words).toBe(1);
        expect(recorded.overall.top3_reached_words).toBe(1);
        expect(recorded.overall.no_hit_words).toBe(0);
        // Reached at the 3-letter prefix of the unit that got the ok RESULT.
        expect(recorded.overall.mean_letters_top1_reached).toBe(3);
    });

    test("v2 ForNextWord RESULT attaches chips to the pending next-word context", () => {
        const trap = [
            { kind: "NEXT_WORD", slot: 2, label: "trampa" },
            { kind: "NEXT_WORD", slot: 0, label: "trampa2" },
            { kind: "NEXT_WORD", slot: 1, label: "trampa3" },
        ];
        const events = [
            start(0),
            {
                ...base,
                t: 10,
                action: "BOUNDARY",
                char: " ",
                kind: "space",
                prev1: "hola",
                request: "ForNextWord",
                chips: trap,
            },
            {
                ...base,
                t: 30,
                action: "RESULT",
                request: "ForNextWord",
                request_id: 1,
                latency_ms: 5,
                outcome: "ok",
                prev1: "hola",
                chips: [{ kind: "NEXT_WORD", slot: 2, label: "que" }],
            },
            letter(100, "q", "q"),
            letter(150, "u", "qu"),
            letter(200, "e", "que"),
            {
                ...base,
                t: 250,
                action: "BOUNDARY",
                char: " ",
                kind: "space",
                before: "que ",
                prev1: "que",
                request: "ForNextWord",
            },
            stop(300),
        ];
        const extraction = extractEpisodes(parseTrace(textOf(HEADER_V2, events)), WORD_CHARS);
        expect(extraction.episodes.length).toBe(1);
        const episode = extraction.episodes[0]!;
        expect(episode.completed).toBe(true);
        expect(episode.final).toBe("que");
        const zero = episode.units.find((u) => u.letters === 0 && u.request === "ForNextWord");
        expect(zero).toBeDefined();
        expect(zero!.chips.map((c) => c.label)).toEqual(["que"]);
        for (const unit of episode.units.filter((u) => u.source === "LETTER")) {
            expect(unit.chips.length).toBe(0);
        }
        const recorded = evaluateMode(extraction, "recorded", null);
        expect(recorded.overall.words).toBe(1);
        expect(recorded.overall.top1_reached_words).toBe(1);
        expect(recorded.overall.top3_reached_words).toBe(1);
        expect(recorded.overall.mean_letters_top1_reached).toBe(0);
    });

    test("replay CLI on v2 fixture reports real trace_format and non-zero words", () => {
        withTempDir((dir) => {
            const outV2 = join(dir, "v2");
            const runV2 = runScript(REPLAY_CLI, [
                "--traces",
                V2_FIXTURE,
                "--pack",
                join(ROOT, "packs/es"),
                "--out",
                outV2,
                "--recorded",
            ]);
            expect(runV2.code).toBe(0);
            const metricsV2 = JSON.parse(readFileSync(join(outV2, "metrics.json"), "utf8"));
            expect(metricsV2.trace_format).toBe(TRACE_FORMAT_V2);
            expect(metricsV2.trace.header.format).toBe(TRACE_FORMAT_V2);
            expect(metricsV2.evaluation.recorded.overall.words).toBeGreaterThan(0);
            expect(metricsV2.chips.accepted).toBeGreaterThan(0);

            const outV1 = join(dir, "v1");
            const runV1 = runScript(REPLAY_CLI, [
                "--traces",
                V1_FIXTURE,
                "--pack",
                join(ROOT, "packs/es"),
                "--out",
                outV1,
                "--recorded",
            ]);
            expect(runV1.code).toBe(0);
            const metricsV1 = JSON.parse(readFileSync(join(outV1, "metrics.json"), "utf8"));
            expect(metricsV1.trace_format).toBe(TRACE_FORMAT_V1);
            expect(metricsV1.evaluation.recorded.overall.words).toBe(12);
        });
    });

    test("replay CLI rejects --user-words and --chips-out with --recorded", () => {
        withTempDir((dir) => {
            for (const flag of ["--user-words", "--chips-out"]) {
                const res = runScript(REPLAY_CLI, [
                    "--traces",
                    V1_FIXTURE,
                    "--pack",
                    join(ROOT, "packs/es"),
                    "--out",
                    join(dir, "out"),
                    "--recorded",
                    flag,
                    join(dir, "arg"),
                ]);
                expect(res.code).toBe(1);
                expect(res.stderr).toContain("require replay mode");
            }
        });
    });

    test("chipOriginOf maps the C ABI origin codes to trace origins", () => {
        expect(chipOriginOf("p")).toBe("pack");
        expect(chipOriginOf("u")).toBe("user");
        expect(chipOriginOf("l")).toBe("learned");
    });
});
