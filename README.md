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
| `scripts/` | `validate_packs.ts`, `build_pack_data.ts`, curated snapshots and offline next-word/reranker scripts |
| `eval/` | Evaluation runner, report and host latency benchmark (source + reports) |
| `catalog.json` | Pack catalog embedded in the app (same file as the app's `catalog.json`) |
| `PACK_FORMAT.md` | Pack format, validation limits, C ABI, build and provenance |
| `LICENSE`, `NOTICE`, `licenses/` | MIT-0 license, third-party attributions and full license texts |

## Releases and pack assets

Pack archives and checksums are distributed as assets of `primigenum/bloodboard`
releases once approved, because the catalog URLs embedded in the APK point to
those tags:

- `v0.1.0`: app APK `bloodboard-0.1.16-blood.apk`, `en-0.1.0.zip`, `ru-0.1.0.zip`,
  `catalog.json`, `SHA256SUMS` (not yet published; upload pending approval)
- `v0.2.1`: historical `es-0.2.1.zip`, `catalog.json`, `SHA256SUMS`
- `v0.2.2`: historical `es-0.2.2.zip`, `catalog.json`, `SHA256SUMS`
- `v0.2.3`: `es-0.2.3.zip`, `catalog.json`, `SHA256SUMS` (not yet published; upload
  pending approval)

The `v0.1.0` assets (app APK `bloodboard-0.1.16-blood.apk`, `en-0.1.0.zip`,
`ru-0.1.0.zip`, `catalog.json`, `SHA256SUMS`) and the `v0.2.3` assets
(`es-0.2.3.zip`, `catalog.json`, `SHA256SUMS`) are pending publication; until then
their URLs return 404 and the files are delivered locally (in this repository,
`build/packs/es-0.2.3.zip`; the APK `bloodboard-0.1.16-blood.apk`, 1090657 bytes,
SHA-256 `e5a70d93988a24b2510420d528e1d4a43ce556c740ed788dc6608cec1fe0e208`, is
built and verified in the app repository evidence `tb-k14/apk/`).

| Pack | Version | Bytes | SHA-256 | URL |
|---|---|---|---|---|
| `es` | 0.2.3 | 727687 | `cd5b68bc183f13e5ec8e71d0996a380953de4f8883dbaf94707397902652504b` | `https://github.com/primigenum/bloodboard/releases/download/v0.2.3/es-0.2.3.zip` |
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
# ok es 0.2.3: 3 payload files, manifest and catalog match
# ok en 0.1.0: 3 payload files, manifest and catalog match
# ok ru 0.1.0: 3 payload files, manifest and catalog match
# validate_packs: 3 packs ok
```

It checks `catalog.json` (schema, ids, versions, layouts, licenses, expected
download URLs, sizes, SHA-256), each `packs/<id>/manifest.json`, every payload's
byte size and SHA-256, the required files and limits, and that `packs/` matches the
catalog ids.

To also verify the release archives (once published), download the three zips into a directory and
pass it with `--zips`:

```sh
mkdir -p build/packs
curl -fL -o build/packs/es-0.2.3.zip https://github.com/primigenum/bloodboard/releases/download/v0.2.3/es-0.2.3.zip
curl -fL -o build/packs/en-0.1.0.zip https://github.com/primigenum/bloodboard/releases/download/v0.1.0/en-0.1.0.zip
curl -fL -o build/packs/ru-0.1.0.zip https://github.com/primigenum/bloodboard/releases/download/v0.1.0/ru-0.1.0.zip
bun scripts/validate_packs.ts --zips build/packs
# ... , zip ok 727687 B / 273436 B / 307024 B
```

The `--zips` mode adds the archive size and SHA-256 against the catalog, the exact
four root entries, and that the embedded `manifest.json` and payloads match the
repository pack (it reads the zip with a small built-in parser plus
`node:zlib`). CI (`.github/workflows/ci.yml`) runs both modes; when a release asset
is not published yet the download step prints a warning and skips only that mode.

## Evaluation and latency

Measured 2026-12-26 with the Blood 0.0.21 toolchain and revalidated with the
current default 0.0.23 (same result: `load`/`check` ok, tests 55/55, `lint` 0,
eval 241/241, exit code 0):

- Blood gates: `load`, `check`, tests **55/55** (45 base + 10 new K14) and `lint` 0.
- Eval: **241/241** cases (ES 138/138 with `next_words` 18/18, `suggest_ex` 58/58
  and `suggest_ex_ctx` 13/13, EN 55/55, RU 48/48), exit code 0.
- K11a engine changes: `suggest_ex` `auto` requires a measured confidence
  margin (10x frequency, strong bigram context, or prefix agreement) and never
  moves an accent typed by the user; `S` splits restore lexicon accents/`ñ`
  (`buenosdias` -> `buenos días`).
- K12b engine changes: new `suggest_ex_ctx(word, prev1, prev2, ...)` and C
  export `teclado_blood_suggest_ex_ctx` add contextual `P` fusion (bigram and
  trigram continuations with raw accented surfaces, interpolated trigram/bigram/
  unigram score, top 10); `suggest_ex` remains unchanged (`t` after `que` ranks
  `te`, `tú`, ... and includes `tal`).
- K14a engine changes: per-engine opt-in user dictionary and local learning
  layers (`user_add`/`user_clear`, `learn`/`learn_clear`, `is_known`,
  `set_personalization`) and 6 new C exports (`teclado_blood_is_known`,
  `teclado_blood_user_add`, `teclado_blood_user_clear`, `teclado_blood_learn`,
  `teclado_blood_learn_clear`, `teclado_blood_set_personalization`). Limits:
  user lexicon 2000 words, 32 scalars / 128 bytes per word; learned table 10000
  rows, weight <= 1e12, delta 1..=1e6. Both layers are in memory, empty at
  start, independent, and ignored while personalization is disabled. See
  `PACK_FORMAT.md` (`Personal dictionary and local learning`).
- K12c pack ES 0.2.3: 135,081 n-grams (81 curated + 135,000 mined) with curated
  `hola` and `hola que` rows; `suggest_ex_ctx` `q` after `hola` ranks `qué`,
  `que` (`Q`: `QUÉ`, `QUE`), `t` after `hola que` ranks `tal`, and `next_words`
  after `hola` returns `qué`, `cómo`, `soy`, `mi`, `a` (`hola que` -> `tal`).
- Host latency snapshot (2026-12-26, x86_64, pre-K14 baseline host lib, not an
  Android device; not re-measured for K14): `suggest_ex_ctx` worst p95 **2.720 ms** (`t` with `prev1 =
  que`, `prev2 = hola`, 2720.14 us); `q` after `hola` p95 34.85 us; worst p95
  overall 2.720 ms (ES) and 2.323 ms in RU (`autocorrect приветт m2`). Not
  measured on an arm64 phone.
- Packs: ES 25509 words / 135081 n-grams; EN 26207 / 30049; RU 26152 / 30043.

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
[`PACK_FORMAT.md`](PACK_FORMAT.md). The Blood language toolchain (`blood`, current
default 0.0.23; the arm64 K14 prebuilt library below was produced with 0.0.21 and
the host one with 0.0.23) is not publicly distributed, so this repository's CI does
not compile the core. Build outputs are not committed; the app repository ships
the prebuilt `libteclado_blood.so` (arm64-v8a) used by the APK.

Reference artifacts measured 2026-12-26 (K14a; kept in the K14 evidence directory
`tb-k14/core/artifacts/`, not regenerated into this repository's `build/`):

- Android arm64 `libteclado_blood.so` (Blood 0.0.21, `#ecd70744`): 475936 bytes,
  SHA-256 `b3f9e2686f40d021ecf852df23b3c3b1974cfda3d64aba9a2f1ed4258a15465a`.
- Host x86_64 `libteclado_blood_host.so` (Blood 0.0.23, `#304e45c1`): 531872
  bytes, SHA-256 `e68a0d70ef23f4372f70630e370c793fd463d4dbebd65ef41955ea635ab72b67`.
- Generated header `teclado_blood.h`: 3444 bytes, SHA-256
  `6ac566d188f429ba3bff63554c799ecd75736e270145e9b14ddf81b040c2505f` (includes
  `teclado_blood_suggest_ex`, `teclado_blood_suggest_ex_ctx` and the 6 K14
  personalization exports; the app repository updates its vendored
  `jni/teclado_blood.h` separately).

These artifacts were built with 0.0.21 (`#ecd70744`) for arm64 and 0.0.23
(`#304e45c1`) for host; the current default toolchain 0.0.23 revalidates the same
sources (load/check ok, tests 55/55, `lint` 0, eval 241/241) with the same packs
and C ABI. An arm64 build with 0.0.23 was not verified for K14a.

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
The builder writes only `lexicon.txt` and `ngrams.txt`; it aborts with a non-zero
exit before writing if either payload would exceed 2 MiB or their sum 4 MiB.
`manifest.json` (inventory with exact size/SHA-256 per payload), the release zips
and `build/packs/<id>-<version>.json` are assembled separately. Rebuilding the zips
requires only the four pack files (with `zip -X` from inside `packs/<id>/`,
preserving the four root entries; for ES 0.2.3 the mtimes are pinned with
`touch -d 2026-01-01T00:00:00Z` under `TZ=UTC`; the archive is byte-identical when
rebuilt from the same files and mtimes).

## Next-word evaluation and reranker

Offline Bun-only tooling in `scripts/` for the next-word experiments; it reads
Tatoeba exports (CC BY 2.0 FR) and a host library built from this package, and
is not needed to validate or install packs. Outputs are deterministic (no
timestamps or randomness). Run from this directory:

- `scripts/prepare_nextword_eval.ts`: deterministic train/heldout split by
  hashing normalized sentences; exact duplicates are collapsed before splitting
  and the default heldout share is 9 per mille (`--heldout-permille N`):

```sh
bun scripts/prepare_nextword_eval.ts es spa_sentences.tsv <output_dir>
```

- `scripts/eval_nextword.ts`: next-word evaluation over the C ABI
  (`teclado_blood_next_words`) with bigram and trigram units, reporting metrics
  per heldout token stream:

```sh
bun scripts/eval_nextword.ts --pack <pack_dir> --heldout <heldout.tsv> --lib <libteclado_blood_host.so> --lang es --label <name> --out <dir>
```

- `scripts/train_nextword_reranker.ts`: offline deterministic training and int8
  export of the B0 next-word re-ranker from a train-only pack and TSV; optional
  flags include `--name`, `--seed`, `--epochs`, `--batch`, `--lr`, `--embed-lr`,
  `--dim`, `--hidden`, `--val-pct`, `--max-sentences`, `--log-every` and
  `--train-eval-sample`:

```sh
bun scripts/train_nextword_reranker.ts --pack <dir> --train <train.tsv> --out <dir>
```

- `scripts/eval_nextword_reranker.ts`: heldout evaluation of the B0 re-ranker
  against the baseline candidate order, with three explicit denominators and
  the top-10 invariants; optional `--model`, `--float-model`, `--lib`, `--lang`,
  `--label` and `--limit`:

```sh
bun scripts/eval_nextword_reranker.ts --pack <dir> --heldout <heldout.tsv> --out <dir>
```

- `scripts/audit_nextword_leak.ts`: train/heldout leakage audit (sentence and
  5-token shingle overlap, vocabulary overlap, exclusive shipped-pack n-grams,
  curated snapshot contribution):

```sh
bun scripts/audit_nextword_leak.ts --train <train.tsv> --heldout <heldout.tsv> --pack-train <dir> --pack-shipped <dir> --curated-dir <scripts_dir> --lang es --out <dir>
```

- `scripts/nextword_reranker_lib.ts`: shared library module (no CLI) with pack
  parsing mirroring `Engine.next_words`, feature extraction and the float/int8
  model codec; imported by `train_nextword_reranker.ts` and
  `eval_nextword_reranker.ts`.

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
