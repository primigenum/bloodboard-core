# Latency benchmark report (host x86_64, not an Android device)

Measured 2026-12-26 with the Blood 0.0.21 toolchain and the host build of
`libteclado_blood.so` (x86_64, SHA-256 `e2684bb...`, K12b source), against
`packs/es` 0.2.3 (25,509 words, 135,081 n-grams; `lexicon.txt` 302,352 B,
`ngrams.txt` 2,096,687 B, pack zip 727,687 B), `packs/en` 0.1.0 (26,207 words,
30,049 n-grams; `lexicon.txt` 305,464 B, `ngrams.txt` 461,450 B, pack zip
273,436 B) and `packs/ru` 0.1.0 (26,152 words, 30,043 n-grams; `lexicon.txt`
511,646 B, `ngrams.txt` 742,753 B, pack zip 307,024 B). This is a host x86_64
measurement, **not** an Android device measurement; it does not claim device
latency.

## Harness

- Source: `eval/latency_bench.c` (C11, depends only on the generated header and
  the shared library).
- Case tables are selected from the pack directory suffix (`/es`, `/en`, `/ru`):
  the ES table uses Spanish probes including `suggest_ex` cases (`vion`,
  `vion` with `prev = un`, `holamundo` want 1 and 0, `vamosalacasa`,
  `porejemplo`, and the valid long word `recomendaciones`), two `suggest_ex_ctx`
  cases (`q` with `prev1 = hola`, and `t` with `prev1 = que`, `prev2 = hola`),
  the EN table uses English probes (`hel`, `hello`, `helllo`, `helllo m2`,
  `next_words(thank, you)`), and the RU table uses Cyrillic UTF-8 probes (`п`,
  `прив`, `ъъъ`, `привет`, `приветт`, `приветт m2`, `next_words(как, дела)`).
- Clock: `clock_gettime(CLOCK_MONOTONIC)` around each individual request.
- Sample size: `N = 20000` timed requests per case after `2000` warmup requests.
- Default `max_edits = 1`, output buffer `65536` bytes; `m2` cases use
  `max_edits = 2`, matching the Android app policy for words of 6+ letters.
- Each case reports min / p50 / p95 / p99 / max in microseconds plus a byte
  checksum of the returned output(s).
- Sanity checks run before timing: invalid pack directory `-1`, invalid handle
  `-1`, `NULL` out-handle `-1`, small buffer `-2` (buffer untouched; probe is
  the first timed case of the selected table), invalid UTF-8 `-1`; the handle,
  small-buffer and UTF-8 checks run for `suggest`, `suggest_ex` and
  `suggest_ex_ctx`.
- "pulse" cases are the two-call alternative for one keystroke:
  `predict` + `autocorrect` as two separate C ABI calls versus one fused
  `teclado_blood_suggest` call.

### Environment

```text
uname: Linux 7.3.9-200.fc44.x86_64 x86_64
cpu: AMD RYZEN AI MAX+ 392 w/ Radeon 8060S
blood: blood 0.0.21 (#ecd70744, store vintage #84dcf744)
host lib_sha256: e2684bb381265b76a1f5f02f60ffbb76497f085d92e8274b5884e4041742a05d
clock: CLOCK_MONOTONIC; warmup=2000; N=20000; default_max_edits=1; out_cap=65536
checks: invalid-pack=-1 invalid-handle=-1 null-out-handle=-1 small-buffer=-2 invalid-utf8=-1 (suggest, suggest_ex and suggest_ex_ctx) ok
```

### Build and run commands

```sh
# host shared library from teclado_blood_core/ (K12b artifacts, unchanged by K12c)
blood --db <tmp-db> build teclado_blood_core --emit cdylib \
  --emit-header <host-dir>/teclado_blood.h -o <host-dir>/libteclado_blood_host.so

# harness compiled in temp with gcc against the generated header and host library
gcc -O2 -std=c11 -Wall -Wextra -Werror -I<host-dir> \
  -o <tmp>/latency_bench eval/latency_bench.c \
  <host-dir>/libteclado_blood_host.so -Wl,-rpath,<host-dir>

# run (pack directory must be absolute; one run per pack)
<tmp>/latency_bench /path/to/teclado_blood_core/packs/es \
  e2684bb381265b76a1f5f02f60ffbb76497f085d92e8274b5884e4041742a05d \
  'blood 0.0.21 (#ecd70744, store vintage #84dcf744)'
<tmp>/latency_bench /path/to/teclado_blood_core/packs/en \
  e2684bb381265b76a1f5f02f60ffbb76497f085d92e8274b5884e4041742a05d \
  'blood 0.0.21 (#ecd70744, store vintage #84dcf744)'
<tmp>/latency_bench /path/to/teclado_blood_core/packs/ru \
  e2684bb381265b76a1f5f02f60ffbb76497f085d92e8274b5884e4041742a05d \
  'blood 0.0.21 (#ecd70744, store vintage #84dcf744)'
```

