// Validates BloodBoard dictionary packs and catalog consistency with Bun only.
//
// Usage (from teclado_blood_core/):
//   bun scripts/validate_packs.ts
//   bun scripts/validate_packs.ts --zips <dir>   # also verify <id>-<version>.zip files
//
// Without --zips it checks packs/<id>/manifest.json against the payload files
// (size and SHA-256), the required file inventory and catalog.json entries. With
// --zips it also checks each release archive: its byte size and SHA-256 against
// the catalog, that it contains exactly the four root entries, and that the
// embedded manifest and payloads match the repository pack.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";

const REQUIRED_FILES = ["rules.json", "lexicon.txt", "ngrams.txt"] as const;
const ALLOWED_ZIP_NAMES = new Set(["manifest.json", ...REQUIRED_FILES]);
const MAX_MANIFEST_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const SHA256_RE = /^[0-9a-f]{64}$/;
const ID_RE = /^[a-z]{2,8}$/;

class ValidationError extends Error {}

function fail(message: string): never {
    throw new ValidationError(message);
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

function sha256(bytes: Uint8Array): string {
    return new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

function readJson(path: string, label: string): Record<string, unknown> {
    let parsed: unknown;
    try {
        parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch (error) {
        fail(`${label}: invalid JSON (${error instanceof Error ? error.message : error})`);
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        fail(`${label}: expected a JSON object`);
    }
    return parsed as Record<string, unknown>;
}

interface ManifestFile {
    path: string;
    size: number;
    sha256: string;
}

interface PackEntry {
    id: string;
    version: string;
    layout: string;
    license: string;
    source: string;
    attribution: string;
    url: string;
    size: number;
    sha256: string;
}

function validateEntryPath(path: unknown, label: string): string {
    if (!isNonEmptyString(path)) fail(`${label}: path must be a non-empty string`);
    if (path === "." || path === ".." || path === "manifest.json") fail(`${label}: invalid path ${path}`);
    if (path.includes("/") || path.includes("\\") || path.includes("\0")) fail(`${label}: path must be a single filename: ${path}`);
    return path;
}

function validateEntrySha(value: unknown, label: string): string {
    if (typeof value !== "string" || !SHA256_RE.test(value)) fail(`${label}: sha256 must be 64 lowercase hex characters`);
    return value;
}

function validateEntrySize(value: unknown, label: string): number {
    if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) fail(`${label}: size must be a positive integer`);
    return value;
}

function parseCatalog(root: string): PackEntry[] {
    const catalog = readJson(join(root, "catalog.json"), "catalog.json");
    if (catalog.schema_version !== 1) fail("catalog.json: schema_version must be 1");
    if (!Array.isArray(catalog.packs) || catalog.packs.length === 0) fail("catalog.json: packs must be a non-empty list");
    const entries: PackEntry[] = [];
    const seen = new Set<string>();
    for (const raw of catalog.packs) {
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) fail("catalog.json: pack entry must be an object");
        const item = raw as Record<string, unknown>;
        const id = isNonEmptyString(item.id) && ID_RE.test(item.id) ? item.id : fail("catalog.json: invalid pack id");
        if (seen.has(id)) fail(`catalog.json: duplicate pack id ${id}`);
        seen.add(id);
        for (const field of ["name", "version", "layout", "license", "source", "attribution"] as const) {
            if (!isNonEmptyString(item[field])) fail(`catalog.json ${id}: missing field ${field}`);
        }
        const version = item.version as string;
        const size = validateEntrySize(item.size, `catalog.json ${id}`);
        const sha = validateEntrySha(item.sha256, `catalog.json ${id}`);
        for (const field of ["url", "page"] as const) {
            const value = item[field];
            if (!isNonEmptyString(value) || !value.startsWith("https://")) {
                fail(`catalog.json ${id}: ${field} must be an https URL`);
            }
        }
        const expectedUrl =
            `https://github.com/primigenum/bloodboard/releases/download/v${version}/${id}-${version}.zip`;
        if (item.url !== expectedUrl) fail(`catalog.json ${id}: url must be ${expectedUrl}`);
        entries.push({
            id,
            version,
            layout: item.layout as string,
            license: item.license as string,
            source: item.source as string,
            attribution: item.attribution as string,
            url: item.url as string,
            size,
            sha256: sha,
        });
    }
    return entries;
}

function validateManifest(
    root: string,
    entry: PackEntry,
): { manifestBytes: Uint8Array; files: Map<string, ManifestFile> } {
    const packDir = join(root, "packs", entry.id);
    const manifestPath = join(packDir, "manifest.json");
    if (!existsSync(manifestPath)) fail(`${entry.id}: missing packs/${entry.id}/manifest.json`);
    const manifestBytes = readFileSync(manifestPath);
    if (manifestBytes.length > MAX_MANIFEST_BYTES) fail(`${entry.id}: manifest.json exceeds 64 KiB`);
    const manifest = readJson(manifestPath, `packs/${entry.id}/manifest.json`);
    if (manifest.schema_version !== 1) fail(`${entry.id}: manifest schema_version must be 1`);
    for (const field of ["id", "version", "layout", "license", "source", "attribution"] as const) {
        if (!isNonEmptyString(manifest[field])) fail(`${entry.id}: manifest missing field ${field}`);
    }
    if (manifest.id !== entry.id) fail(`${entry.id}: manifest id ${String(manifest.id)} does not match catalog`);
    if (manifest.version !== entry.version) fail(`${entry.id}: manifest version ${String(manifest.version)} does not match catalog`);
    if (manifest.layout !== entry.layout) fail(`${entry.id}: manifest layout ${String(manifest.layout)} does not match catalog`);
    if (manifest.license !== entry.license) fail(`${entry.id}: manifest license does not match catalog`);
    if (manifest.source !== entry.source) fail(`${entry.id}: manifest source does not match catalog`);
    if (manifest.attribution !== entry.attribution) fail(`${entry.id}: manifest attribution does not match catalog`);
    if (!Array.isArray(manifest.files) || manifest.files.length === 0) fail(`${entry.id}: manifest files must be a non-empty list`);

    const files = new Map<string, ManifestFile>();
    let total = 0;
    for (const raw of manifest.files) {
        if (raw === null || typeof raw !== "object" || Array.isArray(raw)) fail(`${entry.id}: file entry must be an object`);
        const item = raw as Record<string, unknown>;
        const path = validateEntryPath(item.path, `${entry.id} manifest`);
        if (files.has(path)) fail(`${entry.id}: duplicate manifest path ${path}`);
        const size = validateEntrySize(item.size, `${entry.id} ${path}`);
        if (size > MAX_FILE_BYTES) fail(`${entry.id}: ${path} exceeds 2 MiB`);
        const digest = validateEntrySha(item.sha256, `${entry.id} ${path}`);
        total += size;
        files.set(path, { path, size, sha256: digest });
    }
    for (const required of REQUIRED_FILES) {
        if (!files.has(required)) fail(`${entry.id}: manifest files missing ${required}`);
    }
    if (total > MAX_TOTAL_BYTES) fail(`${entry.id}: declared payload exceeds 4 MiB`);

    for (const file of files.values()) {
        const path = join(packDir, file.path);
        if (!existsSync(path) || !statSync(path).isFile()) fail(`${entry.id}: missing payload packs/${entry.id}/${file.path}`);
        const bytes = readFileSync(path);
        if (bytes.length !== file.size) fail(`${entry.id}: ${file.path} size ${bytes.length} != manifest ${file.size}`);
        const digest = sha256(bytes);
        if (digest !== file.sha256) fail(`${entry.id}: ${file.path} sha256 ${digest} != manifest ${file.sha256}`);
        if (file.path === "rules.json") {
            try {
                JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
            } catch (error) {
                fail(`${entry.id}: rules.json is not valid UTF-8 JSON (${error instanceof Error ? error.message : error})`);
            }
        }
    }
    return { manifestBytes, files };
}

interface ZipEntry {
    name: string;
    data: Uint8Array;
}

function readZip(bytes: Uint8Array, label: string): ZipEntry[] {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const minimumEocd = Math.max(0, bytes.length - 65557);
    let eocd = -1;
    for (let i = bytes.length - 22; i >= minimumEocd; i--) {
        if (view.getUint32(i, true) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) fail(`${label}: not a zip archive (missing end of central directory)`);
    const disk = view.getUint16(eocd + 4, true);
    const cdDisk = view.getUint16(eocd + 6, true);
    const diskEntries = view.getUint16(eocd + 8, true);
    const count = view.getUint16(eocd + 10, true);
    const cdSize = view.getUint32(eocd + 12, true);
    const cdOffset = view.getUint32(eocd + 16, true);
    if (disk !== 0 || cdDisk !== 0 || diskEntries !== count) fail(`${label}: multi-disk zip archives are not supported`);
    if (cdOffset + cdSize > bytes.length) fail(`${label}: central directory out of range`);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    const entries: ZipEntry[] = [];
    const names = new Set<string>();
    let cursor = cdOffset;
    for (let n = 0; n < count; n++) {
        if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== 0x02014b50) {
            fail(`${label}: invalid central directory entry ${n}`);
        }
        const method = view.getUint16(cursor + 10, true);
        const compressedSize = view.getUint32(cursor + 20, true);
        const uncompressedSize = view.getUint32(cursor + 24, true);
        const nameLength = view.getUint16(cursor + 28, true);
        const extraLength = view.getUint16(cursor + 30, true);
        const commentLength = view.getUint16(cursor + 32, true);
        const localOffset = view.getUint32(cursor + 42, true);
        const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLength));
        cursor += 46 + nameLength + extraLength + commentLength;
        if (names.has(name)) fail(`${label}: duplicate zip entry ${name}`);
        names.add(name);
        if (!ALLOWED_ZIP_NAMES.has(name)) fail(`${label}: unexpected zip entry ${name}`);
        if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
            fail(`${label}: invalid local header for ${name}`);
        }
        const localNameLength = view.getUint16(localOffset + 26, true);
        const localExtraLength = view.getUint16(localOffset + 28, true);
        const localName = decoder.decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLength));
        if (localName !== name) fail(`${label}: local header name ${localName} != central ${name}`);
        const dataStart = localOffset + 30 + localNameLength + localExtraLength;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > bytes.length) fail(`${label}: entry ${name} out of range`);
        const compressed = bytes.subarray(dataStart, dataEnd);
        let data: Uint8Array;
        if (method === 0) {
            data = compressed;
        } else if (method === 8) {
            data = new Uint8Array(inflateRawSync(compressed));
        } else {
            fail(`${label}: unsupported compression method ${method} for ${name}`);
        }
        if (data.length !== uncompressedSize) fail(`${label}: entry ${name} size ${data.length} != ${uncompressedSize}`);
        entries.push({ name, data });
    }
    for (const required of ALLOWED_ZIP_NAMES) {
        if (!names.has(required)) fail(`${label}: missing zip entry ${required}`);
    }
    return entries;
}

