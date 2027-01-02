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
| `scripts/` | `validate_packs.ts`, `build_pack_data.ts`, curated snapshots and offline next-word/reranker/trace-replay/personalization scripts |
| `eval/` | Evaluation runner, report and host latency benchmark (source + reports) |
| `catalog.json` | Pack catalog embedded in the app (same file as the app's `catalog.json`) |
| `PACK_FORMAT.md` | Pack format, validation limits, C ABI, build and provenance |
| `LICENSE`, `NOTICE`, `licenses/` | MIT-0 license, third-party attributions and full license texts |

## Releases and pack assets

Pack archives and checksums are distributed as assets of `primigenum/bloodboard`
releases, because the catalog URLs embedded in the APK point to those tags:

- `v0.1.0`: app APK `bloodboard-0.1.32-blood.apk` (0.1.32-blood, versionCode 33,
  1,264,337 bytes, SHA-256
  `05a3aacb4273b4e49ff7dde131527ad18de53b42651c64a468f44791ee86ef2c`),
  `en-0.1.0.zip`, `ru-0.1.0.zip`, `catalog.json`, `SHA256SUMS`
- `v0.2.1`: historical reference, not published (`es-0.2.1.zip`, `catalog.json`,
  `SHA256SUMS`)
- `v0.2.2`: historical reference, not published (`es-0.2.2.zip`, `catalog.json`,
  `SHA256SUMS`)
- `v0.2.3`: `es-0.2.3.zip`, `catalog.json`, `SHA256SUMS`
- `v0.2.4`: `es-0.2.4.zip`, `catalog.json`, `SHA256SUMS` (not published yet)
- `v0.2.0`: `en-0.2.0.zip`, `ru-0.2.0.zip`, `catalog.json`, `SHA256SUMS` (not
  published yet)

The `v0.1.0` and `v0.2.3` releases are published in `primigenum/bloodboard`
(tags on the app repository `main` commit
`dd85f5f3f5dec4effb79ab357a416ceb00a98b85`); their published zips were
byte-identical to the matching `build/packs/*.zip` at publication. The current
catalog points at `v0.2.4` (ES 0.2.4) and `v0.2.0` (EN/RU 0.2.0, not published
yet): their archives are built in `build/packs/` and become downloadable from
the URLs below once uploaded to those release tags.

| Pack | Version | Bytes | SHA-256 | URL |
|---|---|---|---|---|
| `es` | 0.2.4 | 723851 | `b51ddfe6ca8cf14ff85dbbd8071a05cf11f23a21847a805d3ac2c955c01dcebe` | `https://github.com/primigenum/bloodboard/releases/download/v0.2.4/es-0.2.4.zip` |
| `en` | 0.2.0 | 778814 | `afe1bb9ebd3268a64506db7035bc20da7c2741c39dc197d16b1b159b8a7bfb39` | `https://github.com/primigenum/bloodboard/releases/download/v0.2.0/en-0.2.0.zip` |
| `ru` | 0.2.0 | 716451 | `3e3a1c56bce5c6ee4f05a040a0530e2d142f1b3b6a4d357daa88eb2201e1cdb1` | `https://github.com/primigenum/bloodboard/releases/download/v0.2.0/ru-0.2.0.zip` |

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
# ok es 0.2.4: 3 payload files, manifest and catalog match
# ok en 0.2.0: 3 payload files, manifest and catalog match
# ok ru 0.2.0: 3 payload files, manifest and catalog match
# validate_packs: 3 packs ok
```

It checks `catalog.json` (schema, ids, versions, layouts, licenses, expected
download URLs, sizes, SHA-256), each `packs/<id>/manifest.json`, every payload's
byte size and SHA-256, the required files and limits, and that `packs/` matches the
catalog ids.

To also verify the published release archives, download the three zips into a directory and
pass it with `--zips`:

```sh
mkdir -p build/packs
curl -fL -o build/packs/es-0.2.4.zip https://github.com/primigenum/bloodboard/releases/download/v0.2.4/es-0.2.4.zip
curl -fL -o build/packs/en-0.2.0.zip https://github.com/primigenum/bloodboard/releases/download/v0.2.0/en-0.2.0.zip
curl -fL -o build/packs/ru-0.2.0.zip https://github.com/primigenum/bloodboard/releases/download/v0.2.0/ru-0.2.0.zip
bun scripts/validate_packs.ts --zips build/packs
# ... , zip ok 723851 B / 778814 B / 716451 B
```

The `--zips` mode adds the archive size and SHA-256 against the catalog, the exact
four root entries, and that the embedded `manifest.json` and payloads match the
repository pack (it reads the zip with a small built-in parser plus
`node:zlib`). CI (`.github/workflows/ci.yml`) runs both modes; when a release asset
is missing (for example for a future tag, currently `v0.2.4`/`v0.2.0` until
published), the download step prints a warning and skips only that mode.

## Evaluation and latency

Measured 2026-12-27/28 for K25b with the Blood 0.0.23 toolchain (the K25b arm64
prebuilt was produced with 0.0.21 + NDK r28c): `load`/`check` ok, tests 63/63 at
K25b (45 base + 10 K14 + 3 K22a + 5 K25b; current suite 96/96), `lint` 0, eval
285/285, exit code 0:

- Blood gates: `load`, `check`, tests **63/63** at K25b (45 base + 10 K14 + 3 K22a
  + 5 K25b) and `lint` 0. K25d re-ran the gates on 2026-12-28 with Blood 0.0.23:
  tests **65/65** at K25d (45 base + 10 K14 + 3 K22a + 5 K25b + 2 K25d), `lint` 0,
  eval 285/285 and `validate_packs.ts` 3 packs ok; the current suite is 96/96
  (62 base + 2 two-edit + 3 near-space + 10 K14 + 3 K22a + 5 K25b + 2 K25d
  + 1 allocation budget + 8 properties),
  including the compound-hyphen, user-dictionary prefix/ranking, user `C`/`S` origin
  and `next_words` personalization tests (plus the user-context promotion ahead of
  learned-only rows); see [`eval/predictions_k25d.md`](eval/predictions_k25d.md).
- Eval: **285/285** cases (ES **182/182** with `prefix` 20/20, `next_words` 18/18,
  `autocorrect` 24/24, `segment` 5/5, `suggest_ex` 71/71, `suggest_ex_ctx` 28/28
  and `phrases` 16/16; EN 55, RU 48), exit code 0. K21a adds 13 `suggest_ex` cases
  for the one-edit split fallback; K22a adds 15 `suggest_ex_ctx` cases for short
  contextual correction and 16 phrase-simulation cases.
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
  start, independent, and ignored while personalization is disabled. User words
  rank before pack words on non-empty prefix completion (exempt from the pack
  `exact_priority` frequency floor), join `next_words` (user-first unigram fallback
  and zero-n-gram-weight candidates in context pools) and enter `suggest_ex_ctx` `P`
  through a direct prefix scan. See `PACK_FORMAT.md` (`Personal dictionary and local
  learning`).
- K21a engine changes: one-edit split fallback in `S`, run only when the exact
  split pass returns no split: two pieces (2..16 scalars), one edit total
  (insertion, deletion, substitution or adjacent transposition) in one piece
  while the other is exact; word 5..16 scalars, approximate piece >= 3 scalars,
  `SPLIT_EDIT_PENALTY = 8.0`, same frequency/bigram/cost cap 45/margin 2 rules,
  lexicon surfaces and case pattern, `auto = false`; known words, `Mixed`,
  digits, symbols and exact splits never reach it. Examples: `Holanque` ->
  `Hola que`, `holanque` -> `hola que`, `HOLANQUE` -> `HOLA QUE`, `holque`,
  `holsque`, `holaquw` and `holaqeu` -> `hola que`; `holaqu`, `holaq`,
  `HolaNque` and `holanque1` do not split.
- K22a engine changes: `suggest_ex_ctx` adds contextual `C` corrections for
  unknown short words (2-3 scalars) when `prev1` is non-empty: valid non-Mixed
  tokens one scalar edit from a lexicon key that is a real continuation of the
  bigram `(prev1)` or trigram `(prev2, prev1)`, ranked by context weight then
  lexicon frequency, with a 1.5x margin over the runner-up (otherwise no `C`);
  always `auto = false` even with `want_autocorrect = 1`. Protected: known
  surface forms, user words, frequent lexicon keys (`freq >= freq3000`), Mixed
  and invalid tokens; rare lexicon keys (e.g. `mu`) stay eligible. Examples:
  `Hola que tsl` -> `C tal`, `Tsl` -> `Tal`, `qe` after `por` -> `que`, `mu`
  after `es` -> `muy`, `boy` after `me` -> `voy`; real exception `boy` after
  `yo` -> `C=[soy, voy]` (`yo soy` 414 > `yo voy` 62). Without context (`tsl`,
  `tsl zzz`) there is no `C`; known words do not receive `C`; legacy
  `suggest_ex` is unchanged. `phrases` (16) simulates typing word by word with
  `suggest_ex_ctx` using the corrected history: 14 positive phrases with a typo
  (`Hola que tsl`, `no entiendo por qe`, `eso es mu raro`, `me boy a casa`,
  `Hola qeu tal`, `hola cmo estas`, `el perrro es grande`, `yo tambein quiero`,
  `yo quieor comer`, `el gobirno es bueno`, `yo ablaba mucho`, `yo qiero comer`,
  `el perrro es mu grande`, `hola qeu tal yo tambein qiero`) and 2 negatives
  (`hola si que tal` with known words and `tsl que tal` without context).
- K25b engine changes: `Engine.next_words` scores the trigram `(prev, current)`,
  bigram `(current)`/`(prev)` and unigram candidates with deterministic linear
  interpolation (`CTX_LAMBDA_TRIGRAM = 0.65`, `CTX_LAMBDA_BIGRAM = 0.25`,
  `CTX_LAMBDA_UNIGRAM = 0.10`; bigram-only contexts use
  `NEXT_BIGRAM_ONLY_LAMBDA_BIGRAM = 0.18` and `NEXT_BIGRAM_ONLY_LAMBDA_UNIGRAM = 0.04`;
  `CTX_SCORE_SCALE = 1e9`, active orders renormalized). `suggest_ex_ctx` prefix
  scoring uses `PREFIX_LAMBDA_TRIGRAM = 0.75`, `PREFIX_LAMBDA_BIGRAM = 0.20`
  and `PREFIX_LAMBDA_UNIGRAM = 0.05`. Each context contributes its top
  `NEXT_MAX_ROWS = 32` rows by weight (totals over the full context), surfaces are deduplicated across
  contexts, ranked by score desc then text asc and truncated to `max_suggestions`.
  Unknown or empty contexts no longer return empty: they fall back to deterministic
  unigrams (up to `max_suggestions`; active user words first by insertion weight desc
  then text asc, then one pack surface per folded key, frequency desc then text asc;
  empty only when `max_suggestions = 0`), giving `empty_rate` 0% on the
  decontaminated ES/EN/RU heldout. With a user-dictionary context word and no pack
  context rows, user words are promoted ahead of learned-only rows when the visible
  strip (`min(3, max_suggestions)`) would show no user word. While personalized,
  user-dictionary words join the candidate pool with zero n-gram weight (folded
  duplicates skipped), so they compete
  through the unigram term. Learned rows fuse through `merge_learned_next`
  with a budget capped by the pack context total (`LEARNED_NEXT_SHARE_PCT = 100`;
  effective weight `min(weight, remaining)`, at most `NEXT_MAX_ROWS` rows,
  saturated), so they cannot hide the pack bigram/trigram; learned bigram rows
  are skipped when the pack has trigram rows for the context. The C ABI and
  header are unchanged (19 symbols). ES
  trigram top1 15.599 / top3 25.236 / MRR 0.2200 / recall@10 37.840 (baseline
  14.973 / 23.452 / 0.2030 / 32.463); EN/RU trigram top3 and MRR also improve;
  `autoBAD` and valid-case counts are unchanged. Host `next_words` p95 is
  1.02x/1.18x/1.39x the K25a baseline (p99 <= 1.9 us). Metrics, ceiling analysis
  and commands: [`eval/predictions_k25b.md`](eval/predictions_k25b.md).
- K25d engine changes (personalization calibration, measured with simulated
  history): `collect_next` (the `P` candidates of `suggest_ex_ctx` and the short
  contextual `C` chips) now merges learned rows under a bounded budget (at most
  `NEXT_MAX_ROWS` rows by weight desc then `next_key` asc, effective weight
  `min(weight, remaining)`, budget = pack context total or `MAX_LEARNED_WEIGHT`
  when the context has no pack rows; currently `LEARNED_P_SHARE_PCT = 4`), so
  learned rows cannot dominate the pack context. `bigram_weight` adds a learned bigram row only
  when that pair exists in the pack, capped by the pack weight
  (`min(learned, pack)`), so it amplifies a pack context but cannot invent one.
  Two Blood tests added (`history feeding policy replays deterministically`,
  `contextual P bounds learned rows and mass`), total 65/65 at K25d (current suite
  96/96); the C ABI exports, header and `LearnedNgram` layout are unchanged (19 exported symbols). Personalized
  `next_words` with a 500-per-mille history improves EN top1 (+0.22 points) and
  slightly lowers ES (-0.57) and RU (-0.12); `autoBAD` stays at the clean baseline
  in all groups ES/EN/RU. Metrics, split hashes, `autoBAD` comparison and commands:
  [`eval/predictions_k25d.md`](eval/predictions_k25d.md); versioned results in
  `eval/predictions/personalization/{es,en,ru}/`.
- T4c engine changes (learned-mass calibration, measured with the typing
  benchmark): learned `next_words` rows fuse with a budget of `pack_total *
  LEARNED_NEXT_SHARE_PCT / 100` (`100`; `MAX_LEARNED_WEIGHT` when the pack has no
  context rows), learned bigram rows are skipped when the pack has trigram rows
  for `(prev, current)`, and contextual `collect_next` (`P`/`C`) caps learned rows
  at `LEARNED_P_SHARE_PCT = 4` of the pack context total. On the ES typing
  benchmark (5 seeds, corrected space accounting) pass 2 cuts `greedy` actions
  -66.3% and `next_word` -74.7%; on unseen text B the learned state keeps `greedy`
  +0.28%, `next_word` +0.19%, `prefix` +0.14% and `type` 0% (tolerance 0.5%).
  ABI and header unchanged (19 symbols).
- T4f engine changes (learning regression on unseen text, typing benchmark):
  learned bigram rows in `next_words` merge only for bare `(current)` contexts
  (`prev` empty), since in two-word contexts they competed with the pair's
  trigram evidence, and contextual `P` promotes user-dictionary words only when
  `plen >= USER_PREFIX_MIN_PLEN = 2` and `wlen >= USER_PREFIX_MIN_WLEN = 10`.
  On ES public 5k (10 seeds) unseen-text B stays within `+0.20%` `next_word`,
  `+0.01%` `prefix`, `+0.22%` `greedy` (`type` 0%) while pass 2 cuts `next_word`
  -69.4%, `prefix` -30.2% and `greedy` -59.9%; cross `userA -> publicB` B is at
  most +0.48% and self `A -> B` at most -0.48%. `publicA -> userB` (public
  history, unseen user text) remains at +1.08% `next_word` / +0.78% `prefix` /
  +0.99% `greedy`: learned trigrams in `next_words` drive both that overshoot and
  the A gain, and the learned-trigram tests pin the weight, so it is documented
  as a measured limit. ABI and header unchanged (19 symbols).
- T4e engine latency measurement and hot-path optimizations:
  `scripts/bench_latency.ts` measures per-operation host latency over the C ABI
  with the app call policy (`off`/`empty`/`replay`/`full`; aggregates, counters
  and hashes only). With a realistic replay (156 user words + 2720 learned rows)
  `next_words` p50 is 47-74 us in ES/EN/RU (was 1.28-2.76 ms) and
  `suggest_ex_ctx` p50 drops 5-30% (long words ~0.85-1.18 ms; worst host peak
  6.35 ms in ES short-prefix typing); `is_known`, `user_add` and `learn` stay in
  the microsecond range. Changes: fold user words and pack/learned surfaces once
  per merge (`next_ranked`, `merge_learned_next`, `collect_next`) and a banded
  bounded edit distance in `scalar_distance`. Benchmark output SHA-256 per
  operation, heldout next-word metrics, typing-benchmark default/`--learning`
  JSON and the 91 Blood tests are unchanged; C ABI/header keep 19 symbols. No
  measured core call explains the 101 ms trace maximum.
- T5 context coverage within the 2 MiB payload (ES 0.2.4, EN/RU 0.1.1): the
  builder caps one-word contexts (1,280 rows in ES, 192 in EN/RU) because
  `collect_next` walks every row of the context; heldout next-word top1
  (bigram/trigram) is ES 12.27/15.80, EN 11.13/14.19 and RU 10.26/12.79 (was
  12.21/15.62, 10.14/11.60, 9.30/10.62), the default typing-goal actions
  improve or stay flat, ES unseen-text B stays within 0.5% (-0.26%
  `next_word`, +0.39% `prefix`, +0.37% `greedy`), and host `suggest_ex_ctx`
  p95 drops (empty scenario short-prefix typing: ES 2.49 -> 1.43 ms, EN 1.26
  -> 0.44 ms, RU 0.66 -> 0.53 ms). ABI/header unchanged (19 symbols).
- T5b EN/RU lexicon expansion (EN/RU 0.2.0, ES stays 0.2.4):
  `scripts/build_pack_data.ts` lifts the EN/RU mined-word cap (26,000 ->
  400,000; `minWordCount` 4 unchanged) so `lexicon.txt` grows EN 26,207 ->
  31,383 words (305,464 -> 363,870 B) and RU 26,152 -> 55,361 words (511,646 ->
  1,104,616 B); `ngrams.txt` stays within the 2 MiB payload (EN 129,779 rows,
  2,097,129 B; RU 78,152 rows, 2,097,148 B). Heldout token coverage (len >= 2,
  folded) rises EN 93.89% -> 94.25% and RU 90.77% -> 95.16%; heldout next-word
  top1 bigram/trigram is EN 11.13/14.19 -> 11.13/14.18, RU 10.26/12.79 ->
  10.33/12.87, ES unchanged at 12.27/15.80. Typing-goal default (5 seeds): EN
  `greedy` -0.07%, `next_word` +0.04%, RU `greedy` -1.34%, `prefix` -1.26%,
  ES identical; `--learning` unseen-text B stays within 0.5% (EN `greedy`
  -0.08% and `next_word` +0.04%; RU `prefix` -0.04% and `next_word` 0%) and ES
  is unchanged. Host p95 base -> full stays within the accepted T5c envelope
  (max delta EN +13.5%, RU +32.7% in cells >50 us; absolute p95 <= 234 us);
  leak audit direct heldout leak is 0% for EN (unchanged) and 0% for RU (was
  0.022% bigram / 0.004% trigram). ABI/header/prebuilts unchanged (19 symbols).
- K12c pack ES 0.2.3: 135,081 n-grams (81 curated + 135,000 mined) with curated
  `hola` and `hola que` rows; `suggest_ex_ctx` `q` after `hola` ranks `qué`,
  `que` (`Q`: `QUÉ`, `QUE`), `t` after `hola que` ranks `tal`, and `next_words`
  after `hola` returns `qué`, `cómo`, `soy`, `mi`, `a` (`hola que` -> `tal`).
- Host latency snapshot (historical, 2026-12-26, x86_64, pre-K14 baseline host
  lib, not an Android device; not re-measured for K22): `suggest_ex_ctx` worst
  p95 **2.720 ms** (`t` with `prev1 = que`, `prev2 = hola`, 2720.14 us); `q`
  after `hola` p95 34.85 us; worst p95 overall 2.720 ms (ES) and 2.323 ms in RU
  (`autocorrect приветт m2`). Not measured on an arm64 phone.
- Host latency snapshot K21a (historical, 2026-12-27, x86_64, Blood 0.0.23,
  N=20000 after 2000 warmups, ES 0.2.3; not re-measured for K22): one-edit split
  fallback `suggest_ex holanque` p95 644.179 us and `suggest_ex_ctx holanque
  prev1 hola` p95 964.720 us; `suggest_ex_ctx t prev1 que prev2 hola` p95
  4431.366 us; `suggest_ex holamundo` p95 513.755 us and `suggest_ex porejemplo`
  p95 462.418 us. Raw numbers are in `eval/report.md`; not measured on arm64.
- Packs: ES 25509 words / 134542 n-grams; EN 31383 / 129779; RU 55361 / 78152.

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
default 0.0.29; the current prebuilts below were produced with 0.0.29 + NDK r28c,
while the K25b reference artifacts were produced with 0.0.21/0.0.23) is not
publicly distributed, so this repository's CI does not compile the core. Build
outputs are not committed; the app repository ships the prebuilt
`libteclado_blood.so` (arm64-v8a) used by the APK: in app `0.2.0-blood`
(versionCode 37, embedded catalog `65733384…`, packs ES 0.2.4 / EN 0.2.0 / RU
0.2.0, `v0.2.4`/`v0.2.0` not published yet) it is the current arm64 build below
(Blood 0.0.29, 472,440 bytes, SHA-256
`a73e91ddd26da4bd64abbeeee3a995dfcd787947b042970e56980aa576e78c15`). App CI
checks out this repository's `main`, so its catalog tests fail with the old
catalog until this PR merges; CI here skips `validate_packs.ts --zips` until the
new release assets exist.

Current artifacts (2027-01-01, Blood 0.0.29 + NDK r28c, reproducible byte for
byte):

- Android arm64 `libteclado_blood.so`: 472,440 bytes, SHA-256
  `a73e91ddd26da4bd64abbeeee3a995dfcd787947b042970e56980aa576e78c15`.
- Host x86_64 `libteclado_blood_host.so`: 572,448 bytes, SHA-256
  `1f509ccf141b2921c4d3001203a340cb134b8aca0949dc6acc9464200c18eafb`.
- Generated header `teclado_blood.h`: 3444 bytes, SHA-256
  `6ac566d188f429ba3bff63554c799ecd75736e270145e9b14ddf81b040c2505f` (unchanged
  since K22; includes `teclado_blood_suggest_ex`, `teclado_blood_suggest_ex_ctx`
  and the 6 K14 personalization exports; the app repository vendored
  `jni/teclado_blood.h` stays byte-identical; 19 exported symbols unchanged).

These builds add the in-memory deletion-variant index behind the edit probes
(pack format, ABI and outputs unchanged; see `PACK_FORMAT.md`, corrections
`(c)`): roughly 8 bytes per indexed variant, about 7.4 MB for a 26k-word pack
and 17.5 MB for the 55k-word full RU trial, built once at `Engine.load`.

Historical artifacts (2027-01-01 morning, Blood 0.0.29 + NDK r28c; linear edit
scan, superseded by the artifacts above): Android arm64 `libteclado_blood.so`
453,688 bytes, SHA-256
`219ea74ec0789d7a568f031d4f8caef70a6564de45197130aface4e847ac8219`; host x86_64
`libteclado_blood_host.so` 545,632 bytes, SHA-256
`fc9a3fd8c7bb26802f9330646a4331f0d53b805930cd2528653009f0a5c4d644`; same
`teclado_blood.h` (3,444 bytes, 19 symbols).

Historical artifacts (2026-12-31, Blood 0.0.27 + NDK r28c; superseded by the
2027-01-01 artifacts above): Android arm64 `libteclado_blood.so` 470,640 bytes,
SHA-256 `e27a6e3b343f25e007180b1a390eac2797f7b9550bb951920ccb92855b872bd5`;
host x86_64 `libteclado_blood_host.so` 556,664 bytes, SHA-256
`d15971c7f72ec27c1c09b4e0669e5122275086bac2d07376781562ac5db33b55`; same
`teclado_blood.h` (3,444 bytes, 19 symbols).

Historical artifacts (2026-12-30, Blood 0.0.27 + NDK r28c; superseded by the
2027-01-01 artifacts above): Android arm64 `libteclado_blood.so` 465,264 bytes,
SHA-256 `5de21481c0275481c8a7280671eefe7790bb48c18c468c542115f0bce953a096`;
host x86_64 `libteclado_blood_host.so` 547,640 bytes, SHA-256
`0c24c0a0f0ee59b030dd860dddc47167b13ae7c85797307d82db2fa77d2cd53f`; same
`teclado_blood.h` (3,444 bytes, 19 symbols).

Gates for the current sources ran with Blood 0.0.29 (load/check ok, `test
teclado_blood_core --frozen` 96/96, `lint` 0, eval 285/285; `validate_packs.ts`
3 packs ok and `analyze_traces.test.ts` 37 pass) and rebuilds of the prebuilt
sources are byte-identical with the same packs and C ABI.
Historical K25b reference
artifacts measured 2026-12-27/28 (host build in `tb-k25/b/new/` and arm64 build
in `tb-k25/b/arm/`, not regenerated into this repository's `build/`),
superseded by the 2027-01-01 artifacts above:

- Android arm64 `libteclado_blood.so` (Blood 0.0.21, `#ecd70744`, NDK r28c):
  526240 bytes, SHA-256
  `a01efc97c8c51e08421675293db004dc505f9524b6b2a5160a33668e436650c5`.
- Host x86_64 `libteclado_blood_host.so` (Blood 0.0.23, `#304e45c1`): 595168
  bytes, SHA-256
  `d0895e2a8c4dc902f17f9f371e8583bc3fb36a5d6413f4f9fc285ad5d33b97a2` (K25b).
  The K25d host build (Blood 0.0.23, same header and ABI) is 596512 bytes, SHA-256
  `b2de77345fc841f7a8d5b54e3f4f328385d9178bd686317b38a3e5262d6cc1a4`; this
  repository did not produce a reference arm64 build for K25d, while the app
  embedded the K25b+K25d arm64 build (526944 bytes, SHA-256
  `bd99dacc8c3832d449eec0c5afcac3fb494ad609d608f1ed076236fc9f6580df`).

Gates for K25b ran with Blood 0.0.23 (load/check ok, tests 63/63 at K25b, `lint`
0, eval 285/285, `validate_packs.ts --zips build/packs` 3 packs ok) and both
toolchains rebuilt the sources byte-identically (0.0.21 + NDK r28c arm64 and
0.0.23 host) with the same packs and C ABI. K22 artifacts (arm64 `0bba37bb…`
502048 bytes, host `268628c1…` 568160 bytes) and earlier K14/K21 artifacts are
historical and superseded by the 2027-01-01 artifacts above; an arm64 build with
0.0.23 was not verified.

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
preserving the four root entries; mtimes are pinned with
`touch -d 2026-01-01T00:00:00Z` under `TZ=UTC`; the archive is byte-identical when
rebuilt from the same files and mtimes).

