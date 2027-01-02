# AGENTS.md - teclado_blood_core (BloodBoard core)

## Context

Generic, data-driven prediction engine written in Blood plus the Spanish, English
and Russian packs for the BloodBoard Android keyboard. The app that consumes it is
`primigenum/bloodboard` (Kotlin/Java IME, no AndroidX/Compose, no network
permission). The engine exposes the C ABI in `PACK_FORMAT.md` (including
`teclado_blood_suggest_ex_ctx`, contextual two-word ranking, next to the legacy
`teclado_blood_suggest_ex`, plus the 6 K14 personalization exports:
`teclado_blood_is_known`, `teclado_blood_user_add`, `teclado_blood_user_clear`,
`teclado_blood_learn`, `teclado_blood_learn_clear`,
`teclado_blood_set_personalization`); the app ships a prebuilt
`libteclado_blood.so` and loads pack directories from its private storage. Each
engine keeps opt-in in-memory user dictionary and local learning layers; nothing
is persisted or shared between engines (see `PACK_FORMAT.md`, "Personal dictionary
and local learning"). The engine has no language rules compiled in: everything
comes from the pack. `suggest_ex` returns corrections, exact splits (`S`) and, only
when the exact split pass is empty, a one-edit two-piece split fallback (words
5..16 scalars, approximate piece >= 3, `SPLIT_EDIT_PENALTY = 8.0`, `auto = false`;
see `PACK_FORMAT.md`, "One-edit split fallback"). `suggest_ex_ctx` adds contextual
`C` chips for unknown short words (2–3 scalars, one edit, bigram `prev1` /
trigram `(prev2, prev1)`, context weight margin 1.5, always `auto = false`; e.g.
`Hola que tsl` -> `tal`, `qe` after `por` -> `que`, `boy` after `me` -> `voy`,
while `boy` after `yo` returns `soy` and `voy` by corpus weights; see
`PACK_FORMAT.md`, "`Engine.suggest_ex_ctx`"). For a non-empty folded prefix,
`predict_folded` emits matching user-dictionary words before pack words and
`predict_folded_ctx` promotes only those matching `ctx_user_prefix_match`
(`USER_PREFIX_MIN_PLEN = 2` typed scalars and `USER_PREFIX_MIN_WLEN = 10` user
scalars; shorter or one-key matches keep their score rank, since promoting them
hid the expected pack completion on new text). Among user words an exact key match
first, then insertion weight descending, shorter text and lexicographic order;
pack order unchanged; same caps; user words are exempt from the pack
`exact_priority` frequency floor, and the ctx path scans user ranges directly so
all matching words enter `P` beyond the `predict_folded` cap; `PACK_FORMAT.md`,
"Personal dictionary and local learning").
User-dictionary words also supply `C`/`S` candidates with the pack thresholds,
costs and input case (`origin = u`; empty dictionary leaves pack output unchanged).
`next_words` (K25b) interpolates trigram/bigram/unigram candidates with the
`CTX_LAMBDA_*` constants (bigram-only contexts use `NEXT_BIGRAM_ONLY_LAMBDA_*`);
`suggest_ex_ctx` prefix ranking uses `PREFIX_LAMBDA_*`. While personalized,
`next_words` adds user words with zero n-gram weight to context pools
(skipping folded duplicates) and falls back to
deterministic unigrams when no context rows exist: user words first (insertion
weight desc, text asc, capped), then pack unigrams (frequency desc, text asc, one
surface per folded key; never empty unless `max_suggestions = 0`). When a
user-dictionary context word has no pack context rows and learned-only rows would
fill the visible strip (`min(3, max_suggestions)`) with no user word, user words
are promoted ahead of the remaining candidates; learned rows stay listed. While
personalized, learned `next_words` rows fuse with a bounded budget of
`pack_total * LEARNED_NEXT_SHARE_PCT / 100` (100%, or `MAX_LEARNED_WEIGHT` when
the pack has no rows for the context), learned bigram rows are merged only for
bare one-word contexts (`prev` empty; two-word contexts use their own trigram
evidence, pack or learned), and contextual `collect_next` (`P`/`C`)
caps learned rows at `LEARNED_P_SHARE_PCT = 4` of the pack context total
(`PACK_FORMAT.md`, "Personal dictionary and local learning"). The C ABI
exports and header are unchanged (19 symbols). The `suggest_ex`/`suggest_ex_ctx`
wire carries a trailing `origin` column (`kind\ttext\tscore\tauto\torigin\n`) and
`next_words` emits `text\torigin` lines separated by `\n`, where `origin` is `p`
(pack), `u` (user dictionary) or `l` (local learning, only in `next_words`); see
`PACK_FORMAT.md` for the exact rules. Consumers must read the new column.

