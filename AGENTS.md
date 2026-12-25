# AGENTS.md - teclado_blood_core (BloodBoard core)

## Context

Generic, data-driven prediction engine written in Blood plus the Spanish, English
and Russian packs for the BloodBoard Android keyboard. The app that consumes it is
`primigenum/bloodboard` (Kotlin/Java IME, no AndroidX/Compose, no network
permission). The engine exposes the C ABI in `PACK_FORMAT.md`; the app ships a
prebuilt `libteclado_blood.so` and loads pack directories from its private storage.
The engine has no language rules compiled in: everything comes from the pack.

Engine package: `teclado_blood_core` 0.1.0 (`package.blood`). Packs: ES 0.2.2,
EN 0.1.0, RU 0.1.0. Catalog: `catalog.json` (must stay identical to the app's
`app/src/main/assets/catalog.json`).

## Structure

- `src/{rules,pack,engine,cabi}.blood`: engine sources; `src/*_tests.blood`: Blood tests.
- `packs/{es,en,ru}/`: `manifest.json` (inventory with size + SHA-256 per payload),
  `rules.json`, `lexicon.txt`, `ngrams.txt`.
- `scripts/validate_packs.ts`: Bun-only validator (manifests, payloads, catalog, zips).
- `scripts/build_pack_data.ts`: deterministic Tatoeba + curated pack builder.
- `scripts/<lang>_curated_{lexicon,ngrams}.txt`: curated snapshots used by the builder.
- `eval/`: `run_eval.blood`, `report.md`, `latency_bench.c`, `latency_report.md`.
- `PACK_FORMAT.md`: format specification, limits, C ABI, build commands, provenance.
- `LICENSE`, `NOTICE`, `licenses/Tatoeba-CC-BY-2.0-FR.txt`.

## Commands

From this directory:

```sh
bun scripts/validate_packs.ts                       # manifests, payload hashes, catalog
bun scripts/validate_packs.ts --zips build/packs     # also verify downloaded release zips
```

Blood toolchain (not public; 0.0.21 at the time of measuring) is required for
compilation, tests and evals; CI only runs the Bun validation above:

```sh
blood --db <tmp-db> load .
blood --db <tmp-db> check
blood --db <tmp-db> test teclado_blood_core --frozen
blood --db <tmp-db> lint teclado_blood_core
blood --db <tmp-db> run teclado_blood_core_eval.main
```

Build the shared library and header as documented in `PACK_FORMAT.md`; arm64
builds set `ANDROID_NDK_HOME` to an Android NDK r28c install. Regenerating packs
needs the Tatoeba exports (CC BY 2.0 FR), which are not in the repo:

```sh
bun scripts/build_pack_data.ts es <spa_sentences.tsv> packs/es
```

Release zips are published as assets of `primigenum/bloodboard` (ES under tag
`v0.2.2`; EN and RU under tag `v0.1.0`) because the catalog URLs are embedded in
the app. Do not move files between those tags.

## Rules

- Do not change pack payloads, hashes or `catalog.json` without rebuilding the app
  catalog as well; pack files are versioned data, not editable text. Never edit
  `lexicon.txt`, `ngrams.txt`, `rules.json` or `manifest.json` by hand.
- Keep `catalog.json` byte-identical between this repo and the app repo; its URLs
  must be `https://github.com/primigenum/bloodboard/releases/download/v<version>/<id>-<version>.zip`.
- Limits from `PACK_FORMAT.md`: 64 KiB manifest, 2 MiB per payload file, 4 MiB
  total, four root entries in the zip (no nested locale directory). The app
  rejects anything that does not match the catalog size/SHA-256.
- Validation must stay Bun-only for CI (`scripts/validate_packs.ts`); do not add
  npm dependencies, Python or shell-only steps.
- Code comments in English, explaining why/invariants, not task history. No
  secrets, keystores or absolute local paths hardcoded in docs or scripts; use
  placeholders.
- License: MIT-0 for original code; Tatoeba-derived data keeps CC BY 2.0 FR
  attribution in `NOTICE` and `licenses/`. Keep the attribution texts intact.
- Changes to the C ABI or pack format are breaking for the app: update
  `PACK_FORMAT.md` and coordinate with the app repo; do not change the ABI inside
  a pack-only release.
- Blood is a separate project (Anomaly, MIT); BloodBoard is not official. Do not
  claim affiliation or copy data from Claviatura.
