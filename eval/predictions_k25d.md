# K25d-core - evaluador offline de personalizacion y calibracion de filas aprendidas

Fecha: 2026-12-28. Repo: `teclado_blood_core`, rama `main` desde
`c60db64d0c73b6b4bae2ca3095e2119de22a777d` (working tree sin commits). Tarea K25d-core
segun brief `.opencode/briefs/K25d-core-calibracion-aprendizaje.md`. Packs, `catalog.json`,
`src/cabi.blood`, ABI y header sin cambios; `teclado_blood_app` sin tocar.

## 1. Entregables

- `scripts/eval_personalization.ts` (CLI; `parseArgs:53`, brazos clean/personalized/
  disabled y prueba negativa `:365-441`, salida `metrics.json`+`report.md`
  `:479-563`), sha256
  `515b8d8782c7733aba935a64a888ae0b3febaf8897e2c910543f9b6bb0974257`.
- `scripts/eval_personalization_lib.ts` (modulo sin CLI: tokenizer
  `makeTokenizer:42`, `parseHeldoutSentences:71`, hash de reparto `splitHash:91`,
  reparto y verificacion de disjuncion `splitHeldout:136`, alimentacion de historial
  `feedHistoryLearn:206`), sha256
  `099e527f1b9a7db8d04091756f549ebe969b6b414e2a3db92a9b00cae17a57b7`.
- `scripts/auto_suite.ts` con `--history <tsv>` y `--history-permille <1..999>`
  (defecto 500; bloque `personalization` solo con la bandera), sha256
  `1c865aec01a8765cd388cbde451de28a7e49cb07839f1d55dd882ce4be38ca2e`.
- `src/engine.blood` calibrado (`collect_next:547`, `bigram_weight:1342`), sha256
  `aae3c668fb2aca08027329bb6104fa98c137341b76d9e094d4b6a213c885f872`.
- `src/engine_tests.blood` con 2 tests nuevos (`history feeding policy replays
  deterministically:1422`, `contextual P bounds learned rows and mass:1454`) y la
  asercion de `bigram_weight` actualizada a la semantica nueva; total 65/65, sha256
  `3c615f8489fa84d4869cdacbcaaa6941da32ed3a1aac12bda11bb00980d9e756`.
- Resultados versionados en `eval/predictions/personalization/{es,en,ru}/`
  (`metrics.json`, `report.md` del evaluador; `auto-suite.json`, `auto-suite.md`
  personalizados).
- Docs en ingles: `PACK_FORMAT.md` (seccion de personalizacion), `README.md`
  (seccion de evaluacion/scripts y referencias), `AGENTS.md` (estructura, comandos,
  recuentos).

## 2. Metodo

- Entrada: `eval/predictions/data/{es,en,ru}/heldout.tsv` (`id<TAB>lang<TAB>sentence`)
  versionado. Tokenizacion identica a `eval_nextword.ts` (minusculas, apostrofo en
  `en`, `word_chars` del pack); texto normalizado por flujo de tokens unidos por
  espacio.
- Reparto determinista: por frase,
  `top32bits(sha256("blood-personalization-v1:" + id + ":" + sentence)) mod 1000 < history_permille`
  -> historial; resto -> evaluacion. `--history-permille` por defecto 500.
- Deduplicacion previa (supuesto reversible): las frases con el mismo flujo de
  tokens normalizado se colapsan (primera aparicion gana, mismo criterio que
  `prepare_nextword_eval.ts`) antes de repartir, para que variantes de puntuacion de
  una misma frase no caigan en lados opuestos y falseen la disjuncion. Se reportan
  `duplicate_normalized_dropped`, `overlap_normalized` y `disjoint`; el evaluador
  falla si `overlap_normalized > 0`.
- Alimentacion del historial: motor con `set_personalization(1)`; para cada frase
  del historial y tokens `t[0..n-1]`: para `i>=1` `learn("", t[i-1], t[i], 1)` y para
  `i>=2` `learn(t[i-2], t[i-1], t[i], 1)` (`delta=1`). Los argumentos al FFI se miden
  en bytes UTF-8 (`Uint8Array.length`), no en unidades de cadena.