## Next-word evaluation and reranker

Offline Bun-only tooling in `scripts/` for the next-word experiments; it reads
Tatoeba exports (CC BY 2.0 FR) and a host library built from this package, and
is not needed to validate or install packs. Outputs are deterministic (no
timestamps or randomness). Baselines and current results are recorded in
[`eval/predictions_baseline.md`](eval/predictions_baseline.md) (K25a),
[`eval/predictions_k25b.md`](eval/predictions_k25b.md) (K25b) and
[`eval/predictions_k25d.md`](eval/predictions_k25d.md) (K25d personalization
evaluation, with versioned results in `eval/predictions/personalization/{es,en,ru}/`).
Run from this directory:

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

- `scripts/eval_personalization.ts`: offline deterministic personalization
  evaluation over the C ABI (`teclado_blood_next_words`), with the same bigram and
  trigram units as `eval_nextword.ts`. It splits the versioned `heldout.tsv` by
  `top32bits(sha256("blood-personalization-v1:" + id + ":" + sentence)) mod 1000 <
  history_permille` (default 500, duplicates of the normalized token stream collapsed
  first and disjointness verified), feeds the history stream with `learn("", prev,
  cur, 1)` and `learn(prev2, prev, cur, 1)` while personalization is enabled, and
  reports clean, personalized and disabled-after-history arms plus the negative
  check; optional `--history-permille` (1..999):

