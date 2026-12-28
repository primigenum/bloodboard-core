// Offline, privacy-safe analyzer CLI for `bloodboard-traces-v1`/`v2` traces.
//
// Usage (from teclado_blood_core/):
//   bun scripts/analyze_traces.ts --traces <file.jsonl> --out <dir> \
//     [--format auto|v1|v2] [--json]
//
// Writes `summary.json` and `report.md` (counters, percentiles and enums only)
// under --out (created if missing) and, with --json, prints the same summary
// JSON on stdout. Raw trace text is never written to files, stdout or stderr.

import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
    ANALYZE_FORMATS,
    AnalyzeError,
    analyzeTraceText,
    renderReport,
    type AnalyzeFormat,
} from "./analyze_traces_lib";

class CliError extends Error {}

function fail(message: string): never {
    throw new CliError(message);
}

interface Options {
    traces: string;
    outDir: string;
    format: AnalyzeFormat;
    json: boolean;
}

function parseArgs(): Options {
    const args = Bun.argv.slice(2);
    const values: Record<string, string> = {};
    const allowed = new Set(["traces", "out", "format"]);
    let json = false;
    for (let i = 0; i < args.length; i++) {
        const key = args[i]!;
        if (!key.startsWith("--")) fail(`unexpected argument: ${key}`);
        const name = key.slice(2);
        if (name === "json") {
            json = true;
            continue;
        }
        if (!allowed.has(name)) fail(`unknown option: ${key}`);
        const value = args[i + 1];
        if (value === undefined || value.startsWith("--")) fail(`missing value for ${key}`);
        values[name] = value;
        i += 1;
    }
    for (const required of ["traces", "out"]) {
        if (!values[required]) fail(`missing --${required}`);
    }
    const format = (values.format ?? "auto") as AnalyzeFormat;
    if (!ANALYZE_FORMATS.includes(format)) fail(`unsupported --format: ${format} (expected auto, v1 or v2)`);
    return {
        traces: values.traces!,
        outDir: values.out!,
        format,
        json,
    };
}

function main(): void {
    const opts = parseArgs();
    const tracesAbs = resolve(opts.traces);
    if (!existsSync(tracesAbs) || !statSync(tracesAbs).isFile()) fail(`missing trace file: ${opts.traces}`);
    const text = readFileSync(tracesAbs, "utf8");
    const summary = analyzeTraceText(text, opts.format);
    const outDir = resolve(opts.outDir);
    mkdirSync(outDir, { recursive: true });
    const summaryJson = JSON.stringify(summary, null, 2) + "\n";
    writeFileSync(join(outDir, "summary.json"), summaryJson, "utf8");
    writeFileSync(join(outDir, "report.md"), renderReport(summary), "utf8");
    if (opts.json) {
        process.stdout.write(summaryJson);
    } else {
        console.log(
            `analyze_traces: format=${summary.trace.format} events=${summary.trace.events} segments=${summary.segments.total} results=${summary.results.total} host=${summary.host.events} chips=${summary.chips.events}`,
        );
        console.log(`output: ${join(outDir, "summary.json")}`);
    }
}

try {
    main();
} catch (error) {
    // Only whitelisted format names, option names and paths reach this message;
    // parser errors never echo raw trace content.
    const message = error instanceof Error ? error.message : "unexpected error";
    if (error instanceof CliError || error instanceof AnalyzeError) {
        console.error(`analyze_traces: ${message}`);
    } else if (error instanceof Error && error.name === "TraceError") {
        console.error(`analyze_traces: invalid trace (${message})`);
    } else {
        console.error(`analyze_traces: ${message}`);
    }
    process.exit(1);
}