## Results (microseconds)

### ES 0.2.3

```text
case                                     min_us     p50_us     p95_us     p99_us     max_us             checksum
predict h                                30.527     32.491     53.501     56.346     88.126             84720000
predict hol                               1.232      1.282      2.295      2.405      6.903            186460000
predict xqz                               0.951      0.982      1.813      1.874      9.388                    0
autocorrect perrro                      401.534    460.965    743.616    807.687   1438.089             11040000
autocorrect perrro m2                   828.695    932.511   1396.021   1595.244   2781.271             11040000
autocorrect hola                          0.621      0.652      1.062      1.122      8.596                    0
next_words son recomendaciones            2.164      2.205      3.707      3.947     22.071             47740000
suggest want=0 hol                        1.312      1.362      2.435      2.515      6.593            187880000
suggest want=1 hol                       47.209     53.210     84.378     91.091    147.337            194600000
suggest want=0 perrro                     1.412      1.493      1.533      2.756     10.049              1420000
suggest want=1 perrro                   397.165    452.089    711.235    802.686   2626.200             12460000
suggest want=1 perrro m2                805.292    911.200   1193.320   1579.094   2646.288             12460000
suggest_ex vion                         119.133    128.321    144.672    223.780    398.148             83340000
suggest_ex vion prev un                 121.969    133.641    151.073    229.190   1438.851             83580000
suggest_ex holamundo                    499.548    552.788    643.748   1025.866   2169.292             29620000
suggest_ex holamundo want=0               8.305      8.556     11.331     16.110     27.582             29620000
suggest_ex vamosalacasa                 184.406    224.050    300.855    409.148   1488.384             36980000
suggest_ex porejemplo                   435.688    475.423    590.579    880.233   1868.207             32420000
suggest_ex recomendaciones               11.571     12.694     21.651     23.414     92.633             39020000
suggest_ex_ctx q prev1 hola              22.292     23.825     34.846     45.244     93.886            226740000
suggest_ex_ctx t prev1 que prev2 hola   1980.518   2206.823   2720.136   3952.399   5894.987            201540000
pulse predict+autocorrect hol            46.166     50.695     70.672     84.900    151.966            193180000
pulse suggest want=1 hol                 47.348     51.076     66.544     83.848    166.082            194600000
pulse predict+autocorrect perrro        387.167    431.490    493.066    765.016   1031.837             11040000
pulse suggest want=1 perrro             387.898    426.721    463.720    745.900   1516.156             12460000
pulse suggest want=1 perrro m2          789.512    832.573    892.516   1112.108   2397.020             12460000
```

### EN 0.1.0

```text
case                                     min_us     p50_us     p95_us     p99_us     max_us             checksum
predict h                                52.289     56.225     83.106     86.783    230.803             69440000
predict hel                               1.512      1.553      1.583      1.593      5.571            125040000
predict xqz                               0.791      0.821      0.832      1.332      5.270                    0
autocorrect helllo                      428.916    468.480    771.088    839.386   3593.467             10640000
autocorrect helllo m2                   858.001    998.384   1563.035   1675.986   5796.302             10640000
autocorrect hello                         0.531      0.541      0.922      0.972      6.903                    0
next_words thank you                      0.811      0.842      1.373      1.462      5.831             15820000
suggest want=0 hel                        1.543      2.765      2.916      3.006     11.361            126460000
suggest want=1 hel                       74.009     87.584    133.821    140.363    686.559            130560000
suggest want=0 helllo                     1.192      1.222      2.074      2.224      7.144              1420000
suggest want=1 helllo                   439.044    514.396    807.616    848.914   3819.331             12060000
suggest want=1 helllo m2                828.405    943.932   1295.191   1534.210   3539.244             12060000
pulse predict+autocorrect hel            71.694     74.459     78.337     81.753    104.616            129140000
pulse suggest want=1 hel                 72.786     74.710     79.068     92.804    282.140            130560000
pulse predict+autocorrect helllo        417.584    441.779    479.922    661.132   1175.587             10640000
pulse suggest want=1 helllo             415.901    430.388    442.410    469.872   1340.337             12060000
pulse suggest want=1 helllo m2          809.279    833.254    857.830    947.960   2076.148             12060000
```