- Brazos: **clean** (motor sin historial), **personalized** (mismo motor con
  historial), **disabled_after_history** (mismo motor con historial y
  `set_personalization(0)`). Prueba negativa integrada: `disabled_after_history`
  debe dar metricas identicas a `clean`; si no, el evaluador falla.
- Evaluacion: solo frases de evaluacion, mismas unidades y matching exacto de
  superficies en minusculas que `eval_nextword.ts`: bigrama
  `next_words(prev=t[i-1], current="")` objetivo `t[i]`; trigrama
  `next_words(prev=t[i-2], current=t[i-1])` objetivo `t[i]` (`i>=2`). Metricas top1,
  top3, recall@5, recall@10, MRR, empty_rate por unidad y combinadas, deltas
  absolutos/relativos personalized vs clean y tasa de cambio de top1.
- Salidas deterministas sin reloj ni rutas absolutas: `metrics.json` y `report.md`
  (hashes de pack, heldout, lib, transferencias; recuentos y sha256 por flujo).

## 3. Evidencia de entorno

- Lib host generada en evidencia:
  `blood --db $CACHE/blood.db build teclado_blood_core --emit cdylib --emit-header $CACHE/teclado_blood.h -o $CACHE/libteclado_blood_host.so`.
  `libteclado_blood_host.so`: 596512 bytes, sha256
  `b2de77345fc841f7a8d5b54e3f4f328385d9178bd686317b38a3e5262d6cc1a4`.
- Header `teclado_blood.h`: 3444 bytes, sha256
  `6ac566d188f429ba3bff63554c799ecd75736e270145e9b14ddf81b040c2505f` (identico al
  de K25b/K22).
- `nm -D` sobre la lib host: 19 simbolos `T` (5 helpers runtime
  `blood_cdylib_last_trap`, `blood_last_trap_code`, `blood_last_trap_msg`,
  `blood_thread_enter`, `blood_thread_leave` + 14 exports `teclado_blood_*`); ABI
  intacta.
- Packs (sin cambios): ES 0.2.3, EN 0.1.0, RU 0.1.0. Heldout sha256: ES
  `f5c0171d675298aff40452edd7dec53d3ef3dbb0e19ff7fa94f741f54f08f3c3`, EN
  `0f7cb60401a6aad1e8c87f5cf251e7af704a68c151f1ee07c28cdf7de898fe35`, RU
  `5b1f052defacd59e9502ae3dc1305a3ec1c15e33e4cf56a056fa68acbd1a2196`.
- Transferencia de historial sin rechazos tras la correccion de longitudes al FFI:
  ES 16124 llamadas (8833 bigram, 7291 trigram) accepted=16124 rejected=0; EN 50672
  (27854/22818) rejected=0; RU 32960 (18702/14258) rejected=0.

## 4. Comandos reproducibles

Con `CACHE=<evidence-dir>/tb-k25/d/core` (base de evidencia; no versionada) y
desde la raiz del repo:

```sh
blood --db $CACHE/blood.db load .
blood --db $CACHE/blood.db check
blood --db $CACHE/blood.db build teclado_blood_core --emit cdylib --emit-header $CACHE/teclado_blood.h -o $CACHE/libteclado_blood_host.so
bun scripts/eval_personalization.ts --pack packs/es --heldout eval/predictions/data/es/heldout.tsv --lib $CACHE/libteclado_blood_host.so --lang es --label k25d --out eval/predictions/personalization/es
bun scripts/eval_personalization.ts --pack packs/en --heldout eval/predictions/data/en/heldout.tsv --lib $CACHE/libteclado_blood_host.so --lang en --label k25d --out eval/predictions/personalization/en
bun scripts/eval_personalization.ts --pack packs/ru --heldout eval/predictions/data/ru/heldout.tsv --lib $CACHE/libteclado_blood_host.so --lang ru --label k25d --out eval/predictions/personalization/ru
bun scripts/auto_suite.ts --lib $CACHE/libteclado_blood_host.so --pack packs/es --lang es --out eval/predictions/personalization/es --history eval/predictions/data/es/heldout.tsv
bun scripts/auto_suite.ts --lib $CACHE/libteclado_blood_host.so --pack packs/en --lang en --out eval/predictions/personalization/en --history eval/predictions/data/en/heldout.tsv
bun scripts/auto_suite.ts --lib $CACHE/libteclado_blood_host.so --pack packs/ru --lang ru --out eval/predictions/personalization/ru --history eval/predictions/data/ru/heldout.tsv
```