Engine package: `teclado_blood_core` 0.1.0 (`package.blood`). Packs: ES 0.2.4,
EN 0.2.0, RU 0.2.0. Catalog: `catalog.json` (must stay identical to the app's
`app/src/main/assets/catalog.json`).

## Structure

- `src/{rules,pack,engine,cabi}.blood`: engine sources and C ABI (including the 6
  K14 personalization exports); `src/*_tests.blood`: Blood tests (96/96 expected,
  including `src/alloc_budget_tests.blood` and `src/property_tests.blood`).
- `packs/{es,en,ru}/`: `manifest.json` (inventory with size + SHA-256 per payload),
  `rules.json`, `lexicon.txt`, `ngrams.txt`.
- `scripts/validate_packs.ts`: Bun-only validator (manifests, payloads, catalog, zips).
- `scripts/build_pack_data.ts`: deterministic Tatoeba + curated pack builder.
- `scripts/<lang>_curated_{lexicon,ngrams}.txt`: curated snapshots used by the builder.
- `scripts/replay_traces.ts` + `scripts/replay_traces_lib.ts`: offline trace
  replay harness for `bloodboard-traces-v1`/`v2` (Bun only).
- `scripts/analyze_traces.ts` + `scripts/analyze_traces_lib.ts` (+
  `scripts/analyze_traces.test.ts`): offline privacy-safe trace analyzer
  (counters, percentiles, enums; Bun only).
- `scripts/eval_personalization.ts` + `scripts/eval_personalization_lib.ts`:
  offline deterministic personalization evaluator (clean vs learned history,
  disjoint heldout split, negative personalization-off check; Bun only).
- `scripts/bench_latency.ts`: host latency benchmark over the C ABI (Bun FFI;
  scenarios `off`/`empty`/`replay`/`full`, per-op nearest-rank percentiles and
  counters, deterministic output SHA-256; aggregates only, write `--out`
  outside the repo).
- `eval/`: `run_eval.blood`, `report.md`, `latency_bench.c`, `latency_report.md`,
  `predictions_k25d.md`, `predictions_k25h.md`, synthetic trace fixtures and
  versioned trace/personalization results.
- `PACK_FORMAT.md`: format specification, limits, C ABI, build commands, provenance.
- `LICENSE`, `NOTICE`, `licenses/Tatoeba-CC-BY-2.0-FR.txt`.

## Commands

From this directory:

```sh
bun scripts/validate_packs.ts                       # manifests, payload hashes, catalog
bun scripts/validate_packs.ts --zips build/packs     # also verify downloaded release zips
```

Blood toolchain (not public; 0.0.29 is the current default and the toolchain that
ran the gates below and built the 2027-01-01 prebuilts) is required for
compilation, tests and evals; CI only runs the Bun validation above. Expected
results: `load`/`check` ok, `blood test
teclado_blood_core --frozen` 96/96 (62 base + 2 two-edit + 3 near-space + 10 K14
+ 3 K22a + 5 K25b + 2 K25d + 1 allocation budget + 8 properties), `lint` 0, eval
285/285:

```sh
blood --db <tmp-db> load .
blood --db <tmp-db> check
blood --db <tmp-db> test teclado_blood_core --frozen
blood --db <tmp-db> lint teclado_blood_core
blood --db <tmp-db> run teclado_blood_core_eval.main
```

