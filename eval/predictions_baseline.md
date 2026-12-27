# Baseline reproducible de predicciones (K25a)

Fecha: 2026-12-27. Repo: `teclado_blood_core` (working tree con los cambios previos de K22/K21 conservados;
motor, ABI, packs y `catalog.json` sin tocar). Herramientas: Blood 0.0.23 y Bun offline.
Host lib usada por todas las metricas: `libteclado_blood_host.so` 568.160 B sha256
`268628c1d0fd484678010caa9b24b5826a91a54ff4051cd2e52c420df654612f` (build host K22 en caché de evidencias;
se reconstruye con `blood --db <tmp-db> build teclado_blood_core --emit cdylib -o <tmp>/libteclado_blood_host.so`).
Packs medidos (sin cambios): ES 0.2.3, EN 0.1.0, RU 0.1.0; hashes en `eval/predictions/nextword/*/metrics.json`.

Scripts versionados nuevos o ampliados en esta tarea:

- `scripts/prepare_nextword_eval.ts`: opcion `--decontaminate-shingles` que descarta frases heldout que comparten
  algun shingle de 5 tokens (minusculas; EN pliega `’` a `'` y elimina apostrofos en los extremos, igual que
  `audit_nextword_leak.ts`) con el train; el train no cambia. `split.json` registra el bloque `decontamination`.
- `scripts/audit_nextword_leak.ts`: admite `--lang es|en|ru` (validacion explicita) y describe la regla de pack
  shipped sin version fija; la auditoria ya era generica por idioma.
- `scripts/eval_nextword.ts`: el `--pack` relativo se resuelve a absoluto para la ABI y `metrics.json` guarda la
  ruta tal cual se paso (`packs/es`), sin rutas locales absolutas.
- `scripts/auto_suite.ts`: suite negativa/valida `auto` determinista que sustituye al `k11_harness` ausente; semilla
  fija `20261225`, 1-edit (500), 2-edit (300), validos exactos (200), validos sin marcas (200), ES validos sin
  tildes (200), splits aleatorios (200) y el set 1-edit bajo 6 contextos previos con `suggest_ex` y `suggest_ex_ctx`.

## 1. Heldout decontaminado ES/EN/RU

Corpus Tatoeba CC BY 2.0 FR (no versionados en el repo; exportaciones rodantes identificadas por hash). Copias
locales usadas en `$CACHE/tb-k8a/spa_sentences.tsv`, `$CACHE/tb-k6/eng_sentences.tsv` y
`$CACHE/tb-k6/rus_sentences.tsv` (`CACHE=${CACHE:-$HOME/.cache/tmp/opencode}`).

| Idioma | Corpus | Corpus sha256 | Heldout raw | Raw sha256 | Descartadas por shingle | Heldout final | Final sha256 | Train sha256 |
| --- | --- | --- | ---: | --- | ---: | ---: | --- | --- |
| es | spa_sentences.tsv | `b69ab51865c97393adacec5a39acbaf1122f54d12f08929b0de354cffdda70e1` | 4046 | `511df8d87ec5369687fc2f20cdc47bc61d27b56c86b845c59ce470d87a711526` | 901 (22,27 %) | 3145 | `f5c0171d675298aff40452edd7dec53d3ef3dbb0e19ff7fa94f741f54f08f3c3` | `f2ae7fb592a00204ef57f776762118c5e4a066a2f5dbb45d53ce54a809abfcb9` |
| en | eng_sentences.tsv | `a7bc1d7e17573e704d7005958004c988eb1552de3f75b57a45b9e9044b10070f` | 18680 | `38b6356d80ed9a1fb26b033cf58355fb467a0820e5ed099e3cd37bcf0f3441ee` | 8619 (46,14 %) | 10061 | `0f7cb60401a6aad1e8c87f5cf251e7af704a68c151f1ee07c28cdf7de898fe35` | `986d573e55428f7c5be8d7ea2c50825dc4f82d937dcf2aa35cb6bf968accab79` |
| ru | rus_sentences.tsv | `d3589e38fb0618dae682a03d8e9ac8791bb0d6f7ac2abd473adb04b99e8e79f0` | 11274 | `8a6a8f8b3056c505832f29173155d60a6cca74eabc641769fabc2b1d6685213d` | 2395 (21,24 %) | 8879 | `5b1f052defacd59e9502ae3dc1305a3ec1c15e33e4cf56a056fa68acbd1a2196` | `47fc954050664a4d6642b7fcfbfe5f8de7bca73da8bd493295c30042444521fb` |