## 5. Reparto y resultados `next_words`

Reparto (permille 500):

| Idioma | Entrada | Duplicados norm. eliminados | Historial frases/tokens | Evaluacion frases/tokens | Solape norm. | Disjunto | sha256 historial | sha256 evaluacion |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| es | 3145 | 0 | 1542 / 10375 | 1603 / 10775 | 0 | true | `9e19390b…` | `3e790bf6…` |
| en | 10061 | 1 | 5036 / 32890 | 5024 / 32803 | 0 | true | `f7d8199e…` | `7bdb14c9…` |
| ru | 8879 | 2 | 4444 / 23146 | 4433 / 22629 | 0 | true | `dd82e672…` | `8345d6fc…` |

### ES (`k25d`)

| Brazo | Unidad | Pares | top1 | top3 | recall@5 | recall@10 | MRR | empty |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| clean | bigram | 9172 | 11.99 | 21.02 | 25.68 | 33.31 | 0.1803 | 0.00% |
| clean | trigram | 7569 | 15.51 | 25.45 | 30.61 | 38.02 | 0.2202 | 0.00% |
| clean | combined | 16741 | 13.58 | 23.02 | 27.91 | 35.44 | 0.1984 | 0.00% |
| personalized | bigram | 9172 | 11.50 | 20.53 | 25.26 | 32.44 | 0.1749 | 0.00% |
| personalized | trigram | 7569 | 14.84 | 25.08 | 30.08 | 37.19 | 0.2140 | 0.00% |
| personalized | combined | 16741 | 13.01 | 22.59 | 27.44 | 34.59 | 0.1926 | 0.00% |
| disabled_after_history | combined | 16741 | 13.58 | 23.02 | 27.91 | 35.44 | 0.1984 | 0.00% |

Deltas personalized vs clean (puntos porcentuales absolutos; MRR absoluto): bigram
top1 -0.49, top3 -0.49, r@5 -0.41, r@10 -0.87, MRR -0.0055, top1 cambiado
2073/9172 (22.60%); trigram -0.67, -0.37, -0.53, -0.83, -0.0061, 1294/7569
(17.10%); combined top1 -0.57 (rel -4.22%), top3 -0.44, r@5 -0.47, r@10 -0.85,
MRR -0.0058, top1 cambiado 3367/16741 (20.11%).

### EN (`k25d`)

| Brazo | Unidad | Pares | top1 | top3 | recall@5 | recall@10 | MRR | empty |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| clean | bigram | 27779 | 9.90 | 18.01 | 22.11 | 28.33 | 0.1518 | 0.00% |
| clean | trigram | 22755 | 11.24 | 19.40 | 23.87 | 30.08 | 0.1663 | 0.00% |
| clean | combined | 50534 | 10.50 | 18.63 | 22.90 | 29.12 | 0.1583 | 0.00% |
| personalized | bigram | 27779 | 10.19 | 18.38 | 22.51 | 28.50 | 0.1551 | 0.00% |
| personalized | trigram | 22755 | 11.36 | 19.33 | 23.77 | 29.76 | 0.1664 | 0.00% |
| personalized | combined | 50534 | 10.72 | 18.81 | 23.08 | 29.07 | 0.1602 | 0.00% |
| disabled_after_history | combined | 50534 | 10.50 | 18.63 | 22.90 | 29.12 | 0.1583 | 0.00% |

Deltas: bigram top1 +0.30, top3 +0.38, r@5 +0.39, r@10 +0.18, MRR +0.0033, top1
cambiado 3441/27779 (12.39%); trigram +0.12, -0.07, -0.09, -0.32, +0.0001,
1811/22755 (7.96%); combined top1 +0.22 (rel +2.06%), top3 +0.18, r@5 +0.17,
r@10 -0.05, MRR +0.0019, top1 cambiado 5252/50534 (10.39%).

### RU (`k25d`)