Build the shared library and header as documented in `PACK_FORMAT.md`; arm64
builds set `ANDROID_NDK_HOME` to an Android NDK r28c install. Current prebuilts
(2027-01-01, Blood 0.0.29 + NDK r28c): arm64
`a73e91ddd26da4bd64abbeeee3a995dfcd787947b042970e56980aa576e78c15` 472440 B and
host `1f509ccf141b2921c4d3001203a340cb134b8aca0949dc6acc9464200c18eafb` 572448 B;
`teclado_blood.h` `6ac566d1…` 3444 B and the 19 exported symbols are unchanged.
The app repository ships this arm64 prebuilt (`libteclado_blood.so`
`a73e91dd…` 472440 B) in app `0.2.0-blood` (versionCode 37, embedded catalog
`65733384…` with packs ES 0.2.4 / EN 0.2.0 / RU 0.2.0; `v0.2.4`/`v0.2.0` not
published yet). App CI checks out this repository's `main` and builds pack zips
for its tests, so its catalog tests stay red until this repository's new catalog
and packs reach `main`; CI here skips `validate_packs.ts --zips` until the new
release assets are published. Edit probes
(`suggest_ex`/`suggest_ex_ctx` `C` candidates) use an in-memory deletion-variant
index built at `Engine.load` (pack format unchanged; `PACK_FORMAT.md`,
corrections `(c)`), about 8 bytes per variant (~7.4 MB for a 26k-word pack); the
retired 2027-01-01 morning prebuilts (`219ea74e…` 453688 B arm64, `fc9a3fd8…`
545632 B host) used the linear lexicon scan.
Regenerating packs needs the Tatoeba exports
(CC BY 2.0 FR), which are not in the repo:

```sh
bun scripts/build_pack_data.ts es <spa_sentences.tsv> packs/es
```

Offline next-word evaluation and reranker scripts (Bun only; run from this
directory; flags and details in `README.md`):

```sh
bun scripts/prepare_nextword_eval.ts <es|en|ru> <sentences.tsv> <output_dir>  # deterministic train/heldout split
bun scripts/eval_nextword.ts --pack <pack_dir> --heldout <heldout.tsv> --lib <libteclado_blood_host.so> --lang es --label <name> --out <dir>  # next-word eval over the C ABI
bun scripts/eval_personalization.ts --pack <pack_dir> --heldout <heldout.tsv> --lib <libteclado_blood_host.so> --lang es --label <name> --out <dir> [--history-permille 1..999]  # clean vs learned-history personalization eval
bun scripts/auto_suite.ts --lib <libteclado_blood_host.so> --pack <pack_dir> --lang <es|en|ru> --out <dir> [--history <heldout.tsv>] [--history-permille 1..999]  # auto suite, optional simulated history
bun scripts/train_nextword_reranker.ts --pack <dir> --train <train.tsv> --out <dir>  # deterministic B0 reranker training + int8 export
bun scripts/eval_nextword_reranker.ts --pack <dir> --heldout <heldout.tsv> --out <dir>  # heldout reranker eval vs baseline
bun scripts/audit_nextword_leak.ts --train <train.tsv> --heldout <heldout.tsv> --pack-train <dir> --pack-shipped <dir> --curated-dir <scripts_dir> --lang es --out <dir>  # train/heldout leakage audit
bun scripts/replay_traces.ts --traces <traces.jsonl> --pack <pack_dir> --lib <libteclado_blood_host.so> --lang es --label <name> --out <dir> [--recorded] [--user-words <file>] [--chips-out <file>]  # offline replay of bloodboard-traces-v1/v2 typing traces (--recorded: recorded chips only, no engine; --user-words: seed user_add before replay; --chips-out: raw probe with origins/slots, keep outside the repo)
bun scripts/analyze_traces.ts --traces <traces.jsonl> --out <dir> [--format auto|v1|v2] [--json]  # offline summary.json + report.md, no engine
bun scripts/bench_latency.ts --pack <pack_dir> --heldout <heldout.tsv> --lib <libteclado_blood_host.so> --lang es --out <dir> --label <name>  # host per-op latency JSON+MD (--iterations/--warmup/--sample-words/--seed/--scenarios/--ops)
bun test scripts/analyze_traces.test.ts                # analyzer/parser tests (incl. privacy negative test)
```