```sh
bun scripts/eval_personalization.ts --pack <pack_dir> --heldout <heldout.tsv> --lib <libteclado_blood_host.so> --lang es --label <name> --out <dir> [--history-permille 1..999]
```

- `scripts/auto_suite.ts`: deterministic autocorrect/valid-case suite over
  `suggest_ex`/`suggest_ex_ctx`; optional `--history <heldout.tsv>` (with
  `--history-permille 1..999`, default 500) feeds the same simulated history before
  the cases and records the split in a `personalization` block (output unchanged
  without the flag):

```sh
bun scripts/auto_suite.ts --lib <libteclado_blood_host.so> --pack <pack_dir> --lang es --out <dir> [--history <heldout.tsv>] [--history-permille 1..999]
```

- `scripts/eval_personalization_lib.ts`: shared library module (no CLI) with the
  heldout tokenizer, split/hash and disjointness check, and history feed used by
  `eval_personalization.ts` and `auto_suite.ts`.

- `scripts/bench_latency.ts`: host latency benchmark over the C ABI
  (`suggest_ex_ctx` plus `is_known` as one request, `next_words`, `user_add`,
  `learn`, clears and `set_personalization`) applying the app call policy
  (`maxEdits` 2 for 7+ scalars else 1, `wantCorrections` from 2 scalars,
  `next_words(prev2, prev1)`). Deterministic scenarios `off`, `empty`, `replay`
  (156 user words + 2720 learned rows derived from the public heldout split) and
  `full` (2000 + 10000, cap paths); each operation reports nearest-rank
  p50/p90/p95/p99/max, counts over 1/5/10/50 ms and an output SHA-256. Outputs
  carry aggregates, counters and hashes only (never input text) and belong
  outside the repo (`--out`); optional `--scenarios`, `--ops`, `--iterations`,
  `--warmup`, `--sample-words`, `--seed` and `--label`:

