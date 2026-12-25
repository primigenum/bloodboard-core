# teclado_blood_core (BloodBoard core)

Generic, data-driven prediction engine written in [Blood](https://blood-lang.org) for
the [BloodBoard](https://github.com/primigenum/bloodboard) Android keyboard, plus the
Spanish, English and Russian dictionary packs it loads.

- App repository (APK, installer guide, releases): `https://github.com/primigenum/bloodboard`
- This repository: `https://github.com/primigenum/bloodboard-core`

The engine has no language-specific rules compiled in: diacritics, case folding,
edit costs, suggestion limits and next-word tables all come from the pack directory
passed at load time. The C ABI (`teclado_blood.h`) is consumed by the app through
`libteclado_blood.so` and `libblood_jni.so`.

## Contents

| Path | Description |
|---|---|
| `package.blood` | Blood package definition (`teclado_blood_core` 0.1.0) |
| `src/` | Engine sources and tests (`rules`, `pack`, `engine`, `cabi` + `*_tests.blood`) |
| `packs/{es,en,ru}/` | Pack sources: `manifest.json`, `rules.json`, `lexicon.txt`, `ngrams.txt` |
| `scripts/` | `build_pack_data.ts`, curated snapshots and `validate_packs.ts` |
| `eval/` | Evaluation runner, report and host latency benchmark (source + reports) |
| `catalog.json` | Pack catalog embedded in the app (same file as the app's `catalog.json`) |
| `PACK_FORMAT.md` | Pack format, validation limits, C ABI, build and provenance |
| `LICENSE`, `NOTICE`, `licenses/` | MIT-0 license, third-party attributions and full license texts |

## Releases and pack assets

Pack archives and checksums are published as assets of `primigenum/bloodboard`
releases, because the catalog URLs embedded in the APK point to those tags:

- `v0.1.0`: APK, `en-0.1.0.zip`, `ru-0.1.0.zip`, `catalog.json`, `SHA256SUMS`
- `v0.2.1`: historical `es-0.2.1.zip`, `catalog.json`, `SHA256SUMS`
- `v0.2.2`: `es-0.2.2.zip`, `catalog.json`, `SHA256SUMS` (asset upload pending approval)

| Pack | Version | Bytes | SHA-256 | URL |
|---|---|---|---|---|
| `es` | 0.2.2 | 253027 | `54d4d16c769fd51f9895afe5a84631fa275f7042002494622bf887f271b820ee` | `https://github.com/primigenum/bloodboard/releases/download/v0.2.2/es-0.2.2.zip` |
| `en` | 0.1.0 | 273436 | `725286ad8c5e495677e8bd31fc8c79a66e3b5ed9f8b6178726c7f4f1de9fe1bb` | `https://github.com/primigenum/bloodboard/releases/download/v0.1.0/en-0.1.0.zip` |
| `ru` | 0.1.0 | 307024 | `ba2edc857c2357dc29684c4929e5390a5e0c701a25c58f587ec1526702007746` | `https://github.com/primigenum/bloodboard/releases/download/v0.1.0/ru-0.1.0.zip` |

Each zip contains exactly the four root entries `manifest.json`, `rules.json`,
`lexicon.txt` and `ngrams.txt`. The payload limits are 2 MiB per file and 4 MiB
total (`PACK_FORMAT.md`). Installation in the app is done from the phone's file
picker (SAF); the app verifies size and SHA-256 against its embedded `catalog.json`
before installing. The app has no network permission; see the app README for
installation steps.

## Validate with Bun

[`scripts/validate_packs.ts`](scripts/validate_packs.ts) needs only Bun (1.5.0, no
other tools) and no Blood toolchain:

```sh
bun scripts/validate_packs.ts
# ok es 0.2.2: 3 payload files, manifest and catalog match
# ok en 0.1.0: 3 payload files, manifest and catalog match
# ok ru 0.1.0: 3 payload files, manifest and catalog match
# validate_packs: 3 packs ok
```

It checks `catalog.json` (schema, ids, versions, layouts, licenses, expected
download URLs, sizes, SHA-256), each `packs/<id>/manifest.json`, every payload's
byte size and SHA-256, the required files and limits, and that `packs/` matches the
catalog ids.

To also verify published archives, download the three zips into a directory and
pass it with `--zips`:

```sh
mkdir -p build/packs
curl -fL -o build/packs/es-0.2.2.zip https://github.com/primigenum/bloodboard/releases/download/v0.2.2/es-0.2.2.zip
curl -fL -o build/packs/en-0.1.0.zip https://github.com/primigenum/bloodboard/releases/download/v0.1.0/en-0.1.0.zip
curl -fL -o build/packs/ru-0.1.0.zip https://github.com/primigenum/bloodboard/releases/download/v0.1.0/ru-0.1.0.zip
bun scripts/validate_packs.ts --zips build/packs
# ... , zip ok 253027 B / 273436 B / 307024 B
```

The `--zips` mode adds the archive size and SHA-256 against the catalog, the exact
four root entries, and that the embedded `manifest.json` and payloads match the
repository pack (it reads the zip with a small built-in parser plus
`node:zlib`). CI (`.github/workflows/ci.yml`) runs both modes; when a release asset
is not published yet the download step prints a warning and skips only that mode.

## Evaluation and latency

Measured 2026-12-25 with the Blood 0.0.21 toolchain:

- Blood gates: `load`, `check`, tests **37/37** and `lint` 0.
- Eval: **212/212** cases (ES 109/109, EN 55/55, RU 48/48), exit code 0.
- Host latency (x86_64, not an Android device): worst p95 **1.406 ms** in RU
  (`suggest want=1 приветт m2`, 1405.80 us); new `suggest_ex` worst p95 0.774 ms
  (`holamundo`, 773.89 us). Not measured on an arm64 phone.
- Packs: ES 25509 words / 30075 n-grams; EN 26207 / 30049; RU 26152 / 30043.

Reproduce the evaluation from this directory with a temporary Blood store:

```sh
blood --db /tmp/bloodboard-eval/db load .
blood --db /tmp/bloodboard-eval/db check
blood --db /tmp/bloodboard-eval/db run teclado_blood_core_eval.main
```

Full details and methodology: [`eval/report.md`](eval/report.md) and
[`eval/latency_report.md`](eval/latency_report.md). The evaluation dataset was
authored for BloodBoard; it is not borrowed from Claviatura.

## Build (needs the Blood toolchain)

The complete pack format, C ABI, build commands and artifact hashes are in
[`PACK_FORMAT.md`](PACK_FORMAT.md). The Blood language toolchain (`blood`, 0.0.21
at the time of measuring) is not publicly distributed, so this repository's CI
does not compile the core. Build outputs are not committed; the app repository
ships the prebuilt `libteclado_blood.so` (arm64-v8a) used by the APK.

Reference artifacts measured 2026-12-25:

- Android arm64 `build/libteclado_blood.so` (Blood 0.0.21, `#ecd70744`): 421952
  bytes, SHA-256 `125c11b8b203a922e221351bcc28d62fc173434228a4c11771cb8b40ec25bd6f`.
- Generated header `build/teclado_blood.h`: 2575 bytes, SHA-256
  `58cda49b792e500b937ecdc3ba25a340791f7e539d67688693a629d3899e9ed1` (also
  vendored in the app at `jni/teclado_blood.h`; the new
  `teclado_blood_suggest_ex` export is included).

With the toolchain installed:

```sh
blood --db <tmp-db> load .
blood --db <tmp-db> check
blood --db <tmp-db> test teclado_blood_core --frozen
blood --db <tmp-db> lint teclado_blood_core
```

## Regenerating pack data

`scripts/build_pack_data.ts` is deterministic and pure Bun. It mines word
frequencies and n-grams from the Tatoeba sentence export for a language and
merges them with the curated snapshots in `scripts/<lang>_curated_{lexicon,ngrams}.txt`,
starting from the existing `packs/<lang>/rules.json`:

```sh
bun scripts/build_pack_data.ts es spa_sentences.tsv packs/es
bun scripts/build_pack_data.ts en eng_sentences.tsv packs/en
bun scripts/build_pack_data.ts ru rus_sentences.tsv packs/ru
```

The Tatoeba exports (`spa_sentences.tsv.bz2`, `eng_sentences.tsv.bz2`,
`rus_sentences.tsv.bz2`, CC BY 2.0 FR) are not included in this repository; fetch
them from `https://downloads.tatoeba.org/exports/per_language/<lang>/` (see
`NOTICE` and `licenses/Tatoeba-CC-BY-2.0-FR.txt`). Without those inputs the
committed `packs/` contents remain the reference; do not edit payload files by
hand. The ES rules must keep `ñ` distinct from `n` in `fold` (`prefix_fold` maps
`ñ->n` only for prefix matching); the builder fails if that guard is violated.
The zip-building step used the same `manifest.json` inventory (exact size/SHA-256
per payload) and produced the release zips listed above; rebuilding the zips
requires only the four pack files (with `zip -X` from inside `packs/<id>/`,
preserving the four root entries; the archive is byte-identical when rebuilt from
the same files and mtimes).

## Licenses and provenance

- Original engine source, tests, evaluation harness and scripts: **MIT No
  Attribution (MIT-0)**, see `LICENSE`.
- Pack lexicons and n-grams: derived from Tatoeba exports (CC BY 2.0 FR) merged
  with BloodBoard curated data; attribution and modification notes in `NOTICE`
  and `licenses/Tatoeba-CC-BY-2.0-FR.txt`.
- Blood is a separate project (Anomaly, MIT); BloodBoard is not official and has
  no affiliation or endorsement. Fonts (OFL 1.1) live in the app repository.
- `PACK_FORMAT.md` documents data provenance and limits; no data was copied from
  Claviatura or other keyboard projects.
