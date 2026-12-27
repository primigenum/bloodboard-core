# Eval baseline — teclado_blood_core / packs es 0.2.3, en 0.1.0 y ru 0.1.0

Fecha: 2026-12-27
Motor: Blood 0.0.23 (`#304e45c1`, store vintage `#ce5d0f30`) medido en esta revalidacion:
load/check ok, tests 58/58 (45 base + 10 K14 + 3 K22a), lint 0, eval 285/285, mismos packs y ABI
(la ejecucion original del 2026-12-26 con la toolchain previa dio 241/241; K21a anadio 13 casos ES
de split tolerante a una errata y K22a 15 casos ES de correccion contextual corta y 16 de frases).
Con Blood 0.0.21 (`#ecd70744`, store vintage `#84dcf744`, NDK r28c) se revalido el motor K22
completo: load/check ok, tests 58/58, lint 0, eval 285/285 (ES 182, EN 55, RU 48), exit 0, igual
que con la toolchain por defecto 0.0.23.
Nota (2026-12-28): este documento es el snapshot K22; las fuentes actuales (K25b, con
`Engine.next_words` interpolado y fallback unigrama) dan load/check ok, tests 63/63 (45 base +
10 K14 + 3 K22a + 5 K25b), lint 0 y eval 285/285 con los mismos packs y el C ABI sin cambios.
Contrato, metricas y comandos de `next_words` en [`predictions_k25b.md`](predictions_k25b.md).
Paquete `teclado_blood_core` 0.1.0.
Packs:
- `packs/es` 0.2.3 (`layout=qwerty_es`, `license=CC-BY-2.0-FR`), 25.509 palabras, 135.081 n-gramas.
- `packs/en` 0.1.0 (`layout=qwerty_en`, `license=CC-BY-2.0-FR`), 26.207 palabras, 30.049 n-gramas.
- `packs/ru` 0.1.0 (`layout=jcyuken`, `license=CC-BY-2.0-FR`), 26.152 palabras, 30.043 n-gramas.

Dataset: casos propios escritos para este proyecto; no se ha leido ni usado el suite de eval de Claviatura
y no se afirma paridad con el.

## Reproduccion

Desde `teclado_blood_core/` con un store Blood temporal (`--db <tmp>`):

```sh
blood --db /tmp/bloodboard-eval/db load .
blood --db /tmp/bloodboard-eval/db check
blood --db /tmp/bloodboard-eval/db run teclado_blood_core_eval.main
```

El runner es `eval/run_eval.blood` (entrada `teclado_blood_core_eval.main` en `package.blood`). Carga los
tres packs (`packs/es`, `packs/en`, `packs/ru`) en `main`. Sale con codigo 0 si todos los casos pasan y 1
si alguno falla; en caso de fallo imprime las etiquetas `FAIL`.

Los datos se regeneran con `bun scripts/build_pack_data.ts <es|en|ru> <corpus.tsv> packs/<id>` a partir de
los exports de Tatoeba (CC BY 2.0 FR) y los snapshots curados `scripts/{es,en,ru}_curated_{lexicon,ngrams}.txt`.

## Baseline medida

```text
teclado_blood_core eval baseline
pack: es 0.2.3 layout=qwerty_es words=25509 ngrams=135081
prefix: 20/20
next_words: 18/18
autocorrect: 24/24
segment: 5/5
suggest_ex: 71/71
suggest_ex_ctx: 28/28
phrases: 16/16
total: 182/182
pack: en 0.1.0 layout=qwerty_en words=26207 ngrams=30049
prefix: 14/14
next_words: 11/11
autocorrect: 25/25
segment: 2/2
suggest_ex: 3/3
total: 55/55
pack: ru 0.1.0 layout=jcyuken words=26152 ngrams=30043
prefix: 10/10
next_words: 12/12
autocorrect: 19/19
segment: 4/4
suggest_ex: 3/3
total: 48/48
status: PASS
```