```sh
bun scripts/bench_latency.ts --pack <pack_dir> --heldout <heldout.tsv> --lib <libteclado_blood_host.so> --lang es --out <dir> --label <name>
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

## Typing-trace replay

`scripts/replay_traces.ts` reads a `bloodboard-traces-v1` or
`bloodboard-traces-v2` JSONL export (header plus one event per line, as written
by the app's `TypingTrace.kt`; v2 adds `RESULT`, `HOST` and `STOP.reason`, and
unknown extra keys/actions are tolerated), reconstructs words and per-prefix
requests, and reports
per-word letters-to-top1/top3, saved keystrokes, prefix buckets, chips
accepted/ignored, alterations, backspaces and a false-positive proxy. By default
it replays the app's engine calls (`suggest_ex_ctx` for `ForWord`, `next_words`
for `ForNextWord` zero-letter states) against a host library and compares with
the recorded chips; `--recorded` uses only the chips present in the trace (no
engine). Replay mode also accepts `--user-words <file>` (one word per line, blank
lines and `#` comments skipped) to seed the user dictionary via
`teclado_blood_user_add` before the replay; `metrics.json` then adds a
privacy-safe `user_words` block (basename, SHA-256, requested/added/noop/rejected
counts) and `report.md` one summary line, and `--chips-out <file>` writes the raw
replay probe (every candidate and visible strip chip with its `origin` and slot)
to that file only — keep it outside the repository, it is not privacy-safe.
Outputs are deterministic and privacy-safe: `metrics.json` and `report.md`
contain only counters, ratios, whitelisted labels, the user-supplied `--label`
(emitted verbatim), input path basenames (`pack.dir`, `trace.file`,
`harness.lib`) and SHA-256 hashes — never raw trace text — so real traces can be
evaluated with `--out` pointing outside the repository. Details,
definitions and synthetic results are in
[`eval/predictions_k25h.md`](eval/predictions_k25h.md); the synthetic fixture
lives under `eval/predictions/traces-synthetic/` and the versioned results under
`eval/predictions/traces-k25h/`. Run from this directory:

