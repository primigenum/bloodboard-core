# K25b - interpolacion de `next_words` y fallback unigrama

Fecha: 2026-12-27. Repo: `teclado_blood_core` (working tree sin commits, con los cambios previos de K21/K22 y K25a -K25a/K25b-. Tarea K25b segun el brief y el plan. Packs y `catalog.json` intactos; C ABI y header sin cambios.

## 1. Motor y constantes

`src/engine.blood` (`Engine.next_words` y helpers privados):

- Contextos: trigrama `(prev, current)`, bigrama `(current)` si `current` no esta vacio; si `current` esta vacio, bigrama `(prev)`. Los textos se pliegan con la tabla `fold` del pack.
- Candidatos: union por texto exacto de las filas de `ngrams.txt` de los contextos activos (hasta `NEXT_MAX_ROWS = 32` filas por contexto, por peso descendente y texto ascendente; se recorre el contexto completo para el total de peso, no solo las filas truncadas).
- Puntuacion por interpolacion lineal, mismas constantes que `predict_folded_ctx`:
  - `CTX_LAMBDA_TRIGRAM = 0.65`, `CTX_LAMBDA_BIGRAM = 0.25`, `CTX_LAMBDA_UNIGRAM = 0.10`, `CTX_SCORE_SCALE = 1e9`.
  - `score = (L3 * w_tri/T3 + L2 * w_big/T2 + L1 * freq/total) / active`, con `active` = suma de lambdas de los ordenes activos (renormaliza si falta trigrama o bigrama). Desempate por texto ascendente; truncado a `max_suggestions` (0 -> vacio).
- Fallback determinista: si `T3 == 0 && T2 == 0` devuelve hasta `max_suggestions` unigramas del lexico del pack (una superficie por clave plegada: mayor `freq`, luego texto ascendente; orden por `freq` descendente y texto ascendente). `empty_rate` pasa a 0 % en ES/EN/RU.
- Fusion aprendida acotada (`merge_learned_next`): solo con personalizacion activa y filas aprendidas; presupuesto = total de peso del contexto del pack (o `MAX_LEARNED_WEIGHT` si el pack no tiene filas); las filas se toman por peso descendente y clave ascendente, contribucion efectiva `min(weight, restante)`, maximo `NEXT_MAX_ROWS` filas, suma saturada (`sat_add_u64`) y emparejando por `fold(text) == next_key`; el total del contexto se incrementa con la masa efectiva. Una fila aprendida no puede tapar el bigrama/trigrama del pack.
- Rendimiento: los helpers reciben `Vec<Ngram>`, `Vec<LexWord>`, `Vec<LearnedNgram>`, `Vec<RulePair>` en lugar de copiar `Engine`; `fold_from_scalars`/`fold_with_scalars` decodifican la tabla `fold` una vez por llamada (equivalente a `RuleSet.fold`); `merge_learned_next` solo se invoca con aprendizaje activo.
- `rank_next` (sin uso tras el cambio) eliminado; `collect_next`/`ctx_collect` intactos (`suggest_ex_ctx` no cambia).

## 2. Tests Blood

`blood test teclado_blood_core --frozen`: **63/63** (58 previos + 5 nuevos en `src/engine_tests.blood`):

1. `next_words interpolates trigram bigram and unigram probabilities`
2. `next_words unknown or empty contexts fall back to deterministic unigrams`
3. `next_words learned rows fuse boundedly without hiding pack context`
4. `next_words keeps saturation and heavy learned contexts bounded`
5. `next_words tie breaks by text and honors max_suggestions`

Ajustes minimos de aserciones que contradician el nuevo contrato (documentados como desviacion de perimetro): `src/pack_tests.blood` (longitud de `next_words("son","recomendaciones")` en ES real), `src/cabi_tests.blood` (fallback `c_next_words("","Xkopr")` = 30 bytes `"de\n"`) y `eval/run_eval.blood` (3 casos `next_words unknown context returns empty` -> fallback de unigramas por idioma).

## 3. Heldout decontaminado ES/EN/RU (antes/despues)

Datos: `eval/predictions/data/{es,en,ru}/heldout.tsv` (sha256 `f5c0171d…`, `0f7cb604…`, `5b1f052d…`); packs ES 0.2.3 / EN 0.1.0 / RU 0.1.0 sin tocar. Lib host baseline K25a `268628c1…`; lib host K25b `d0895e2a8c4dc902f17f9f371e8583bc3fb36a5d6413f4f9fc285ad5d33b97a2` (595.168 B). Resultados nuevos: `eval/predictions/nextword-k25b/{es,en,ru}/metrics.json` y `report.md` (label `k25b-interp-decontam`).

| Idioma | Modo | Variante | Pares | top1 | top3 | recall@5 | recall@10 | MRR | empty_rate | cobertura |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| es | bigrama | baseline | 18005 | 11,697 | 19,961 | 24,193 | 30,397 | 0,1713 | 9,575 % | 90,425 % |
| es | bigrama | K25b | 18005 | **12,174** | **20,789** | **25,704** | **33,285** | **0,1811** | **0,000 %** | 90,425 % |
| es | trigrama | baseline | 14860 | 14,973 | 23,452 | 27,423 | 32,463 | 0,2030 | 9,065 % | 90,935 % |
| es | trigrama | K25b | 14860 | **15,599** | **25,236** | **30,410** | **37,840** | **0,2200** | **0,000 %** | 90,935 % |
| en | bigrama | baseline | 55636 | 9,568 | 16,408 | 19,757 | 24,549 | 0,1395 | 18,024 % | 81,976 % |
| en | bigrama | K25b | 55636 | **10,145** | **18,019** | **22,054** | **28,269** | **0,1531** | **0,000 %** | 81,976 % |
| en | trigrama | baseline | 45575 | 11,024 | 17,303 | 20,360 | 23,996 | 0,1495 | 17,731 % | 82,269 % |
| en | trigrama | K25b | 45575 | **11,607** | **19,546** | **23,910** | **30,166** | **0,1689** | **0,000 %** | 82,269 % |
| ru | bigrama | baseline | 36902 | 8,626 | 14,005 | 16,728 | 20,229 | 0,1207 | 21,706 % | 78,294 % |
| ru | bigrama | K25b | 36902 | **9,284** | **15,734** | **19,072** | **23,356** | **0,1345** | **0,000 %** | 78,294 % |
| ru | trigrama | baseline | 28023 | 9,810 | 14,859 | 17,161 | 19,784 | 0,1289 | 24,541 % | 75,459 % |
| ru | trigrama | K25b | 28023 | **10,620** | **17,264** | **20,712** | **25,029** | **0,1491** | **0,000 %** | 75,459 % |

Cobertura y acierto de trigrama no cambian (`trigram_context_hit_pairs`: es 7226 / fallback 6287, en 14173 / 23321, ru 7750 / 13396); `fallback_pairs` y empates por texto son deterministas. `pairs`, `context_present_pct` y `target_in_lexicon_pct` coinciden con los de K25a.

Mejora relativa frente al baseline (total de pares; denominador honesto):

| Idioma | Modo | top1 | top3 | recall@5 | recall@10 | MRR |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| es | bigrama | +4,1 % | +4,1 % | +6,2 % | +9,5 % | +5,7 % |
| es | trigrama | +4,2 % | +7,6 % | +10,9 % | +16,6 % | +8,4 % |
| en | bigrama | +6,0 % | +9,8 % | +11,6 % | +15,2 % | +9,8 % |
| en | trigrama | +5,3 % | +13,0 % | +17,4 % | +25,7 % | +12,9 % |
| ru | bigrama | +7,6 % | +12,3 % | +14,0 % | +15,5 % | +11,4 % |
| ru | trigrama | +8,3 % | +16,2 % | +20,7 % | +26,5 % | +15,7 % |

## 4. Suite negativa/valida `auto`

`eval/predictions/auto-k25b/{es,en,ru}/auto-suite.json` (misma semilla 20261225 y datos que K25a). El JSON es identico al baseline salvo `lib_sha256` (sustituido por `d0895e2a…`): `suggest_ex`/`suggest_ex_ctx` no cambiaron.

| Idioma | oneEdit autoBAD | twoEdit autoBAD | validExact badAuto | validStripped badAuto | validTildes badAuto | splits exactos | teclas/bits oneEdit | teclas/bits twoEdit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| es | 31/500 (6,20 %) | 31/300 (10,33 %) | 0 | 0 | 0 | 199/200 | 310 / 1474,02 | 19 / 90,34 |
| en | 33/500 (6,60 %) | 25/300 (8,33 %) | 0 | 0 | - | 200/200 | 318 / 1494,74 | 30 / 141,01 |
| ru | 18/500 (3,60 %) | 24/300 (8,00 %) | 0 | 1 | - | 200/200 | 353 / 1780,67 | 26 / 131,15 |

`autoBAD` igual al baseline en los tres idiomas y grupos; validos danados iguales (ES/EN 0, RU 1); ahorro de teclas/bits identico.

## 5. Latencia host de `next_words`

Driver: `eval/latency_bench.c` compilado contra cada lib host (`-O2`, `warmup=2000`, `N=20000`, `CLOCK_MONOTONIC`). Evidencia: latencia baseline en `tb-k25/b/base/lat-base-{es,en,ru}.txt` y K25b en `tb-k25/b/new/lat-new-{es,en,ru}.txt`.

| Idioma | Caso | Baseline p95 (us) | K25b p95 (us) | Ratio p95 | Presupuesto 2x (us) | K25b p99 (us) | p99 <= 5 ms |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| es | `next_words son recomendaciones` | 1,814 | 1,854 | 1,02x | 3,628 | 1,874 | si |
| en | `next_words thank you` | 0,731 | 0,862 | 1,18x | 1,462 | 0,872 | si |
| ru | `next_words как дела` | 0,841 | 1,172 | 1,39x | 1,682 | 1,182 | si |

Cumple p95 <= 2x baseline y p99 <= 5 ms en los tres idiomas. La primera version del ranking tenia p95 ES ~10,9 us por copias de `Engine` y re-decodificacion de la tabla `fold`; se corrigio con los helpers sobre slices y el plegado con escalares predecodificados.

## 6. Build, ABI y simbolos

Evidencia en `tb-k25/b/new/` (host) y `tb-k25/b/arm/` (arm64):

| Artefacto | Tamano | sha256 | Notas |
| --- | ---: | --- | --- |
| Host `libteclado_blood_host.so` (Blood 0.0.23) | 595.168 B | `d0895e2a8c4dc902f17f9f371e8583bc3fb36a5d6413f4f9fc285ad5d33b97a2` | `nm -D --defined-only`: 19 simbolos (`new/symbols.txt`) |
| Host `teclado_blood.h` | 3.444 B | `6ac566d188f429ba3bff63554c799ecd75736e270145e9b14ddf81b040c2505f` | identico al header de K22 |
| arm64 `libteclado_blood.so` (Blood 0.0.21 + NDK r28c) | 526.240 B | `a01efc97c8c51e08421675293db004dc505f9524b6b2a5160a33668e436650c5` | ELF aarch64 Android 28, stripped; 19 simbolos (`arm/symbols.txt`) |
| arm64 `teclado_blood.h` | 3.444 B | `6ac566d188f429ba3bff63554c799ecd75736e270145e9b14ddf81b040c2505f` | identico al header host |

No se copio ninguna lib a la app (K25f).

## 7. Gates y determinismo

- `blood --db <tmp> load .` ok, `check` ok, `lint teclado_blood_core` 0 findings.
- `blood --db <tmp> test teclado_blood_core --frozen`: 63/63 passed, 0 failed.
- `blood --db <tmp> run teclado_blood_core_eval.main`: 285/285 PASS (ES 182, EN 55, RU 48).
- `bun scripts/validate_packs.ts --zips build/packs`: 3 packs ok.
- Hashes de `packs/**`, `catalog.json`, `src/cabi.blood`, `src/pack.blood`, `src/rules.blood`: identicos a los de antes de K25b; solo cambia `src/engine.blood` (mas tests/eval previstos).
- Determinismo: doble corrida de `eval_nextword.ts` y `auto_suite.ts` para ES/EN/RU en `tb-k25/b/rerun/`: `metrics.json` y `auto-suite.json` byte-identicos a los versionados.

## 8. Techo de los umbrales (medido, sin tocar packs)

Umbrales del brief no alcanzados con esta palanca y los packs actuales:

| Criterio | Umbral | Medido K25b | Base | Hueco |
| --- | ---: | ---: | ---: | ---: |
| ES trigrama top1 | 20 % | 15,599 | 14,973 | -4,40 pp |
| ES trigrama top3 | 30 % | 25,236 | 23,452 | -4,76 pp |
| ES trigrama MRR | 0,26 | 0,2200 | 0,2030 | -0,0400 |
| ES trigrama recall@10 | 40 % | 37,840 | 32,463 | -2,16 pp |
| ES bigrama top1 | 18 % | 12,174 | 11,697 | -5,83 pp |
| EN trigrama top1/top3/MRR | +15 % rel | +5,3 % / +13,0 % / +12,9 % | - | no |
| RU trigrama top1/top3/MRR | +15 % rel | +8,3 % / +16,2 % / +15,7 % | - | top1 no |

Explicacion del techo (medida offline con los mismos datos, `tb-k25/b/ceiling.txt` y `tb-k25/b/exp/ceiling-variants.txt`, sonda aproximada y lib real para lo autoritativo):

- Presencia del objetivo en el conjunto de candidatos ES trigrama (filas de `(prev2,prev1)` o `(prev1)` del pack, tope 32 filas): 6652/14860 = 44,8 % (trigrama 3108, bigrama 5986, union 6652). Un ranking perfecto sobre esos candidatos no puede superar ese techo de recall@10; el medido es 37,84 % (84,5 % del techo). El resto de pares (55,2 %) tiene una continuacion que el pack no contiene en esas filas.
- Inyectar los 10 unigramas mas frecuentes como candidatos extra (evaluado offline, no implementado por coste) cambia ES trigrama a top1 15,646 / top3 25,464 / recall@10 39,192 / MRR 0,2229: recall@10 sigue por debajo de 40 y top1/top3/MRR no se mueven. Descuento absoluto o Kneser-Ney (D=0,75) sobre los mismos candidatos dan top1 15,6 / top3 25,2-25,6 / recall@10 38,5-39,4 / MRR 0,221-0,223. Ninguna variante de ranking se acerca a 20/30/0,26.
- ES bigrama: objetivo en filas de `(prev1)` 7356/18005 = 40,9 % (union 7356); tope de recall@10 40,9 %, medido 33,29 %.
- EN/RU: presencia del objetivo en la union de candidatos 15237/45575 = 33,4 % (EN trigrama) y 7339/28023 = 26,2 % (RU trigrama); la mejora relativa de top1 queda limitada por la misma cobertura, aunque top3/MRR de RU y recall@10 de ambos ya superan o rozan +15 %.
- Referencia de calibracion: los umbrales ES del plan (20/30/0,26/40) quedan ~1,3-2,1 pp por encima del control raw ES K25a con la lib baseline (18,686/28,201/0,2459/37,875), mientras el split decontaminado es ~3,7 pp mas duro para el mismo motor (top1 14,973 vs 18,686). El control raw no se re-midio con la lib K25b en esta tarea.

Conclusion: el resultado real se entrega sin maquillar; para alcanzar los umbrales ES 20/30/0,26/40 hacen falta mas filas/cobertura de n-gramas en los packs (K25c, sujeto a 2 MiB/payload) o un reranker (K25e), no solo la interpolacion. `boss` decide si se acepta el medido o se recalibra el plan.

## 9. Desviaciones de perimetro y limitaciones

- Ediciones fuera de la lista estricta del brief (necesarias para mantener gates verdes con el nuevo contrato): `src/pack_tests.blood` (3 lineas), `src/cabi_tests.blood` (2 aserciones), `eval/run_eval.blood` (3 casos de contexto desconocido). No se toco `src/cabi.blood`, `src/pack.blood` ni `src/rules.blood`; no se anadio ningun ejemplo nuevo al C ABI.
- `PACK_FORMAT.md` describia el comportamiento antiguo (`next_words` vacio sin contexto): resuelto en la actualizacion de docs de `teclado_blood_core` previa al push (2026-12-28), que recoge el contrato K25b (interpolacion, `NEXT_MAX_ROWS=32`, fallback unigrama, `merge_learned_next`).
- `teclado_blood_core/AGENTS.md`/`README.md` mencionaban 58/58 tests; resuelto en la actualizacion de docs previa al push (2026-12-28): ahora reflejan 63/63 (45 base + 10 K14 + 3 K22a + 5 K25b) y los artefactos K25b.
- Metricas medidas solo en host x86_64; arm64 compilado pero sin ejecutar en dispositivo/emulador.
- `eval/predictions/nextword-k25b` y `auto-k25b` son resultados nuevos versionados; el baseline K25a y el control raw no se modificaron.

## 10. Reproduccion

Desde `teclado_blood_core/` con `CACHE=${CACHE:-$HOME/.cache/tmp/opencode}`, `B=$CACHE/tb-k25/b`:

```sh
blood --db "$B/blood.db" load .
blood --db "$B/blood.db" check
blood --db "$B/blood.db" lint teclado_blood_core
blood --db "$B/blood.db" test teclado_blood_core --frozen
blood --db "$B/blood.db" run teclado_blood_core_eval.main
blood --db "$B/blood.db" build teclado_blood_core --emit cdylib \
  --emit-header "$B/new/teclado_blood.h" -o "$B/new/libteclado_blood_host.so"
bun scripts/eval_nextword.ts --pack packs/es --heldout eval/predictions/data/es/heldout.tsv \
  --lib "$B/new/libteclado_blood_host.so" --lang es --label k25b-interp-decontam --out eval/predictions/nextword-k25b/es
bun scripts/eval_nextword.ts --pack packs/en --heldout eval/predictions/data/en/heldout.tsv \
  --lib "$B/new/libteclado_blood_host.so" --lang en --label k25b-interp-decontam --out eval/predictions/nextword-k25b/en
bun scripts/eval_nextword.ts --pack packs/ru --heldout eval/predictions/data/ru/heldout.tsv \
  --lib "$B/new/libteclado_blood_host.so" --lang ru --label k25b-interp-decontam --out eval/predictions/nextword-k25b/ru
bun scripts/auto_suite.ts --lib "$B/new/libteclado_blood_host.so" --pack packs/es --lang es --out eval/predictions/auto-k25b/es
bun scripts/auto_suite.ts --lib "$B/new/libteclado_blood_host.so" --pack packs/en --lang en --out eval/predictions/auto-k25b/en
bun scripts/auto_suite.ts --lib "$B/new/libteclado_blood_host.so" --pack packs/ru --lang ru --out eval/predictions/auto-k25b/ru
gcc -O2 -I"$B/new" eval/latency_bench.c -L"$B/new" -lteclado_blood_host -Wl,-rpath,"$B/new" -o "$B/new/latency_bench"
SHA=$(sha256sum "$B/new/libteclado_blood_host.so" | cut -d' ' -f1)
"$B/new/latency_bench" "$PWD/packs/es" "$SHA" "blood 0.0.23" > "$B/new/lat-new-es.txt"
# EN/RU analogos con packs/en, packs/ru
ANDROID_NDK_HOME=<ndk-r28c> "$HOME/.blood/toolchains/v0.0.21/blood" --db "$B/arm.db" load .
ANDROID_NDK_HOME=<ndk-r28c> "$HOME/.blood/toolchains/v0.0.21/blood" --db "$B/arm.db" build teclado_blood_core \
  --emit cdylib --emit-header "$B/arm/teclado_blood.h" --target android-arm64 -o "$B/arm/libteclado_blood.so"
bun scripts/validate_packs.ts --zips build/packs
```

Evidencia completa en `$CACHE/tb-k25/b/`: `evidence.txt`, `gates.txt`, `eval.txt`, `lat-timing.txt`, `ceiling.txt`, `packs_git.txt`, `diff-engine.txt`, `diff-engine_tests.txt`, `diff-run_eval.blood.txt`, `after_packs_hashes.txt`, `new/`, `arm/`, `base/`, `rerun/`.