Regla: split determinista `sha256(frase) % 1000 < 9` de `prepare_nextword_eval.ts`, deduplicacion exacta previa y
filtro de decontaminacion con shingles de 5 tokens en minusculas (mismo criterio que ya usaba la auditoria ES de
K8a/K12c: `shared_5token_shingles_pct` y frases heldout con algun shingle compartido). En ES el split raw tenia
1841 shingles compartidos (12,77 %) y 901 frases (22,27 %) con fuga; en EN 22541 shingles y 8619 frases (46,14 %);
en RU 4603 shingles y 2395 frases (21,24 %). Tras el filtro la auditoria da 0 shingles compartidos por idioma.

Datos versionados en `eval/predictions/data/{es,en,ru}/`: `heldout.tsv`, `split.json` y `split.md`. El `train.tsv`
generado (24,0 / 108,1 / 91,5 MB) no se versiona por tamano; se regenera con el mismo comando y su hash figura en
`split.json` (tabla anterior). `split.json` registra `decontamination.raw_heldout_lines`, `dropped_lines`,
`kept_lines`, `shared_shingles_with_train` y hashes.

### Auditoria de fuga (decontaminada)

`eval/predictions/leak/{es,en,ru}/leak-audit.{json,md}`. Packs train-only usados para la auditoria:
ES `$CACHE/tb-k8a/pack_train_es` (lexicon `7aed7620…`, ngrams `9a1b9939…`; train hash coincide),
EN/RU construidos en evidencia con `build_pack_data.ts` sobre el train regenerado
(`pack_train_en` lexicon `94e07e86…` ngrams `17fa0b64…`; `pack_train_ru` lexicon `7775a210…` ngrams `04289b03…`).

| Idioma | Frases heldout | Shingles 5 compartidos con train | Frases exactas en train | Tokens solo-heldout | Pares bigrama | Fuga directa bigrama | Pares trigrama | Fuga directa trigrama | Fila shipped bigrama/trigrama |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| es | 3145 | 0/9099 (0,00 %) | 0 | 254 | 18005 | 16 pares/36 occ (0,200 %) | 14860 | 13/34 (0,229 %) | 62,55 % / 22,98 % |
| en | 10061 | 0/26449 (0,00 %) | 0 | 204 | 55636 | 0 (0 %) | 45575 | 0 (0 %) | 43,11 % / 9,75 % |
| ru | 8879 | 0/12537 (0,00 %) | 0 | 510 | 36902 | 1/1 (0,003 %) | 28023 | 0 (0 %) | 35,30 % / 8,96 % |

La fuga directa (`train_count < 3` en el par shipped-only) es minima: ES 0,200 % bigrama y 0,229 % trigrama
(pares que el pack shipped mino del export completo, igual que en K12c), EN 0 y RU 1 par (`нажми -> на`). El
efecto de tope de 30.000 filas se documenta en `leak-audit.json` (ES 15,157 % / 12,201 %; EN 0,113 % / 0,083 %;
RU 0,382 % / 0,211 %). Contextos curados sobrescritos: ES 4,16 % / 0,77 %, EN 7,90 % / 0,37 %, RU 12,35 % / 1,28 %.

## 2. Metricas next-word (heldout decontaminado)

`eval/predictions/nextword/{es,en,ru}/metrics.json` y `report.md` (API `teclado_blood_next_words`, coincidencia
exacta de superficie en minusculas; `empty_rate` = pares cuyo contexto devuelve 0 candidatos; cobertura =
`context_present_pct`, pares con contexto bigrama/trigrama conocido en el pack).