Metricas: 285/285 casos (100.0%) en la ejecucion del 2026-12-27, exit code 0. Los 254 casos previos
(ES 151, EN 55, RU 48) se mantienen y son 236 casos base (ES 133, EN 55, RU 48) mas 5 casos ES de
datos 0.2.3 (K12c): 2 `next_words` y 3 `suggest_ex_ctx` para `hola`/`hola que`; y 13 casos ES de split
tolerante a una errata (K21a): `holanque`/`Holanque`/`HOLANQUE`, `holque`, `holsque`, `holaquw`,
`holaqeu`, `holaque` exacto y negativos `holaqu`/`holaq`/`HolaNque`/`holanque1`; se anaden 15 casos
ES de `suggest_ex_ctx` para correccion contextual de palabras cortas y 16 de simulacion de frases
(K22a, ver abajo).

## Que cubre cada bloque

### ES 0.2.3 (182)

- `prefix` (20): ranking de prefijo y preservacion de mayusculas (`hol`/`Hol`/`HOL`, `perr`, `Gobier`),
  alcance de `mañana` mediante el plegado del pack, orden `canción` antes de `canciones`, limite de 10
  con prefijo vacio, prefijo desconocido vacio, presencia de `casa` para `ca`, prefijo `salg` con
  `salgo`/`salga`/`salgas` y prefijo `transcripc` con `transcripciones` antes de `transcripción`.
  Los 7 casos de 0.2.1 cubren el ranking: palabra exacta priorizada en `a` -> `a, al, año`,
  `va` -> `va, vale, vas`, `van` -> `van, vano`, `ah` -> `ah, ahí, ahora`; suelo de frecuencia que
  descarta `vanidad`/`vanidoso` y `ahorrar`; y `rap` mantiene `rápido, rápida, rápidamente`.
- `next_words` (18): contexto de dos palabras `(son, recomendaciones)` con `muy`, `los`, `las` y
  `útiles` (trigrama), backoff a la palabra actual (`zzz, recomendaciones`) con `sobre` y sin `útiles`,
  contexto de palabra previa `(son, "")`, contexto desconocido vacio, dos contextos curados
  `(el, perro)` y `(no, hay)`, y dos contextos minados del corpus `(quiero, ir)` -> `a` y
  `(la, gente)` -> `que`. Los 4 casos de 0.2.1 usan contextos del corpus: `('', van)` -> `a`
  con `al`, `('', va)` -> `a` y `(se, va)` -> `a` con `de`. Los 2 casos de 0.2.3 usan los curados
  nuevos: `('', hola)` -> `qué` con `cómo` y `(hola, que)` -> `tal`.
- `autocorrect` (24): palabras validas sin cambio (incluidos plurales resueltos por regla `luces`,
  `papeles`), erratas a 1 edicion (incluida transposicion/insercion), mayusculas
  (`Perrro`/`PERRRO`/`GOBIRNO`/`Accion`), tildes omitidas (`accion`, `manana`, `cancion`), distancia 2
  con `max_edits=2` (`perrrro`, `gobiernnoo`), `transcripcione -> transcripciones` con 1 edicion, y
  rechazo cuando el limite no alcanza (`max_edits=0/1`, palabra desconocida).
- `segment` (5): concatenaciones (`sonrecomendaciones`, `holaperro`), plurales (`luces`, `casas`) y
  texto no segmentable vacio.