function validateZip(
    zipsDir: string,
    entry: PackEntry,
    manifestBytes: Uint8Array,
    files: Map<string, ManifestFile>,
): number {
    const zipPath = join(zipsDir, `${entry.id}-${entry.version}.zip`);
    if (!existsSync(zipPath)) fail(`${entry.id}: missing zip ${zipPath}`);
    const bytes = readFileSync(zipPath);
    if (bytes.length !== entry.size) fail(`${entry.id}: zip size ${bytes.length} != catalog ${entry.size}`);
    const digest = sha256(bytes);
    if (digest !== entry.sha256) fail(`${entry.id}: zip sha256 ${digest} != catalog ${entry.sha256}`);
    const entries = new Map(readZip(bytes, `${entry.id} zip`).map((item) => [item.name, item.data]));
    for (const item of entries) {
        const [name, data] = item;
        if (name === "manifest.json") {
            if (sha256(data) !== sha256(manifestBytes)) fail(`${entry.id}: zip manifest.json differs from packs/${entry.id}/manifest.json`);
            continue;
        }
        const declared = files.get(name);
        if (!declared) fail(`${entry.id}: zip entry ${name} not in manifest`);
        if (data.length !== declared.size) fail(`${entry.id}: zip ${name} size ${data.length} != manifest ${declared.size}`);
        const entryDigest = sha256(data);
        if (entryDigest !== declared.sha256) fail(`${entry.id}: zip ${name} sha256 ${entryDigest} != manifest ${declared.sha256}`);
    }
    return bytes.length;
}