```sh
bun scripts/replay_traces.ts --traces eval/predictions/traces-synthetic/es/traces.jsonl --pack packs/es --lib <libteclado_blood_host.so> --lang es --label <name> --out <dir>
bun scripts/replay_traces.ts --traces <traces.jsonl> --pack <pack_dir> --out <dir> --recorded
bun scripts/replay_traces.ts --traces <traces.jsonl> --pack packs/es --lib <libteclado_blood_host.so> --lang es --label <name> --out <dir> --user-words <user_words.txt> --chips-out <dir>/chips.json
```

`scripts/replay_traces_lib.ts` is the shared library module (no CLI) with the
trace parser, episode extraction, app chip-building mirror and metrics; it is
imported by `replay_traces.ts` and `analyze_traces_lib.ts`. Replay accepts both
v1 and v2 traces and `metrics.json` reports the real trace `format`
(`trace_format`). v2 metadata events (`RESULT`/`HOST`) are interleaved between
`CHIP` and `COMMIT`; the episode state machine ignores them for chip pairing
(they never cancel a pending chip or split an episode), so `CHIP` -> `HOST
chip_apply` -> `COMMIT` resolves like `CHIP` -> `COMMIT` and an `Ignore` chip
without `COMMIT` stays unaccepted. Recorded candidates (`--recorded` and the
recorded side of the comparison) only use the chips a v2 trace stores on
`RESULT` events with `outcome === "ok"`: each such `RESULT` attaches its chips
to the most recent unclaimed unit with the same `request` and prefix
(`composition` when non-empty, else `word`), or for `ForNextWord` to the pending
next-word context that yields the 0-letter unit; `stale`/`error`/`cancelled`
results and `RESULT`s with no matching unit attach nothing, and chips on
`LETTER`/`BOUNDARY`/`COMMIT`/`CHIP`/`ADD_WORD` state snapshots are never
candidates in v2. v1 has no `RESULT` events and keeps its chips on `LETTER`
events. Chips may carry an optional trailing `origin` (`pack`/`user`/`learned`);
traces without it and unrecognized values parse without error.