- `suggest_ex` (71): correcciones `C` con ranking y `auto` (`vion`/`vión` -> `avión`, `cancion` ->
  `canción`, `musica` -> `música`, `nino` -> `niño`, `pinguino` -> `pingüino`, `manana` ->
  `mañana`, `accion` -> `acción`, `sabia` -> `sabía`, `gobirno` -> `gobierno`, `perrro` -> `perro`,
  `demas` -> `demás`, `omas` -> `más`); margen de confianza: `maol` -> `mal` y `rova` -> `roja`
  como top `C` sin `auto`, y `vértio` -> `vertió` no mueve la tilde con `auto`; contexto
  `prev = un` marca `avión` auto y `prev = el`/`la` lo deja no auto; topes de 3 `C` y 10 `P`,
  prefijo vacio con 10 `P` y `auto` unico; splits `holamundo` -> `hola mundo`, `vamosalacasa` ->
  `vamos a la casa`, `porejemplo` -> `por ejemplo`, `buenosdias` -> `buenos días` (nunca auto),
  `haysé` -> `hay sé`, `estáfamilias` -> `está familias`, `quédiseñar` -> `qué diseñar`,
  `bañocasa` -> `baño casa`, `megustaelteclado` -> `me gusta el teclado`, mayusculas inicial/total
  (`Buenosdias`, `BAÑOCASA`), `porfavor` sin `S`, `HolaMundo` y `hola1` sin `C`/`S`,
  `want_autocorrect=0` conserva `S`; negativos validos (`hola`, `casa`, `porque`, `sino`, `demás`,
  `dámelo`, `decírselo`, `ala`, `año`, `vino`, `avión`), cortos (`ano`, `el`, `él`) y
  `pena`/`peña` sin `C`/`S`. Fallback de split a una errata (K21a): `holanque` -> `hola que`
  (tambien con `want=0`), `Holanque` -> `Hola que`, `HOLANQUE` -> `HOLA QUE`, `holque`/`holsque`/
  `holaquw`/`holaqeu` -> `hola que` (insercion, sustitucion y transposicion), siempre sin `auto`;
  `holaque` exacto sin regresion; negativos sin `S`: `holaqu`, `holaq`, `HolaNque` y `holanque1`.
- `suggest_ex_ctx` (28): sin contexto coincide con `suggest_ex`; bigrama `t` tras `que` promueve
  `te` como primera `P` e incluye `tal` (fuera del top-10 de frecuencia); superficie cruda acentuada
  `q` tras `por` -> `qué` y `Q` -> `QUÉ`; trigrama `t` tras `a`/`casa` -> `temprano` frente a
  `también` con solo `casa`; `prev2` desconocido cae al bigrama; `C`/`S`/`auto` conservan las reglas
  `prev1` (auto `avión` con `un`); entrada vacia con contexto devuelve 10 `P`. Los 3 casos de 0.2.3
  usan los curados `hola`/`hola que`: `q` tras `hola` -> `qué` con `que` en el top 3, `Q` tras
  `hola` -> `QUÉ` con `QUE` en el top 3, y trigrama `t` tras `(hola, que)` -> `tal`.
  Los 15 casos de K22a cubren la correccion contextual de palabras cortas (<4 escalares):
  `tsl` tras `(hola, que)` -> top `C` `tal` con `auto=false` (tambien con `Hola` y con
  `want_autocorrect=1`), `max_edits=0` sin `C`, `Tsl` -> `Tal`, `TsL` y `tsl1` sin `C`, `qe` tras
  `(hola, por)` -> top `C` `que`, `mu` tras `(hola, es)` -> top `C` `muy`, `boy` tras `(hola, yo)` ->
  `C` `soy` y `voy` (el bigrama real `yo soy` pesa mas que `yo voy`; `voy` es top `C` tras `me`),
  `boy` tras `me` -> top `C` `voy`, `tsl`/`qe` sin contexto sin `C`, `suggest_ex` legacy sin `C`,
  19 palabras conocidas (`que`, `por`, ..., `si`, `mas`) tras `hola` y trigramas `si`/`mas` sin `C`,
  y contextos desconocidos (`zzz`, `zzq`) sin `C`.
- `phrases` (16): simulacion de tecleo palabra a palabra llamando `suggest_ex_ctx` con el historial
  corregido: 14 frases positivas con errata (`Hola que tsl`, `no entiendo por qe`, `eso es mu raro`,
  `me boy a casa`, `Hola qeu tal`, `hola cmo estas`, `el perrro es grande`, `yo tambein quiero`,
  `yo quieor comer`, `el gobirno es bueno`, `yo ablaba mucho`, `yo qiero comer`,
  `el perrro es mu grande`, `hola qeu tal yo tambein qiero`) exigen la `C` esperada como top y que
  las palabras correctas no devuelvan `C`, y aplican las correcciones para comparar la frase final; 2
  negativas (`hola si que tal` con palabras conocidas y `tsl que tal` sin contexto) mantienen el texto.

### EN 0.1.0 (55)

