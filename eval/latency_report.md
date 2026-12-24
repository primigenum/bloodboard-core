# Latency benchmark report (host x86_64, not an Android device)

Measured 2026-12-24 with the Blood 0.0.21 toolchain and the host build of
`libteclado_blood.so` (x86_64), against `packs/es` 0.2.1 (25,478 words,
30,075 n-grams; `lexicon.txt` 302,057 B, `ngrams.txt` 446,916 B, pack zip
252,922 B), `packs/en` 0.1.0 (26,207 words, 30,049 n-grams; `lexicon.txt`
305,464 B, `ngrams.txt` 461,450 B, pack zip 273,436 B) and `packs/ru` 0.1.0
(26,152 words, 30,043 n-grams; `lexicon.txt` 511,646 B, `ngrams.txt` 742,753 B,
pack zip 307,024 B). This is a host x86_64 measurement, **not** an Android
device measurement; it does not claim device latency.

## Harness

- Source: `eval/latency_bench.c` (C11, depends only on the generated header and
  the shared library).
- Case tables are selected from the pack directory suffix (`/es`, `/en`, `/ru`):
  the ES table uses Spanish probes, the EN table uses English probes (`hel`,
  `hello`, `helllo`, `helllo m2`, `next_words(thank, you)`), and the RU table
  uses Cyrillic UTF-8 probes (`п`, `прив`, `ъъъ`, `привет`, `приветт`,
  `приветт m2`, `next_words(как, дела)`).
- Clock: `clock_gettime(CLOCK_MONOTONIC)` around each individual request.
- Sample size: `N = 20000` timed requests per case after `2000` warmup requests.
- Default `max_edits = 1`, output buffer `65536` bytes; `m2` cases use
  `max_edits = 2`, matching the Android app policy for words of 6+ letters.
- Each case reports min / p50 / p95 / p99 / max in microseconds plus a byte
  checksum of the returned output(s).
- Sanity checks run before timing: invalid pack directory `-1`, invalid handle
  `-1`, `NULL` out-handle `-1`, small buffer `-2` (buffer untouched; probe is
  the first timed case of the selected table), invalid UTF-8 `-1`.
- "pulse" cases are the two-call alternative for one keystroke:
  `predict` + `autocorrect` as two separate C ABI calls versus one fused
  `teclado_blood_suggest` call.

### Environment

```text
uname: Linux 7.3.9-200.fc44.x86_64 x86_64
cpu: AMD RYZEN AI MAX+ 392 w/ Radeon 8060S
blood: blood 0.0.21 (#ecd70744, store vintage #84dcf744)
host lib_sha256: 7d11cfa26bcc288ff4e74539b02c50f7688c97275b526cc3190b266a4a2d6b79
clock: CLOCK_MONOTONIC; warmup=2000; N=20000; default_max_edits=1; out_cap=65536
checks: invalid-pack=-1 invalid-handle=-1 null-out-handle=-1 small-buffer=-2 invalid-utf8=-1 ok
```

### Build and run commands

```sh
# host shared library from teclado_blood_core/ (reused from the K5d host build; core unchanged)
blood --db <tmp-db> build teclado_blood_core --emit cdylib \
  --emit-header <tmp>/teclado_blood.h -o <tmp>/libteclado_blood_host.so

# harness (the header and library paths were in the temp build directory)
clang -std=c11 -O2 -Wall -Wextra -Werror -I<tmp> eval/latency_bench.c \
  <tmp>/libteclado_blood_host.so -Wl,-rpath,<tmp> -o <tmp>/latency_bench

# run (pack directory must be absolute; one run per pack)
<tmp>/latency_bench /path/to/teclado_blood_core/packs/es \
  7d11cfa26bcc288ff4e74539b02c50f7688c97275b526cc3190b266a4a2d6b79 \
  'blood 0.0.21 (#ecd70744, store vintage #84dcf744)'
<tmp>/latency_bench /path/to/teclado_blood_core/packs/en \
  7d11cfa26bcc288ff4e74539b02c50f7688c97275b526cc3190b266a4a2d6b79 \
  'blood 0.0.21 (#ecd70744, store vintage #84dcf744)'
<tmp>/latency_bench /path/to/teclado_blood_core/packs/ru \
  7d11cfa26bcc288ff4e74539b02c50f7688c97275b526cc3190b266a4a2d6b79 \
  'blood 0.0.21 (#ecd70744, store vintage #84dcf744)'
```

## Results (microseconds)

### ES 0.2.1

```text
case                                     min_us     p50_us     p95_us     p99_us     max_us             checksum
predict h                                63.900     68.177     71.755     81.713    256.852             84720000
predict hol                              42.380     43.001     48.151     52.980    110.697            186460000
predict xqz                              47.058     47.319     49.783     54.483     87.144                    0
autocorrect perrro                      450.985    459.662    467.337    481.363   1472.362             11040000
autocorrect perrro m2                   825.759    838.653    849.433    856.437   1444.820             11040000
autocorrect hola                          0.510      0.521      0.521      0.531      2.985                    0
next_words son recomendaciones           22.603     23.043     24.776     28.544     44.202             47740000
suggest want=0 hol                       52.388     52.679     57.718     61.405    101.019            187880000
suggest want=1 hol                      214.492    220.253    225.263    234.159    336.040            194600000
suggest want=0 perrro                    70.893     71.394     74.400     79.800    115.657              1420000
suggest want=1 perrro                   526.357    542.578    551.374    571.231   1276.474             12460000
suggest want=1 perrro m2                906.590    921.138    931.427    938.901   1640.938             12460000
pulse predict+autocorrect hol           208.882    211.687    216.296    224.731    264.186            193180000
pulse suggest want=1 hol                208.862    214.131    223.409    229.150    337.192            194600000
pulse predict+autocorrect perrro        524.414    536.706    548.659    557.555   1110.092             11040000
pulse suggest want=1 perrro             524.143    537.398    547.788    561.723   1472.902             12460000
pulse suggest want=1 perrro m2          895.710    913.784    927.620    946.084   2221.216             12460000
```