## Typing-trace analyzer

`scripts/analyze_traces.ts` is an offline (no engine/FFI) analyzer for
`bloodboard-traces-v1`/`v2` traces:

```sh
bun scripts/analyze_traces.ts --traces <traces.jsonl> --out <dir> [--format auto|v1|v2] [--json]
```

It writes a deterministic `summary.json` (schema_version 1) and `report.md`
under `--out` (created if missing) and, with `--json`, prints the same summary
JSON on stdout. The summary contains only counters, nearest-rank integer-ms
percentiles (`p50`/`p90`/`p95`/`max`), whitelisted enums and booleans:
header metadata (`format`, `app`, `app_code`, `android_api`, `abi`), line/event
counts and `action_counts` (all v1/v2 actions), START/STOP segments (`with_stop`,
`implicit`, `stop_reasons`; `t` keeps running across fields and a decrease also
cuts a new segment as a trace-reactivation safeguard), timings for LETTER->LETTER, BOUNDARY/SELECTION->next,
CHIP->COMMIT and CHIP->HOST chip_apply, RESULT totals by outcome
(`ok`/`stale`/`error`/`cancelled`) and request with latency percentiles and
`request_id_gaps`, `result_chips` (chips carried by `RESULT` events: `total`,
`results_with_chips`, `by_origin` for `pack`/`user`/`learned`/`unknown` with
missing or unrecognized `origin` counted as `unknown`, and `by_kind` over the
chip kind enum), HOST ops/decisions/failures, chip counters (`without_host`,
`without_commit`, `commit_without_chip`), `add_word` (`ADD_WORD` events, their
distinct words folded with `toLowerCase()` kept in memory only, `later_in_chips`
counting how many of those folded words reappear later in the same epoch as a
chip label in chip-source events — v2 `RESULT` with `outcome === "ok"`, v1
`LETTER`/`CHIP` — and `by_kind`, the number of distinct added words seen with
each chip kind, so one word can count under several kinds), and anomalies
(selection collapse with composition, composition cleared after collapse, chip
without HOST, host failures, request id gaps, v2 segments missing STOP,
recorder caps hit). `result_chips` and `add_word` are also reported per epoch
and pooled globally (folded ADD_WORD words are unioned across epochs, chips are
never matched across an epoch boundary).
`--format` mismatch fails with exit 1 and a clear message; errors only report
line/index and kind, never raw trace content. Raw `before`/`after`/`word`/
`composition`/`prev1`/`prev2`/`char`/`label`/`chips[].label` never appear in
outputs or errors (covered by a sentinel negative test in
`scripts/analyze_traces.test.ts`). The `bloodboard-traces-v2` synthetic fixture
lives at `eval/predictions/traces-synthetic/v2/es/traces.jsonl`.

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