| Brazo | Unidad | Pares | top1 | top3 | recall@5 | recall@10 | MRR | empty |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| clean | bigram | 18196 | 9.29 | 15.78 | 19.21 | 23.35 | 0.1346 | 0.00% |
| clean | trigram | 13763 | 10.54 | 17.37 | 20.93 | 25.13 | 0.1493 | 0.00% |
| clean | combined | 31959 | 9.83 | 16.46 | 19.95 | 24.12 | 0.1409 | 0.00% |
| personalized | bigram | 18196 | 9.10 | 15.42 | 18.84 | 22.92 | 0.1321 | 0.00% |
| personalized | trigram | 13763 | 10.53 | 17.07 | 20.68 | 24.77 | 0.1478 | 0.00% |
| personalized | combined | 31959 | 9.72 | 16.13 | 19.63 | 23.72 | 0.1388 | 0.00% |
| disabled_after_history | combined | 31959 | 9.83 | 16.46 | 19.95 | 24.12 | 0.1409 | 0.00% |

Deltas: bigram top1 -0.19, top3 -0.36, r@5 -0.36, r@10 -0.43, MRR -0.0025, top1
cambiado 2545/18196 (13.99%); trigram -0.01, -0.30, -0.25, -0.36, -0.0015,
1555/13763 (11.30%); combined top1 -0.12 (rel -1.18%), top3 -0.33, r@5 -0.31,
r@10 -0.40, MRR -0.0021, top1 cambiado 4100/31959 (12.83%).

Prueba negativa (`set_personalization(0)` con historial): pass en ES, EN y RU
(brazos `disabled_after_history` iguales a `clean`).

## 6. `autoBAD` clean vs personalized

`auto_suite.ts --history <heldout.tsv>` (mismos casos deterministas, semilla
20261225; el bloque `personalization` de `auto-suite.json` registra el reparto y la
alimentacion). Baseline clean: `eval/predictions/auto-k25b/{es,en,ru}/auto-suite.json`;
personalizado: `eval/predictions/personalization/{es,en,ru}/auto-suite.json`.

`autoBAD` por grupo (casos mal autocorregidos / total):

| Idioma | Grupo | Clean | Personalized |
| --- | --- | ---: | ---: |
| es | oneEdit | 31/500 | 31/500 |
| es | twoEdit | 31/300 | 31/300 |
| es | validExact | 0/200 | 0/200 |
| es | validStripped | 0/200 | 0/200 |
| es | validTildes | 0/200 | 0/200 |
| es | context (6 prev x 500) | 280/3000 | 280/3000 |
| es | contextCtx (6 prev x 500) | 280/3000 | 280/3000 |
| en | oneEdit | 33/500 | 33/500 |
| en | twoEdit | 25/300 | 25/300 |
| en | validExact | 0/200 | 0/200 |
| en | validStripped | 0/200 | 0/200 |
| en | context | 234/3000 | 234/3000 |
| en | contextCtx | 234/3000 | 234/3000 |
| ru | oneEdit | 18/500 | 18/500 |
| ru | twoEdit | 24/300 | 24/300 |
| ru | validExact | 0/200 | 0/200 |
| ru | validStripped | 1/200 | 1/200 |
| ru | context | 130/3000 | 130/3000 |
| ru | contextCtx | 130/3000 | 130/3000 |

Diferencias distintas de `lib_sha256` y del bloque `personalization`:

- ES: solo `context["que"].cNonEmpty` 475 -> 473; `autoBAD`, `autoCorrect`, validos y
  `badAutoKeystrokes` sin cambios.
- EN: solo `context["a"]` y `contextCtx["a"]` con `auto`/`autoCorrect` 368/324 ->
  369/325 y `autoBitsSaved` 1522.9425 -> 1527.6429 (`autoFalse` 44 sin cambios);
  total `autoCorrect` 1926 -> 1927. `autoBAD` sin cambios.
- RU: solo `context["и"].cNonEmpty` 481 -> 482; `autoBAD` sin cambios.

## 7. Calibracion del motor

Medido con el motor previo (historial de 500 permille) aparecieron dos defectos
concretos:

1. `collect_next` (usado por `suggest_ex_ctx` y los chips contextuales `C`) volcaba
   todas las filas aprendidas del contexto sin presupuesto ni limite de filas. Probe
   deterministico con 400 filas aprendidas `(z|de)`: 100 llamadas tardaban
   65054.5 ms y `P(m|de)` devolvia solo filas aprendidas (`has_pack_muy=false`,
   top1 `mzzaaa`); `suggest_ex_ctx` quedaba dominado por el historial.