### RU 0.1.0

```text
case                                     min_us     p50_us     p95_us     p99_us     max_us             checksum
predict п                              444.384    483.758    677.592    720.643   1663.763            462840000
predict прив                             3.416      3.496      6.452      6.643     25.537            591240000
predict ъъъ                              0.991      1.012      1.032      1.783      5.320                    0
autocorrect приветт                    660.520    773.792   1301.193   1350.506   3957.860             44840000
autocorrect приветт m2                1236.391   1421.799   2323.402   2415.245   5306.162             44840000
autocorrect привет                       0.731      0.742      0.752      0.752      4.589                    0
next_words как дела                      0.911      0.932      0.942      0.952      5.049              6800000
suggest want=0 прив                       3.647      3.737      5.931      6.813     11.963            592660000
suggest want=1 прив                     186.771    207.510    247.615    340.329    641.694            615220000
suggest want=0 приветт                     1.623      1.684      2.795      4.098     35.757              1420000
suggest want=1 приветт                   643.468    685.657    732.314   1015.467   2153.283             46260000
suggest want=1 приветт m2               1174.706   1206.325   1242.422   1346.908   2365.631             46260000
pulse predict+autocorrect прив          183.244    188.143    195.076    206.788    537.439            613800000
pulse suggest want=1 прив               181.921    186.600    192.451    209.924   1158.145            615220000
pulse predict+autocorrect приветт       628.460    643.759    657.855    701.527   2106.094             44840000
pulse suggest want=1 приветт            629.511    642.506    661.401    727.406   1816.431             46260000
pulse suggest want=1 приветт m2        1154.357   1170.868   1196.577   1280.484   3075.164             46260000
```

## Notes from the measured run

- All three tables share the same host binary (`e2684bb...`, K12b source) and
  Blood toolchain; differences are the pack size, script and host scheduling.
  EN/RU output checksums are unchanged from the 2026-12-25 report (same pack
  data). ES checksums changed only where the 0.2.3 data feeds the output:
  `suggest_ex vion prev un` moved from 83520000 to 83580000 because the
  correction `ctx` weight reads the enlarged n-gram table (the curated contexts
  and lexicon are unchanged); the two new `suggest_ex_ctx` cases have their own
  checksums.
- ES 0.2.3 (135,081 n-grams, `ngrams.txt` 2,096,687 B): `suggest_ex_ctx q`
  with `prev1 = hola` p50 23.83 us (p95 34.85 us); `suggest_ex_ctx t` with
  `prev1 = que`, `prev2 = hola` p50 2,206.82 us and **p95 2,720.14 us** (max
  5,894.99 us). The worst new p95 is 2.720 ms, under the 5 ms target; compared
  with the worst old `suggest_ex` p95 in the same run (`holamundo` 643.75 us)
  the delta is +2.08 ms, and the absolute ctx p95 stays below 5 ms. Existing
  `suggest_ex` p95: `vion` 144.67 us (prev `un` 151.07 us), `holamundo`
  643.75 us, `holamundo want=0` 11.33 us, `vamosalacasa` 300.86 us,
  `porejemplo` 590.58 us, valid long word `recomendaciones` 21.65 us.
- EN (26,207 words, 30,049 n-grams): `suggest want=1 hel` p95 133.82 us, worst
  p95 1.563 ms (`autocorrect helllo m2`).
- RU (26,152 words, 30,043 n-grams, 742,753 B n-grams) is the most expensive
  pack because Cyrillic words are 2 bytes per scalar in UTF-8: `predict п` p50
  483.76 us, `suggest want=1 приветт` 685.66 us, worst p95 2.323 ms
  (`autocorrect приветт m2`). Even the worst p95 stays far below 50 ms.