`scripts/nextword_reranker_lib.ts` is the shared library module (no CLI) imported
by the reranker training and evaluation scripts. `scripts/replay_traces_lib.ts`
is the no-CLI module imported by `replay_traces.ts` and `analyze_traces_lib.ts`.
Replay accepts `bloodboard-traces-v1` and `bloodboard-traces-v2`, and its
`metrics.json` reports the real trace `format` (`trace_format`). Trace replay outputs
(`metrics.json`, `report.md`) are deterministic and privacy-safe: only counters,
ratios, whitelisted labels, the user-supplied `--label` (emitted verbatim),
input path basenames (`pack.dir`, `trace.file`, `harness.lib`) and SHA-256
hashes, never raw trace text; run it on real traces with
`--out` outside the repo. Replay mode also takes `--user-words <file>` (one word
per line, blank/`#` lines skipped) to seed `teclado_blood_user_add` before the
replay, adding a privacy-safe `user_words` counter block to `metrics.json` and a
line to `report.md`, and `--chips-out <file>` to write the raw replay probe
(candidates and visible strip chips with origin and slot); the probe is not
privacy-safe and stays outside the repo. Neither flag combines with
`--recorded`. `analyze_traces.ts` shares the same parser and emits
`summary.json`/`report.md` with counters, nearest-rank integer-ms percentiles
and whitelisted enums (actions, START/STOP segments with implicit ranges,
LETTER/BOUNDARY/SELECTION/CHIP timings, RESULT latency by outcome/request,
`result_chips` by origin (`pack`/`user`/`learned`/`unknown`, missing or
unrecognized optional chip `origin` counted as `unknown`) and kind, `add_word`
(events, folded distinct words kept in memory only, later chip reappearance
within the same epoch — v2 `RESULT` ok, v1 `LETTER`/`CHIP` — and added words
per chip kind), HOST decisions/failures, STOP reasons, caps and anomalies); raw
trace text never appears in outputs or errors. Segments are START..STOP fields
(events outside them form implicit segments) and a `t` decrease additionally
cuts a new segment as a trace-reactivation safeguard. In replay, v2 metadata
events (`RESULT`/`HOST`) do not cancel a pending chip or split an episode
(`CHIP` -> `HOST chip_apply` -> `COMMIT` resolves like `CHIP` -> `COMMIT`; an
`Ignore` chip without `COMMIT` stays unaccepted), and recorded v2 candidates
come only from chips on `RESULT` events with `outcome === "ok"`, attached to
the most recent unclaimed unit with the same request and prefix (or to the
pending `ForNextWord` context for the 0-letter unit); v1 keeps its chips on
`LETTER` events. Synthetic fixtures live under `eval/predictions/traces-synthetic/`
(`es`, `en`, `ru`, and `v2/es` for `bloodboard-traces-v2`), versioned synthetic results under
`eval/predictions/traces-k25h/` and the definitions/results in
`eval/predictions_k25h.md`.

Release zips are distributed as assets of `primigenum/bloodboard` releases (ES
under tag `v0.2.4`; EN and RU under tag `v0.2.0`) because the catalog URLs are
embedded in the app. The published tags are `v0.1.0` (app APK
`bloodboard-0.1.32-blood.apk`, 0.1.32-blood, versionCode 33, 1,264,337 bytes,
SHA-256
`05a3aacb4273b4e49ff7dde131527ad18de53b42651c64a468f44791ee86ef2c`, the
EN/RU 0.1.0 zips, `catalog.json`, `SHA256SUMS`) and `v0.2.3` (ES 0.2.3 zip,
`catalog.json`, `SHA256SUMS`), both on the app repository `main` commit
`dd85f5f3f5dec4effb79ab357a416ceb00a98b85`. The current catalog (`ES 0.2.4`,
`EN/RU 0.2.0`) requires publishing `v0.2.4` (ES zip) and `v0.2.0` (EN/RU zips;
`v0.2.0` not published yet) with `catalog.json` and `SHA256SUMS` from
`build/packs/`. Do not move files between existing tags.

## Rules

- Do not change pack payloads, hashes or `catalog.json` without rebuilding the app
  catalog as well; pack files are versioned data, not editable text. Never edit
  `lexicon.txt`, `ngrams.txt`, `rules.json` or `manifest.json` by hand.
- Keep `catalog.json` byte-identical between this repo and the app repo; its URLs
  must be `https://github.com/primigenum/bloodboard/releases/download/v<version>/<id>-<version>.zip`.
- Limits from `PACK_FORMAT.md`: 64 KiB manifest, 2 MiB per payload file, 4 MiB
  total, four root entries in the zip (no nested locale directory). The app
  rejects anything that does not match the catalog size/SHA-256. Engine
  personalization limits: user dictionary 2000 words with 32 scalars / 128 bytes
  per word; local learning 10000 rows, weight <= 1e12, delta 1..=1e6; both empty
  at start, independent, in memory only, and ignored while personalization is
  disabled.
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