2. `bigram_weight` sumaba linealmente cualquier fila aprendida de bigrama, incluso
   cuando el par no existia en el pack, creando contexto artificial que movia
   margenes de autocorreccion y costes de `S`. Con historial, grupos de contexto de
   `autoBAD` empeoraban (EN 234 -> 236, RU 130 -> 133; medido durante la calibracion,
   salida intermedia no versionada).

Cambios aplicados en `src/engine.blood`:

- `collect_next`: fusion acotada analoga a `merge_learned_next`: filas por peso
  descendente y `next_key` ascendente, maximo `NEXT_MAX_ROWS`, contribucion
  `min(weight, remaining)` con presupuesto inicial igual a la suma de pesos del pack
  del contexto (o `MAX_LEARNED_WEIGHT` si no hay filas de pack), suma saturada y
  emparejamiento por `next_key` (suma si existe, agrega si no). Despues del cambio,
  el probe tarda 5522.1 ms (100 llamadas) y `P(m|de)` incluye la fila del pack
  `muy` (top1 `mzzaaa`, top2 `mi`, ..., `muy` rank 4; `has_pack_muy=true`).
- `bigram_weight`: la fila aprendida solo amplifica un par que ya existe en el pack
  y se capa por el peso del pack (`min(learned, pack)`); no puede inventar soporte de
  contexto.
- Sin cambios en `LearnedNgram`, ABI, exports ni header.

Tests Blood nuevos/ajustados (`src/engine_tests.blood`):

- `history feeding policy replays deterministically`: alimenta el historial con el
  contrato bigrama+trigrama (`delta=1`) y comprueba filas y pesos resultantes.
- `contextual P bounds learned rows and mass`: fija `NEXT_MAX_ROWS`, presupuesto por
  total del pack y reparto `min(weight, remaining)` en `collect_next`.
- La asercion de `bigram_weight` pasa a `0` para un par ausente del pack y `pack +
  min(learned, pack)` para un par existente.

`PACK_FORMAT.md` actualiza solo la seccion de personalizacion con esta semantica.

## 8. No regresion con aprendizaje vacio y determinismo

- `eval_nextword.ts` ES con la lib K25d produce `metrics.json` identico al baseline
  `eval/predictions/nextword-k25b/es/metrics.json` salvo `label` y
  `harness.lib_sha256` (mismos pares y cifras: bigram top1 12.17, trigram top1
  15.60).
- `auto_suite.ts` ES clean (sin `--history`) produce `auto-suite.json` identico al
  baseline `eval/predictions/auto-k25b/es/auto-suite.json` salvo `lib_sha256`.
- Doble ejecucion de `eval_personalization.ts` para ES con el mismo `--out` es
  byte-identica en `metrics.json` y `report.md` (verificado con `diff -q`); EN y RU
  ejecutados una vez con la misma lib `b2de7734…`.
- Hash de resultados: `metrics.json` ES `f40443b3…`, EN `8a0e763e…`, RU `8f96c3de…`;
  `auto-suite.json` ES `1ce37829…`, EN `2a5e3c73…`, RU `f7ff2504…` (completos en
  `evidence.txt` de la evidencia).

## 9. Conclusion y decision

- Criterio del plan (top1/top3 personalizado al menos +5 puntos sobre clean): **no se
  cumple**. Medido: ES -0.57 top1 combinado, RU -0.12, EN +0.22. La personalizacion
  con historial de 500 permille mejora ligeramente EN (top1/top3/r@5/MRR) y empeora
  levemente ES y RU en `next_words`. Se documenta el numero real y no se fuerza
  ningun ajuste de `merge_learned_next` ni constantes de interpolacion.
- Criterio `autoBAD <= baseline clean` por idioma: **se cumple** en todos los grupos
  ES/EN/RU; el cambio de `bigram_weight` elimina el empeoramiento medido en grupos de
  contexto y el de `collect_next` elimina el dominio del historial en `suggest_ex_ctx`
  sin perder la ganancia de EN en `next_words`.
- Decision: se conservan los dos cambios acotados de `src/engine.blood`, los tests
  nuevos y la documentacion. Prueba negativa y no regresion con aprendizaje vacio
  verificadas; ABI y header intactos (19 simbolos).