function main(): void {
    let zipsDir: string | null = null;
    const args = Bun.argv.slice(2);
    for (let i = 0; i < args.length; i++) {
        if (args[i] === "--zips") {
            const value = args[++i];
            if (!value) fail("--zips requires a directory");
            zipsDir = resolve(value);
        } else {
            fail(`unknown argument: ${args[i]}`);
        }
    }
    const root = join(import.meta.dir, "..");
    const catalog = parseCatalog(root);
    const packDirs = readdirSync(join(root, "packs"), { withFileTypes: true })
        .filter((item) => item.isDirectory())
        .map((item) => item.name)
        .sort();
    const catalogIds = catalog.map((entry) => entry.id).sort();
    if (packDirs.join(",") !== catalogIds.join(",")) {
        fail(`packs/ directories (${packDirs.join(", ")}) do not match catalog ids (${catalogIds.join(", ")})`);
    }
    for (const entry of catalog) {
        const { manifestBytes, files } = validateManifest(root, entry);
        let zipNote = "";
        if (zipsDir) {
            const bytes = validateZip(zipsDir, entry, manifestBytes, files);
            zipNote = `, zip ok ${bytes} B`;
        }
        console.log(`ok ${entry.id} ${entry.version}: ${files.size} payload files, manifest and catalog match${zipNote}`);
    }
    console.log(`validate_packs: ${catalog.length} packs ok`);
}

try {
    main();
} catch (error) {
    console.error(`validate_packs: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
}
