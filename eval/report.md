# Eval baseline — teclado_blood_core / packs es 0.2.1, en 0.1.0 y ru 0.1.0

Fecha: 2026-12-24
Motor: Blood 0.0.21 (`#ecd70744`), paquete `teclado_blood_core` 0.1.0
Packs:
- `packs/es` 0.2.1 (`layout=qwerty_es`, `license=CC-BY-2.0-FR`), 25.478 palabras, 30.075 n-gramas.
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
pack: es 0.2.1 layout=qwerty_es words=25478 ngrams=30075
prefix: 20/20
next_words: 16/16
autocorrect: 24/24
segment: 5/5
total: 65/65
pack: en 0.1.0 layout=qwerty_en words=26207 ngrams=30049
prefix: 14/14
next_words: 11/11
autocorrect: 25/25
segment: 2/2
total: 52/52
pack: ru 0.1.0 layout=jcyuken words=26152 ngrams=30043
prefix: 10/10
next_words: 12/12
autocorrect: 19/19
segment: 4/4
total: 45/45
status: PASS
```

Metricas: 162/162 casos (100.0%) en la ejecucion del 2026-12-24, exit code 0. Los 65 casos de ES 0.2.1
se mantienen sin cambios; se anaden 52 casos EN y 45 casos RU.

## Que cubre cada bloque

### ES 0.2.1 (65)

- `prefix` (20): ranking de prefijo y preservacion de mayusculas (`hol`/`Hol`/`HOL`, `perr`, `Gobier`),
  alcance de `mañana` mediante el plegado del pack, orden `canción` antes de `canciones`, limite de 10
  con prefijo vacio, prefijo desconocido vacio, presencia de `casa` para `ca`, prefijo `salg` con
  `salgo`/`salga`/`salgas` y prefijo `transcripc` con `transcripciones` antes de `transcripción`.
  Los 7 casos de 0.2.1 cubren el ranking: palabra exacta priorizada en `a` -> `a, al, año`,
  `va` -> `va, vale, vas`, `van` -> `van, vano`, `ah` -> `ah, ahí, ahora`; suelo de frecuencia que
  descarta `vanidad`/`vanidoso` y `ahorrar`; y `rap` mantiene `rápido, rápida, rápidamente`.
- `next_words` (16): contexto de dos palabras `(son, recomendaciones)` con `muy`, `los`, `las` y
  `útiles` (trigrama), backoff a la palabra actual (`zzz, recomendaciones`) con `sobre` y sin `útiles`,
  contexto de palabra previa `(son, "")`, contexto desconocido vacio, dos contextos curados
  `(el, perro)` y `(no, hay)`, y dos contextos minados del corpus `(quiero, ir)` -> `a` y
  `(la, gente)` -> `que`. Los 4 casos de 0.2.1 usan contextos del corpus: `('', van)` -> `a`
  con `al`, `('', va)` -> `a` y `(se, va)` -> `a` con `de`.
- `autocorrect` (24): palabras validas sin cambio (incluidos plurales resueltos por regla `luces`,
  `papeles`), erratas a 1 edicion (incluida transposicion/insercion), mayusculas
  (`Perrro`/`PERRRO`/`GOBIRNO`/`Accion`), tildes omitidas (`accion`, `manana`, `cancion`), distancia 2
  con `max_edits=2` (`perrrro`, `gobiernnoo`), `transcripcione -> transcripciones` con 1 edicion, y
  rechazo cuando el limite no alcanza (`max_edits=0/1`, palabra desconocida).
- `segment` (5): concatenaciones (`sonrecomendaciones`, `holaperro`), plurales (`luces`, `casas`) y
  texto no segmentable vacio.

### EN 0.1.0 (52)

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

### RU 0.1.0 (45)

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

La baseline es una foto del estado actual de los datos; editar `packs/*` exige recalcular hashes del
manifiesto, reconstruir el zip y volver a ejecutar este runner. No incluye pruebas en dispositivo
Android (latencia host en `eval/latency_report.md`; el emulador x86_64 usa el stub del core y no
ejecuta prediccion real).

## Limitaciones conocidas

- ES 0.2.1: 25.478 formas (302.057 B) y 30.075 n-gramas (446.916 B); 1.100 palabras curadas + 3 de
  suplemento + 24.375 minadas de Tatoeba (444.524 frases, umbral >=4; solo superficies en minuscula) y
  75 n-gramas curados + 30.000 minados (umbral >=3, contextos curados preservados).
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
- La correccion usa distancia Damerau-Levenshtein acotada sobre formas plegadas y el orden
  coste/frecuencia/lexicografico documentado en `PACK_FORMAT.md`; las erratas de 2 ediciones pueden
  quedar fuera si `max_edits` no lo permite o si otra palabra empata con mas frecuencia.
- `teclado_blood_next_words` devuelve candidatos tal cual aparecen en `ngrams.txt` (pueden no estar en
  el lexico, p. ej. `útiles`), segun el formato documentado.
- La latencia host se mantiene por debajo de 1.4 ms p95 para los tres packs (peor p95 1.349 ms en RU
  `suggest want=1 приветт m2`): ver `eval/latency_report.md`; no se ha medido en dispositivo arm64.
- Fuera de alcance: idiomas sin espacios (CJK), escritura bidi (RTL), normalizacion NFC/NFD del
  `fold` (ver `PACK_FORMAT.md`).