- `prefix` (14): `hello` exacto, `hel` -> `help` con `hello` presente, `worl` -> `world`, contracciones
  `don'` -> `don't` e `i'` -> `i'm`, exacta `i` e `i'm`, y preservacion de mayusculas
  (`Don'` -> `Don't`, `World`, `WORLD`, `HELLO`, `I'm`); prefijo vacio devuelve 10 por frecuencia
  empezando por `the`; prefijo desconocido vacio.
- `next_words` (11): `('', hello)` -> `world` con `there`/`how`, backoff `(zzz, hello)` -> `world`
  con `how`, `(how, are)` -> `you`, `(thank, you)` -> `very` con `for`,
  `(good, morning)` -> `everyone`, `(hello, '')` -> `world`, `('', don't)` -> `worry` con `forget`,
  `(i, am)` -> `fine` con `here`, `('', i'm)` -> `fine` con `sorry`; contexto desconocido vacio.
- `autocorrect` (25): palabras validas (incluidas las contracciones `don't`, `it's`, `i'm`, `can't`,
  `won't`, `you're` y sus formas capitalizadas/EN MAYUSCULAS), correccion de contracciones sin
  apostrofo (`dont -> don't`, `doesnt -> doesn't`), erratas a 1 edicion (`helllo`, `wrold` y
  mayusculas), distancia 2 con `max_edits=2` (`hellllo`, `wroldd`) y rechazo con 1 edicion o palabra
  desconocida.
- `segment` (2): `helloworld` -> `hello` + `world`, texto desconocido vacio.
- `suggest_ex` (3): `helllo` -> `C hello` auto, `hel` con `P help` y `hello`, `hello` valida sin
  `C`/`S` y con `P hello`.

### RU 0.1.0 (48)

- `prefix` (10): `прив` -> `привет`, `пожа` -> `пожалуйста`, mayusculas (`Прив`, `ПРИВ`, `Всё`,
  `ВСЁ`), `вс` contiene `все` y `всё`, exacta `всё`, prefijo vacio devuelve 10 por frecuencia empezando
  por `и`, prefijo desconocido vacio.
- `next_words` (12): `('', привет)` -> `как` con `мир`, `(как, дела)` -> `у`, backoff `(zzz, привет)`,
  `(привет, '')` -> `как`, `('', спасибо)` -> `большое` con `за`, `(большое, спасибо)` -> `за`,
  `(что, это)` -> `такое`, `(я, тебя)` -> `люблю`, `(у, меня)` -> `есть`, `('', всё)` -> `хорошо`
  con `будет`, `(доброе, утро)` -> `всем`; contexto desconocido vacio.
- `autocorrect` (19): palabras validas (`привет`, `пожалуйста`, `спасибо`, `хорошо`, `все`, `всё`,
  `Всё`, `ВСЁ`, letras sueltas `в`/`и`/`я`), `ё` no se pliega a `е` (`всее -> все`, `всёе -> всё`),
  erratas a 1 edicion (`приветт`, `пажалуйста`, mayusculas), distancia 2 con `max_edits=2`
  (`приветтт`) y rechazo con 1 edicion o palabra desconocida.
- `segment` (4): `приветмир`, `хорошоспасибо`, `всё`, texto desconocido vacio.
- `suggest_ex` (3): `приветт` -> `C привет` auto, `прив` con `P привет`, `привет` valida sin
  `C`/`S`.

## Next-word y fuga (K12c, 2026-12-26)

- `eval_nextword.ts` sobre `heldout.tsv` (4046 frases, sha `511df8d8...`): pack shipped ES 0.2.3
  bigram top1 13.567/top3 22.488/MRR 0.1943/recall@10 33.837 (26063 pares), trigram
  18.686/28.201/MRR 0.2459/recall@10 37.875 (22017 pares); umbrales trigram top1 >= 14.539 y
  top3 >= 21.838 cumplidos (top1/top3 a 3 decimales desde `metrics.json`; baseline K8a shipped
  14.539/21.838).
- Pack train-only (`tb-k8a/pack_train_es`): bigram 11.856/19.157/MRR 0.1664/28.301, trigram
  14.239/21.374/MRR 0.1866/28.687; umbrales top1 >= 14.239 y top3 >= 21.374 cumplidos (baseline
  K8a train-only 14.239/21.374, igual que el pack actual).