| Idioma | Modo | Pares | top1 | top3 | recall@5 | recall@10 | MRR | empty_rate | Cobertura | trigram hit / fallback |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| es | bigrama | 18005 | 11,697 | 19,961 | 24,193 | 30,397 | 0,1713 | 9,575 % | 90,425 % | - |
| es | trigrama | 14860 | 14,973 | 23,452 | 27,423 | 32,463 | 0,2030 | 9,065 % | 90,935 % | 7226 / 6287 |
| en | bigrama | 55636 | 9,568 | 16,408 | 19,757 | 24,549 | 0,1395 | 18,024 % | 81,976 % | - |
| en | trigrama | 45575 | 11,024 | 17,303 | 20,360 | 23,996 | 0,1495 | 17,731 % | 82,269 % | 14173 / 23321 |
| ru | bigrama | 36902 | 8,626 | 14,005 | 16,728 | 20,229 | 0,1207 | 21,706 % | 78,294 % | - |
| ru | trigrama | 28023 | 9,810 | 14,859 | 17,161 | 19,784 | 0,1289 | 24,541 % | 75,459 % | 7750 / 13396 |

Condicional a candidatos no vacios (mismo JSON): ES bigrama top1 12,935/top3 22,075/MRR 0,1895; ES trigrama
16,466/25,790/0,2233; EN bigrama 11,671/20,016/0,1702; EN trigrama 13,399/21,033/0,1817; RU bigrama
11,017/17,887/0,1541; RU trigrama 13,000/19,692/0,1708.

Control ES con el split raw de K8a/K12c (`eval/predictions/nextword/es-raw-control/`, heldout
`511df8d8…`, 4046 frases): bigrama pares 26063, top1 13,567, top3 22,488, recall@5 27,157, recall@10 33,837,
MRR 0,1943, empty 8,717 %, cobertura 91,283 %; trigrama pares 22017, top1 18,686, top3 28,201, recall@5 32,507,
recall@10 37,875, MRR 0,2459, empty 8,089 %, cobertura 91,911 %, trigram hit 11833 / fallback 8403. Coincide
exactamente con `eval/report.md` (K12c) y confirma que ni la lib ni el script alteran el control. La bajada de
metricas en ES decontaminado es efecto del split mas duro: se eliminan 901 frases (22,27 %) con shingles
compartidos con el train, que inflaban el solapamiento; los pares bajan de 26063/22017 a 18005/14860. Los
umbrales historicos de `eval/report.md` (trigrama top1 >= 14,539, top3 >= 21,838) se calibraron sobre el split raw
y siguen cumpliendose en decontaminado (14,973 / 23,452), pero el baseline para K25b/K25c pasa a ser el de esta
tabla y los objetivos de la seccion 5 del plan deben recalibrarse contra el.

## 3. Suite negativa/valida `auto`

`eval/predictions/auto/{es,en,ru}/auto-suite.json` y `.md` (API `teclado_blood_suggest_ex`, mas bloque contextual
con `teclado_blood_suggest_ex_ctx`; semilla 20261225). Cobertura: ES 1600 casos unicos generados + 6000 variantes de
contexto; EN/RU 1400 + 6000. `autoBAD` = `auto` disparado con texto distinto de la palabra original; en
`validStripped`/`validTildes` se permite restaurar marcas si las letras NFD-sin-marcas coinciden, como en K11a.
Ahorro: `keystrokes_saved` = distancia OSA entre la superficie tecleada y el texto aceptado, sumada sobre autos
correctos; `bits_saved = keystrokes_saved * log2(alfabeto)` (27 ES, 26 EN, 33 RU); `bad_auto_keystrokes` cuenta el
coste de los autoBAD. Es una aproximacion comparativa uniforme, no una probabilidad del idioma.