- `suggest` with `want_autocorrect = 0` only runs the prefix scan, while
  `want = 1` adds the correction scan; `suggest_ex` adds correction candidates
  and (for unknown glued tokens) the bounded split DP. `suggest_ex_ctx` adds
  bigram/trigram continuation lookups for `P`, which is why the trigram
  `t` case costs more than `suggest_ex` without context but still stays under
  5 ms p95 on this host. `holamundo want=0` skips the correction scan but still
  runs the split DP.
- `autocorrect` of an already valid word stays at 0.5-0.7 us because it exits
  before the lexicon scan.
- Checksums differ between `predict` and `suggest` outputs because the
  `suggest` wire includes the `=` header line, and `suggest_ex` uses its own
  `kind\ttext\tscore\tauto\n` wire (see `PACK_FORMAT.md`).
- These are host x86_64 numbers; Android arm64 device latency was not measured
  (the x86_64 emulator uses the stub native library and does not run
  prediction). Requests are issued on the engine's single background thread, so
  the keyboard UI never blocks on them, but the host cost is documented as a
  risk for low-end devices and future optimization work.

## Compilation flag screening (host x86_64, 2026-12-29)

Measured with Blood 0.0.26 (`#9278c48e`) on the C1-C3 sources against
`packs/{es,en,ru}` and compared case by case with the 0.0.26 default host build
(C2, SHA-256 `c9ed3d00...`; the C4 control build reproduced the same library).
All eight builds emitted the same `teclado_blood.h` (SHA-256 `6ac566d1...`, 3,444 bytes);
`nm -D --defined-only` on the `default` and `pgo-use-all` libraries listed the same 19
exported symbols. Checksums matched the C2 baseline per pack (28/28
ES, 17/17 EN, 17/17 RU) in every C4 benchmark log (default ES+EN,
`BLOOD_CPU=generic` ES, `--pgo generate` ES+EN+RU, `--pgo use` ES+EN+RU).

- `--opt 3` and `--lto thin`: host library byte-identical to default
  (`c9ed3d00...`, 575,928 bytes); no separate benchmark run.
- `BLOOD_CPU=generic` (572,768 bytes, SHA-256 `a97a3186...`): ES real 167.08 s
  vs 171.84 s (-2.8%), median deltas -1.60% p50, -1.82% p95, -1.80% p99, but
  small regressions on fast cases (`predict hol` p50 +4.0%, `next_words son
  recomendaciones` p95 +4.5%, `suggest want=0 hol` p50 +2.7%, others +0.3-3%);
  not adopted.
- `--pgo generate` / `--pgo use`: `latency_bench` was used as the profile
  workload (ES, EN, RU; 20,000 timed requests per case). ES-only profile
  (`merged.profdata`, 239,408 bytes): host library 515,256 bytes, SHA-256
  `d7bc507d...`; real ES 144.50 s (-15.9%), EN 85.98 s (-10.6%), RU 128.47 s
  (-16.8%), median deltas ES -17.69/-16.69/-19.70%, EN -12.83/-12.80/-12.35%,
  RU -18.35/-18.75/-18.18% (p50/p95/p99). 3-pack profile (`merged-all.profdata`,
  241,312 bytes): host library 515,784 bytes, SHA-256 `c7bb432e...`; real ES
  144.46 s, EN 86.50-86.72 s, RU 127.86 s; median deltas ES
  -18.34/-17.21/-17.04%, EN -12.11/-11.59/-11.09%, RU -18.11/-18.43/-18.36%.
  Both PGO builds still regress EN `predict h` p95/p99 (50.8/52.0 us baseline;
  +36-43% in clean passes, and p50 +7.1% in one 3-pack pass), ES
  `suggest_ex_ctx q prev1 hola` p99 (11.7 us baseline; +14.9% and +38.8%) and
  RU single-case p99 tails (up to +16%). Profile data also has a reproducibility
  caveat: `llvm-profdata` is not part of the host LLVM 22 toolchain, so the
  merge used the NDK r28c `llvm-profdata` (LLVM 19.0.1) and the build warns
  `pgo: 0 stale fn(s) ..., 322 live fn(s) unprofiled across 34/72 unit(s)
  (coverage: provenance unknown)`; the embedded `default_%m.profraw` pattern
  accumulates runs in one pool file. Not adopted.
- `--pass drop-batches`: not a `blood build` flag (`unknown flag '--pass'`,
  exit 2); `--pass NAME` belongs to `blood rewrite`.

The default build flags remain the reference for host and Android arm64
builds; evidence in `tb-core-perf/c4/` (`summary.md`, logs and hashes).
