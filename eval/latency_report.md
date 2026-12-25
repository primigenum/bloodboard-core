# Latency benchmark report (host x86_64, not an Android device)

Measured 2026-12-25 with the Blood 0.0.21 toolchain and the host build of
`libteclado_blood.so` (x86_64), against `packs/es` 0.2.2 (25,509 words,
30,075 n-grams; `lexicon.txt` 302,352 B, `ngrams.txt` 447,171 B, pack zip
253,027 B), `packs/en` 0.1.0 (26,207 words, 30,049 n-grams; `lexicon.txt`
305,464 B, `ngrams.txt` 461,450 B, pack zip 273,436 B) and `packs/ru` 0.1.0
(26,152 words, 30,043 n-grams; `lexicon.txt` 511,646 B, `ngrams.txt` 742,753 B,
pack zip 307,024 B). This is a host x86_64 measurement, **not** an Android
device measurement; it does not claim device latency.

## Harness

- Source: `eval/latency_bench.c` (C11, depends only on the generated header and
  the shared library).
- Case tables are selected from the pack directory suffix (`/es`, `/en`, `/ru`):
  the ES table uses Spanish probes including `suggest_ex` cases (`vion`,
  `vion` with `prev = un`, `holamundo` want 1 and 0, `vamosalacasa`,
  `porejemplo`, and the valid long word `recomendaciones`), the EN table uses
  English probes (`hel`, `hello`, `helllo`, `helllo m2`,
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
  small-buffer and UTF-8 checks run for both `suggest` and `suggest_ex`.
- "pulse" cases are the two-call alternative for one keystroke:
  `predict` + `autocorrect` as two separate C ABI calls versus one fused
  `teclado_blood_suggest` call.

### Environment

```text
uname: Linux 7.3.9-200.fc44.x86_64 x86_64
cpu: AMD RYZEN AI MAX+ 392 w/ Radeon 8060S
blood: blood 0.0.21 (#ecd70744, store vintage #84dcf744)
host lib_sha256: 79c4d46603a57a86a802ed7ff238254b779a2c37dc64ceb0376b3e37bc833093
clock: CLOCK_MONOTONIC; warmup=2000; N=20000; default_max_edits=1; out_cap=65536
checks: invalid-pack=-1 invalid-handle=-1 null-out-handle=-1 small-buffer=-2 invalid-utf8=-1 (suggest and suggest_ex) ok
```

### Build and run commands

```sh
# host shared library from teclado_blood_core/
blood --db <tmp-db> build teclado_blood_core --emit cdylib \
  --emit-header <tmp>/teclado_blood.h -o <tmp>/libteclado_blood_host.so

# harness (the header and library paths were in the temp build directory)
clang -std=c11 -O2 -Wall -Wextra -Werror -I<tmp> eval/latency_bench.c \
  <tmp>/libteclado_blood_host.so -Wl,-rpath,<tmp> -o <tmp>/latency_bench

# run (pack directory must be absolute; one run per pack)
<tmp>/latency_bench /path/to/teclado_blood_core/packs/es \
  79c4d46603a57a86a802ed7ff238254b779a2c37dc64ceb0376b3e37bc833093 \
  'blood 0.0.21 (#ecd70744, store vintage #84dcf744)'
<tmp>/latency_bench /path/to/teclado_blood_core/packs/en \
  79c4d46603a57a86a802ed7ff238254b779a2c37dc64ceb0376b3e37bc833093 \
  'blood 0.0.21 (#ecd70744, store vintage #84dcf744)'
<tmp>/latency_bench /path/to/teclado_blood_core/packs/ru \
  79c4d46603a57a86a802ed7ff238254b779a2c37dc64ceb0376b3e37bc833093 \
  'blood 0.0.21 (#ecd70744, store vintage #84dcf744)'
```

## Results (microseconds)

### ES 0.2.2

```text
case                                     min_us     p50_us     p95_us     p99_us     max_us             checksum
predict h                                98.024    100.138    104.105    121.457   1103.499             84720000
predict hol                              78.157     83.908     87.193     95.209    221.645            186460000
predict xqz                              78.587     85.811     88.987    100.068    223.599                    0
autocorrect perrro                      455.163    462.237    471.985    497.573   1391.811             11040000
autocorrect perrro m2                   830.036    840.356    857.499    891.682   1832.387             11040000
autocorrect hola                          0.520      0.531      0.541      0.541     13.886                    0
next_words son recomendaciones           22.723     23.334     25.397     30.648    191.739             47740000
suggest want=0 hol                       83.186     89.337     92.603    100.579    227.597            187880000
suggest want=1 hol                      251.411    254.988    262.552    274.034    422.132            194600000
suggest want=0 perrro                   111.219    112.401    117.290    124.463    178.986              1420000
suggest want=1 perrro                   571.341    581.410    592.241    606.368   1141.040             12460000
suggest want=1 perrro m2                946.064    957.877    970.581    985.759   2456.167             12460000
suggest_ex vion                         321.272    327.384    334.186    344.577    551.213             83340000
suggest_ex vion prev un                 322.004    329.798    339.447    350.588    544.350             83520000
suggest_ex holamundo                    709.881    744.817    773.891    799.700   2012.775             29620000
suggest_ex holamundo want=0             126.648    138.219    143.389    151.303    374.121             29620000
suggest_ex vamosalacasa                 397.355    449.803    466.695    481.784   1738.621             36980000
suggest_ex porejemplo                   649.809    679.114    699.171    714.210   1596.394             32420000
suggest_ex recomendaciones               76.123     81.894     90.069     92.864    137.839             39020000
pulse predict+autocorrect hol           258.175    264.657    271.058    282.620    622.037            193180000
pulse suggest want=1 hol                246.883    262.583    268.203    278.773    417.964            194600000
pulse predict+autocorrect perrro        572.674    582.593    593.032    604.584   1184.531             11040000
pulse suggest want=1 perrro             571.261    581.410    595.166    622.327   1854.448             12460000
pulse suggest want=1 perrro m2          947.006    964.418    976.472    995.036   2054.703             12460000
```

### EN 0.1.0

```text
case                                     min_us     p50_us     p95_us     p99_us     max_us             checksum
predict h                               120.086    121.207    127.580    152.766    399.269             69440000
predict hel                              86.673     87.674     91.051     97.353    731.922            125040000
predict xqz                              81.303     87.033     90.730     98.384    170.399                    0
autocorrect helllo                      489.548    497.312    504.486    516.058    774.963             10640000
autocorrect helllo m2                   851.938    862.528    874.050    895.579   1789.826             10640000
autocorrect hello                         0.470      0.481      0.481      0.490     12.954                    0
next_words thank you                     21.460     22.241     23.955     27.161     44.383             15820000
suggest want=0 hel                       82.014     84.138     87.384     92.443    180.759            126460000
suggest want=1 hel                      293.130    301.205    307.266    321.904    639.379            130560000
suggest want=0 helllo                   123.201    128.721    134.442    138.891    322.384              1420000
suggest want=1 helllo                   620.393    633.598    645.150    660.789   1425.763             12060000
suggest want=1 helllo m2                998.543   1010.786   1025.062   1051.432   2686.989             12060000
pulse predict+autocorrect hel           300.714    310.062    316.183    323.327    491.411            129140000
pulse suggest want=1 hel                298.410    309.861    315.502    326.924    497.463            130560000
pulse predict+autocorrect helllo        620.213    634.319    651.402    671.630   1738.080             10640000
pulse suggest want=1 helllo             622.237    636.253    652.494    751.549   1316.860             12060000
pulse suggest want=1 helllo m2         1000.106   1012.579   1034.590   1080.857   2286.307             12060000
```

### RU 0.1.0

```text
case                                     min_us     p50_us     p95_us     p99_us     max_us             checksum
predict п                              545.513    560.521    566.312    576.020    852.098            462840000
predict прив                            96.571    104.436    120.116    124.233    174.658            591240000
predict ъъъ                             92.744     98.745    103.734    109.906    171.341                    0
autocorrect приветт                    694.763    703.620    712.676    729.027   1267.377             44840000
autocorrect приветт m2                1229.095   1243.202   1265.814   1283.587   1943.044             44840000
autocorrect привет                       0.651      0.671      0.682      0.692      2.905                    0
next_words как дела                     23.805     24.586     26.069     28.483     47.218              6800000
suggest want=0 прив                     104.386    105.518    108.784    114.264    193.092            592660000
suggest want=1 прив                     370.124    380.894    388.839    406.502    975.719            615220000
suggest want=0 приветт                   124.944    131.817    136.196    142.758    197.581              1420000
suggest want=1 приветт                   834.004    849.784    860.855    876.003   1588.439             46260000
suggest want=1 приветт m2               1368.597   1391.870   1405.796   1427.367   2179.026             46260000
pulse predict+autocorrect прив          371.227    385.954    427.632    551.304   2266.521            613800000
pulse suggest want=1 прив               372.339    382.247    389.831    400.441    738.625            615220000
pulse predict+autocorrect приветт       836.408    847.670    860.363    870.362   1331.577             44840000
pulse suggest want=1 приветт            830.497    844.544    857.899    877.856   1963.933             46260000
pulse suggest want=1 приветт m2        1357.586   1381.040   1397.961   1419.282   2884.059             46260000
```

## Notes from the measured run

- All three tables share the same host binary (`79c4d466...`) and Blood toolchain;
  differences are the pack size, script and host scheduling. EN/RU output
  checksums are unchanged from the 2026-12-24 report (same pack data); ES
  checksums changed because the 0.2.2 pack changed the lexicon/`ñ` fold.
- ES 0.2.2: `predict hol` p50 83.91 us, `suggest want=1 hol` 254.99 us,
  `suggest want=1 perrro m2` 957.88 us (p95 970.58 us). `suggest_ex` p95:
  `vion` 334.19 us (prev `un` 339.45 us), `holamundo` 773.89 us,
  `holamundo want=0` 143.39 us, `vamosalacasa` 466.70 us, `porejemplo`
  699.17 us, valid long word `recomendaciones` 90.07 us. The worst new p95 is
  0.774 ms (`holamundo`), under the 5 ms target (ceiling 50 ms) and below the
  old `suggest want=1 perrro m2` p95 (970.58 us) in the same run; compared with
  the old `suggest want=1` p95 of 592.24 us for `perrro` it is 1.31x, not >2x.
- EN (26,207 words, 30,049 n-grams): `suggest want=1 hel` p95 307.27 us, worst
  p95 1.034 ms (`suggest want=1 helllo m2`).
- RU (26,152 words, 30,043 n-grams, 742,753 B n-grams) is the most expensive
  pack because Cyrillic words are 2 bytes per scalar in UTF-8: `predict п` p50
  560.52 us, `suggest want=1 приветт` 860.86 us, worst p95 1.406 ms
  (`suggest want=1 приветт m2`). Even the worst p95 stays far below 50 ms.
- `suggest` with `want_autocorrect = 0` only runs the prefix scan, while
  `want = 1` adds the correction scan; `suggest_ex` adds correction candidates
  and (for unknown glued tokens) the bounded split DP. `holamundo want=0`
  skips the correction scan but still runs the split DP.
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