| Idioma | Grupo | Casos | auto | auto correcto | autoBAD | autoBAD % | dist>1 | teclas ahorradas | bits ahorrados | teclas autoBAD |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| es | oneEdit | 500 | 341 | 310 | 31 | 6,20 % | 0 | 310 | 1474,02 | 38 |
| es | twoEdit | 300 | 50 | 19 | 31 | 10,33 % | 0 | 19 | 90,34 | 33 |
| es | validExact | 200 | 0 | 0 | 0 | 0,00 % | 0 | 0 | 0 | 0 |
| es | validStripped | 200 | 34 | 33 | 0 | 0,00 % | 0 | 34 | 161,67 | 0 |
| es | validTildes | 200 | 32 | 32 | 0 | 0,00 % | 0 | 33 | 156,91 | 0 |
| en | oneEdit | 500 | 351 | 318 | 33 | 6,60 % | 0 | 318 | 1494,74 | 33 |
| en | twoEdit | 300 | 55 | 30 | 25 | 8,33 % | 0 | 30 | 141,01 | 25 |
| en | validExact | 200 | 0 | 0 | 0 | 0,00 % | 0 | 0 | 0 | 0 |
| en | validStripped | 200 | 0 | 0 | 0 | 0,00 % | 0 | 0 | 0 | 0 |
| ru | oneEdit | 500 | 371 | 353 | 18 | 3,60 % | 0 | 353 | 1780,67 | 18 |
| ru | twoEdit | 300 | 50 | 26 | 24 | 8,00 % | 0 | 26 | 131,15 | 24 |
| ru | validExact | 200 | 0 | 0 | 0 | 0,00 % | 0 | 0 | 0 | 0 |
| ru | validStripped | 200 | 8 | 7 | 1 | 0,50 % | 0 | 7 | 35,31 | 1 |

Splits aleatorios (2/3 palabras concatenadas, nunca auto): ES 199/200 exactos (unica falla `planesperoarte`,
esperado `plan espero arte`, devuelve `planes pero arte`, igual que K11a), EN 200/200, RU 200/200; en los tres
`neverAuto` 200/200 y `noneKnown` 200/200. La lib actual reproduce K11a en ES (oneEdit autoBAD 31/500, auto 341,
autoCorrect 310; twoEdit autoBAD 31/300; validExact auto 0; validStripped badAuto 0; splits 199/200; `porfavor`
sin split).

Contexto (1-edit con `prev`; `suggest_ex` y `suggest_ex_ctx` dan resultados identicos porque los inputs 1-edit son
de 4+ escalares y la correccion contextual extra solo aplica a 2-3):

| Idioma | prevs | autoBAD por prev | teclas ahorradas por prev |
| --- | --- | --- | --- |
| es | el, la, un, una, de, que | 55, 43, 43, 41, 51, 47 | 315, 312, 312, 313, 315, 317 |
| en | the, a, an, of, to, and | 41, 44, 33, 36, 45, 35 | 325, 324, 318, 319, 320, 320 |
| ru | и, в, не, на, я, что | 24, 21, 24, 24, 19, 18 | 354, 355, 355, 353, 353, 353 |

Hallazgo de baseline: en RU `validStripped` hay 1 autoBAD (`считаите` -> `считаете`) sobre la variante sin breve de
`считайте`; se registra como baseline a no empeorar (el motor no cambia en K25a).

## 4. Hashes y determinismo (doble corrida)

Dos corridas consecutivas de cada script (la segunda en `<evidence>/tb-k25/a/rerun/`) generaron ficheros
byte-identicos (`cmp` sin diferencias) para splits (`heldout.tsv`, `split.json`, `split.md`, `train.tsv`),
metricas (`metrics.json`, `report.md`), auditorias (`leak-audit.json`, `leak-audit.md`) y suite auto
(`auto-suite.json`, `auto-suite.md`). Hashes de los ficheros versionados:

| Fichero | sha256 |
| --- | --- |
| `eval/predictions/data/es/heldout.tsv` | `f5c0171d675298aff40452edd7dec53d3ef3dbb0e19ff7fa94f741f54f08f3c3` |
| `eval/predictions/data/en/heldout.tsv` | `0f7cb60401a6aad1e8c87f5cf251e7af704a68c151f1ee07c28cdf7de898fe35` |
| `eval/predictions/data/ru/heldout.tsv` | `5b1f052defacd59e9502ae3dc1305a3ec1c15e33e4cf56a056fa68acbd1a2196` |
| `eval/predictions/nextword/es/metrics.json` | `54833d1d7a5315dc5555a95d301300624245d99584df9c7b5d294ccb7540cb51` |
| `eval/predictions/nextword/en/metrics.json` | `4a421c0f284329b7066df9fc400ebcd3f924c066f4be20b7a858c3351e0ffcb4` |
| `eval/predictions/nextword/ru/metrics.json` | `02c79007ce73d11f5026d29db5e5eef4fe8b2330295ac6b0d741f0bad1a60f1e` |
| `eval/predictions/nextword/es-raw-control/metrics.json` | `a7976e07134f68d713ef18ea0f4ce64d4e37fae563d70272cc6b9cb0a4188d67` |
| `eval/predictions/leak/es/leak-audit.json` | `ebbb6bae6e1ab6f2fa7c54cc259778f0cc0f3c6c921dc308b862714c1d057c6e` |
| `eval/predictions/leak/en/leak-audit.json` | `2f80ad0fc70ce21c8e3767e8fcd9acddfc89c733c12d5512bc37993789c42b73` |
| `eval/predictions/leak/ru/leak-audit.json` | `7bf9683a467f1a3eb7369dc9d38451b690eed62ad67d5f82a0e88ae28b454a00` |
| `eval/predictions/auto/es/auto-suite.json` | `f8de963191edb88dd6662b4884d067f1ff82388300dfd2d0edb4fccd5a0793b7` |
| `eval/predictions/auto/en/auto-suite.json` | `fac11f051d1d700d429bf3a0c3beb157936e843f7d509f3d00d31e6adef4d62e` |
| `eval/predictions/auto/ru/auto-suite.json` | `1d83593d3a9b0eb35431ec0b6f8c9b431336c416972b22f8b13e3ee783465d16` |

## 5. Comandos de reproduccion

Desde `teclado_blood_core/` con `CACHE=${CACHE:-$HOME/.cache/tmp/opencode}`, `EVIDENCE=$CACHE/tb-k25/a` y
`HOSTLIB=<ruta>/libteclado_blood_host.so` (sha `268628c1…`):