### EN 0.1.0

```text
case                                     min_us     p50_us     p95_us     p99_us     max_us             checksum
predict h                                83.988     85.340     92.233    100.448    307.346             69440000
predict hel                              44.303     49.593     52.057     57.358    125.816            125040000
predict xqz                              43.762     48.942     51.397     56.466    177.363                    0
autocorrect helllo                      484.839    491.632    498.274    507.843   1143.344             10640000
autocorrect helllo m2                   842.560    854.222    864.922    871.424   1140.408             10640000
autocorrect hello                         0.450      0.461      0.471      0.471     18.294                    0
next_words thank you                     21.099     21.891     23.655     26.870     57.508             15820000
suggest want=0 hel                       49.392     54.593     56.676     60.393     80.722            126460000
suggest want=1 hel                      245.661    255.599    264.697    298.650   1559.274            130560000
suggest want=0 helllo                    73.798     74.219     77.045     81.533    106.981              1420000
suggest want=1 helllo                   568.536    580.309    588.904    599.714   1537.263             12060000
suggest want=1 helllo m2                927.309    945.423    959.119    971.281   2139.984             12060000
pulse predict+autocorrect hel           246.071    257.653    265.959    285.325    715.391            129140000
pulse suggest want=1 hel                244.759    248.917    255.809    265.247    353.924            130560000
pulse predict+autocorrect helllo        567.985    582.081    590.858    601.589   1819.342             10640000
pulse suggest want=1 helllo             565.561    580.198    590.577    607.579   1756.093             12060000
pulse suggest want=1 helllo m2          929.463    943.058    954.400    962.676   1214.438             12060000
```

### RU 0.1.0

```text
case                                     min_us     p50_us     p95_us     p99_us     max_us             checksum
predict п                              504.365    513.563    519.945    530.145    710.362            462840000
predict прив                            57.137     62.678     65.303     70.011    101.681            591240000
predict ъъъ                             59.291     59.752     62.377     66.134     91.722                    0
autocorrect приветт                    684.824    695.244    705.703    713.698   1504.161             44840000
autocorrect приветт m2                1208.367   1228.664   1244.945   1258.580   2705.975             44840000
autocorrect привет                       0.631      0.641      0.651      0.652      4.078                    0
next_words как дела                     20.548     22.923     24.876     28.413    110.046              6800000
suggest want=0 прив                      62.317     67.396     69.881     73.508    109.636            592660000
suggest want=1 прив                     335.369    343.144    349.936    359.454    423.474            615220000
suggest want=0 приветт                   68.107     68.979     72.186     76.103     93.445              1420000
suggest want=1 приветт                  778.220    793.859    803.066    811.562   2011.202             46260000
suggest want=1 приветт m2              1311.520   1334.002   1349.050   1358.708   2681.830             46260000
pulse predict+autocorrect прив          328.466    338.465    347.923    356.850   1051.893            613800000
pulse suggest want=1 прив               330.240    340.248    346.560    357.250    953.368            615220000
pulse predict+autocorrect приветт       784.411    797.195    808.306    816.001   1173.792             44840000
pulse suggest want=1 приветт            778.770    794.220    806.492    817.534   2121.650             46260000
pulse suggest want=1 приветт m2        1316.740   1331.568   1346.235   1354.170   1548.204             46260000
```

## Notes from the measured run

- All three tables share the same host binary (`7d11cfa2...`) and Blood toolchain
  (core source unchanged), so differences are the pack size and script.
- ES p50 values match the K5d baseline in shape: `predict hol` 43.00 us,
  `suggest want=1 hol` 220.25 us, `suggest want=1 perrro m2` 921.14 us; worst
  p95 is 931.43 us (`suggest want=1 perrro m2`). Checksums equal the K5d
  baseline for the same cases.
- EN (26,207 words, 30,049 n-grams) is close to ES: `predict hel` p50 49.59 us,
  `suggest want=1 hel` 255.60 us, worst p95 959.12 us (`suggest want=1 helllo m2`).
  `predict h` is slightly slower than ES (85.34 us vs 68.18 us), consistent with
  the larger prefix bucket for `h`.
- RU (26,152 words, 30,043 n-grams, 742,753 B n-grams) is the most expensive
  pack because Cyrillic words are 2 bytes per scalar in UTF-8 and the folded
  tables are wider: `predict п` p50 513.56 us (short prefix over a large bucket),
  `predict прив` 62.68 us, `suggest want=1 приветт` 793.86 us, worst p95
  1.35 ms (`suggest want=1 приветт m2`). Even the worst p95 stays far below
  50 ms.
- `suggest` with `want_autocorrect = 0` only runs the prefix scan, while
  `want = 1` adds a full lexicon scan for autocorrection; the fused
  `suggest(want=1)` pulse is close to the separate two-call
  `predict` + `autocorrect` pulse.
- `autocorrect` of an already valid word stays at 0.5-0.7 us because it exits
  before the lexicon scan.
- Checksums differ between `predict` and `suggest` outputs because the
  `suggest` wire includes the `=` header line (see `PACK_FORMAT.md`).
- These are host x86_64 numbers; Android arm64 device latency was not measured
  (the x86_64 emulator uses the stub native library and does not run
  prediction). Requests are issued on the engine's single background thread, so
  the keyboard UI never blocks on them, but the host cost is documented as a
  risk for low-end devices and future optimization work.