- Fuga (`audit_nextword_leak.ts`): 0 frases heldout exactas en train; shingles de 5 tokens
  1841/14419 (12.77%), 901 frases (22.27%); fuga directa bigram 18 pares/41 ocurrencias (0.157%),
  trigram 14 pares/38 ocurrencias (0.173%) (mismo perfil que K8a); curados que sobrescriben contexto
  bigram 4.19%, trigram 0.81%. JSON detallado en la evidencia K12c (`tb-k12/core-pack/leak`).
- Regresion K11a (`k11_harness.ts`, seed 20261225): oneEdit autoBAD 31/500 (6.2% <= 10%),
  validExact auto 0, validStripped badAuto 0, splits exactos 199/200, `porfavor` sin split.
- Latencia fallback K21a (snapshot historico K21a, `eval/latency_bench.c`, host x86_64,
  2026-12-27, lib host K21, Blood 0.0.23; no re-medida para K22): `suggest_ex holanque` p50
  619.483 us / p95 644.179 us / p99 697.058 us;
  `suggest_ex_ctx holanque prev1 hola` p50 682.501 us / p95 964.720 us / p99 1154.247 us
  (N=20000, 2000 warmups); referencia exacta: `suggest_ex holamundo` p95 513.755 us y
  `suggest_ex porejemplo` p95 462.418 us; sin dispositivo arm64.
- Latencia host (snapshot historico 2026-12-26, `eval/latency_report.md`, lib host previo a
  K14; no re-medida para K22): `suggest_ex_ctx` p95 34.85 us (`q` tras `hola`) y 2.720 ms (`t`
  tras `hola que`), delta +2.08 ms vs `suggest_ex` sin contexto (p95 0.644 ms), bajo el criterio
  de 5 ms; sin dispositivo arm64.

La baseline es una foto del estado actual de los datos; editar `packs/*` exige recalcular hashes del
manifiesto, reconstruir el zip y volver a ejecutar este runner. No incluye pruebas en dispositivo
Android (latencia host en `eval/latency_report.md`; el emulador x86_64 usa el stub del core y no
ejecuta prediccion real).

## Limitaciones conocidas

- ES 0.2.3: 25.509 formas (302.352 B) y 135.081 n-gramas (2.096.687 B); 1.100 palabras curadas + 3 de
  suplemento + 24.406 minadas de Tatoeba (444.524 frases, umbral >=4; solo superficies en minuscula) y
  81 n-gramas curados (75 previos + `hola`/`hola que`) + 135.000 minados (umbral >=3, 224.569
  candidatos, contextos curados preservados). `fold` mantiene `ñ` distinta de `n` y `prefix_fold`
  pliega `ñ->n` solo en prefijos (asi `manan` sigue alcanzando `mañana`); `rules.json` pesa 2.422 B,
  `ngrams.txt` 2.096.687 B (bajo el tope de 2 MiB) y el zip 727.687 B.
- `suggest_ex` usa `C`/`S`/`P` top 3/3/10, scores no negativos (mayor mejor), `auto=1` solo en el
  top `C` con `dist <= 1` y `rank_cost <= 1` (cambio solo de superficie solo si el input no trae
  tildes propias, unico candidato al coste minimo, `freq >= 10x` del segundo, `ctx` fuerte o prefijo
  en `P` con 1.5x), `prev` opcional para desempatar por bigrama, y splits `S` con DP de unigramas +
  bigramas que restauran la superficie con tildes/`ñ` del lexico, umbral de coste 45 y margen 2;
  si el split exacto no produce candidatos, un fallback de 2 piezas admite una edicion (insercion,
  borrado, sustitucion o transposicion adyacente) en una pieza con pieza minima 3, longitud 5..16,
  penalizacion fija 8 y `auto=false`; nunca autosegmenta. El contrato completo esta en
  `PACK_FORMAT.md`.
- EN 0.1.0: 26.207 formas (305.464 B) y 30.049 n-gramas (461.450 B); 207 palabras curadas + 26.000
  minadas de Tatoeba `eng_sentences.tsv` (2.043.615 frases, 15.780.247 tokens, tope 26.000, 5.176
  formas omitidas tras el tope, blocklist de faltas de apostrofo) y 49 n-gramas curados + 30.000
  minados (umbral >=3). El apostrofo `'` es caracter de palabra y `’` se pliega a `'`.