```sh
bun scripts/prepare_nextword_eval.ts es "$CACHE/tb-k8a/spa_sentences.tsv" eval/predictions/data/es --decontaminate-shingles
bun scripts/prepare_nextword_eval.ts en "$CACHE/tb-k6/eng_sentences.tsv" eval/predictions/data/en --decontaminate-shingles
bun scripts/prepare_nextword_eval.ts ru "$CACHE/tb-k6/rus_sentences.tsv" eval/predictions/data/ru --decontaminate-shingles
# train.tsv no se versiona: moverlo a evidencia (o regenerarlo en un directorio temporal)
mkdir -p "$EVIDENCE/train/es" "$EVIDENCE/train/en" "$EVIDENCE/train/ru"
mv eval/predictions/data/es/train.tsv "$EVIDENCE/train/es/train.tsv"
mv eval/predictions/data/en/train.tsv "$EVIDENCE/train/en/train.tsv"
mv eval/predictions/data/ru/train.tsv "$EVIDENCE/train/ru/train.tsv"
bun scripts/eval_nextword.ts --pack packs/es --heldout eval/predictions/data/es/heldout.tsv --lib "$HOSTLIB" --lang es --label shipped-0.2.3-decontam --out eval/predictions/nextword/es
bun scripts/eval_nextword.ts --pack packs/en --heldout eval/predictions/data/en/heldout.tsv --lib "$HOSTLIB" --lang en --label shipped-0.1.0-decontam --out eval/predictions/nextword/en
bun scripts/eval_nextword.ts --pack packs/ru --heldout eval/predictions/data/ru/heldout.tsv --lib "$HOSTLIB" --lang ru --label shipped-0.1.0-decontam --out eval/predictions/nextword/ru
# control ES con el split raw (sin --decontaminate-shingles) en un directorio temporal:
bun scripts/prepare_nextword_eval.ts es "$CACHE/tb-k8a/spa_sentences.tsv" "$EVIDENCE/split-es-raw"
bun scripts/eval_nextword.ts --pack packs/es --heldout "$EVIDENCE/split-es-raw/heldout.tsv" --lib "$HOSTLIB" --lang es --label shipped-0.2.3-raw-control --out eval/predictions/nextword/es-raw-control
# packs train-only para la auditoria EN/RU (ES reutiliza $CACHE/tb-k8a/pack_train_es con el mismo train)
mkdir -p "$EVIDENCE/pack_train_en" "$EVIDENCE/pack_train_ru"
cp packs/en/rules.json "$EVIDENCE/pack_train_en/rules.json"
cp packs/ru/rules.json "$EVIDENCE/pack_train_ru/rules.json"
bun scripts/build_pack_data.ts en "$EVIDENCE/train/en/train.tsv" "$EVIDENCE/pack_train_en"
bun scripts/build_pack_data.ts ru "$EVIDENCE/train/ru/train.tsv" "$EVIDENCE/pack_train_ru"
bun scripts/audit_nextword_leak.ts --train "$EVIDENCE/train/es/train.tsv" --heldout eval/predictions/data/es/heldout.tsv --pack-train "$CACHE/tb-k8a/pack_train_es" --pack-shipped packs/es --curated-dir scripts --lang es --out eval/predictions/leak/es
bun scripts/audit_nextword_leak.ts --train "$EVIDENCE/train/en/train.tsv" --heldout eval/predictions/data/en/heldout.tsv --pack-train "$EVIDENCE/pack_train_en" --pack-shipped packs/en --curated-dir scripts --lang en --out eval/predictions/leak/en
bun scripts/audit_nextword_leak.ts --train "$EVIDENCE/train/ru/train.tsv" --heldout eval/predictions/data/ru/heldout.tsv --pack-train "$EVIDENCE/pack_train_ru" --pack-shipped packs/ru --curated-dir scripts --lang ru --out eval/predictions/leak/ru
bun scripts/auto_suite.ts --lib "$HOSTLIB" --pack packs/es --lang es --out eval/predictions/auto/es
bun scripts/auto_suite.ts --lib "$HOSTLIB" --pack packs/en --lang en --out eval/predictions/auto/en
bun scripts/auto_suite.ts --lib "$HOSTLIB" --pack packs/ru --lang ru --out eval/predictions/auto/ru
```

Gates de no regresion (sin cambios de motor/packs/catalogo; hashes de `packs/**`, `catalog.json` y `src/*.blood`
identicos antes y despues): `blood --db <tmp> load .`, `check`, `test teclado_blood_core --frozen` (58/58),
`lint teclado_blood_core` (0), `run teclado_blood_core_eval.main` (285/285 PASS) y
`bun scripts/validate_packs.ts --zips build/packs` (3 packs ok).

## 6. Limitaciones

- Metricas solo en host x86_64; sin dispositivo/emulador arm64 en esta tarea.
- Los corpus Tatoeba no estan en el repo; la reproducibilidad completa depende de las copias locales
  identificadas por sha256. Los `heldout.tsv` decontaminados si se versionan; `train.tsv` se regenera.
- ES mantiene umbrales historicos sobre el split raw en `eval/report.md`; K25b/K25c deben comparar contra el
  baseline decontaminado de este informe (y recalibrar la seccion 5 del plan).
- `auto_suite.ts` mide `suggest_ex`/`suggest_ex_ctx` reales; la definicion de ahorro de bits es una aproximacion
  uniforme (`log2(alfabeto)` por tecla ahorrada), util para comparar antes/despues, no como entropia del idioma.
- RU `validStripped` tiene 1 autoBAD de baseline (`считаите` -> `считаете`); ES `splits` 199/200 (falla conocida).