- RU 0.1.0: 26.152 formas (511.646 B) y 30.043 n-gramas (742.753 B); 152 palabras curadas + 26.000
  minadas de Tatoeba `rus_sentences.tsv` (1.246.798 frases, 7.127.395 tokens, tope 26.000, 29.209
  formas omitidas tras el tope) y 43 n-gramas curados + 30.000 minados (umbral >=3). `ё` se mantiene
  distinto de `е`; sin reglas de plural (`plural_rules: []`).
- El ranking K5d (exacta con frecuencia maxima `>= 500`, suelo relativo `candidate.freq * 20 >=
  exact.freq`, prefijos de <=2 escalares con `<=2` extra primero) es generico del motor y se aplica a
  los tres packs. El contrato completo esta en `PACK_FORMAT.md`.
- Tatoeba no contiene ningun token `transcrip-`; `transcripción`, `transcripciones` y `transcribir` se
  anaden como suplemento curado de BloodBoard con frecuencias modestas para cubrir el caso reportado.
- Las reglas y expectativas evaluan el comportamiento de estos packs y el motor; no hay comparativa
  con Claviatura ni con corpus externos.
- `suggest_ex_ctx` con pack 0.2.3 ya produce `hola` -> `qué` y `hola que` -> `tal` gracias a los 6
  n-gramas curados nuevos (`hola` -> `qué`/`cómo`/`soy`/`mi`/`a` y `hola que` -> `tal`); con 0.2.2
  faltaban esas filas y `hola` solo tenia filas minadas. `que` bigrama sigue promoviendo `te`/`tú` y
  colocando `tal` en el top 10 de `t`.
- K22a anade a `suggest_ex_ctx` la correccion contextual `C` de palabras cortas (2-3 escalares)
  cuando hay `prev1` no vacio: solo tokens validos no mixtos, distancia escalar exactamente 1 a una
  clave del lexico (p. ej. `mu` -> `muy` aunque `mu` tenga frecuencia baja; las palabras conocidas,
  claves de usuario, plurales por regla y claves con frecuencia `>= freq3000` quedan protegidas),
  candidatas que continuan el bigrama `(prev1, w)` o el trigrama `(prev2, prev1, w)` (peso agregado
  del n-grama), orden por peso contextual y luego frecuencia del lexico, y margen de 1.5x sobre el
  segundo candidato o nada; siempre `auto=false` aunque `want_autocorrect=1`, y sin contexto se
  mantiene el comportamiento previo (sin `C` para <4 y `suggest_ex` legacy intacto). Con los datos
  reales `boy` tras `yo` devuelve `C` `soy` antes que `voy` porque `yo soy` pesa 414 frente a
  `yo voy` 62; `voy` es top `C` tras `me` (`me voy` 477 frente a `me doy` 40).
- La correccion usa distancia Damerau-Levenshtein acotada sobre formas plegadas y el orden
  coste/frecuencia/lexicografico documentado en `PACK_FORMAT.md`; las erratas de 2 ediciones pueden
  quedar fuera si `max_edits` no lo permite o si otra palabra empata con mas frecuencia.
- `teclado_blood_next_words` devuelve candidatos tal cual aparecen en `ngrams.txt` (pueden no estar en
  el lexico, p. ej. `útiles`), segun el formato documentado.
- La latencia host medida el 2026-12-26 (snapshot historico, lib host previo a K14; no re-medida
  para K22) se mantiene por debajo de 5 ms p95 para los tres packs: peor p95 ES 2.720 ms
  (`suggest_ex_ctx` `t` con `prev1=que`, `prev2=hola`; `q` tras `hola` 0.035 ms), peor p95 RU
  2.323 ms (`autocorrect приветт m2`): ver `eval/latency_report.md`; no se ha medido en
  dispositivo arm64.
- Fuera de alcance: idiomas sin espacios (CJK), escritura bidi (RTL), normalizacion NFC/NFD del
  `fold` (ver `PACK_FORMAT.md`).
