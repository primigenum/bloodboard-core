# K25h - harness offline de replay de trazas `bloodboard-traces-v1`

Fecha: 2026-12-28. Repo: `teclado_blood_core`, rama local `k25h-replay-traces` desde
`main` `0d7d39c` (sin commits). Tarea K25h. Packs, `catalog.json`, `src/*.blood`,
`eval/run_eval.blood`, ABI y header intactos; `teclado_blood_app` sin tocar.

## 1. Entregables

- `scripts/replay_traces.ts` (CLI; `parseArgs` en `:62`, motor FFI `openEngine` en
  `:121`, informe `:382`), sha256
  `3ad5f9f8d81f3af862532a45a525b46af2a9eaf0f7f7beb0881b45bb832a03ad`.
- `scripts/replay_traces_lib.ts` (libreria sin CLI: parser `parseTrace:142` y
  `parseEvent:211`, `isValidSlot:446`, episodios `extractEpisodes:524`
  (`closeOpen:584`), chips `buildWordChips:971`, `placeInSlots:979`,
  `recordedCandidates:1038`, `replayCandidates:1050`, evaluacion
  `evaluateMode:1299`, comparativa `compareModes:1395`, `chipsStats:1491`,
  `alterationStats:1542`, `falsePositiveProxy:1593`, `backspaceStats:1641`),
  sha256 `ead4a1ba15d9cb14836d7ff13e4884992c8dfde0fc573848a8e3f8556de466ce`.
- Fixture sintetica versionada: `eval/predictions/traces-synthetic/{es,en,ru}/traces.jsonl`
  (sha256 `7795a1e8...` ES, `1d67cdd0...` EN, `3f2d7e37...` RU; texto inventado).
- Resultados sinteticos versionados:
  `eval/predictions/traces-k25h/{baseline,k25b}/{es,en,ru}/{metrics.json,report.md}`.
- `README.md` (seccion "Typing-trace replay") y `AGENTS.md` (comandos y estructura).

CLI:

```sh
bun scripts/replay_traces.ts --traces <file.jsonl> --pack <pack_dir> --lib <libteclado_blood_host.so> --out <dir> [--lang es|en|ru] [--label <name>]
bun scripts/replay_traces.ts --traces <file.jsonl> --pack <pack_dir> --out <dir> --recorded [--lang ...] [--label ...]
```

`--traces`, `--pack` y `--out` son requeridos; `--lib` es requerido en modo replay
(por defecto) y `--recorded` usa solo los chips grabados en la traza, sin abrir
motor. `--lang` por defecto `es` y debe ser `es`, `en` o `ru`. Errores (fichero o
pack ausente, cabecera v1 ausente o `format` distinto, opcion desconocida, valor
faltante) se informan por stderr con prefijo `replay_traces:` y exit 1.

`metrics.json` (`schema_version: 1`) registra label, idioma, modo, pack
(id/version y sha256 de `manifest.json`, `rules.json`, `lexicon.txt`,
`ngrams.txt`; el directorio se guarda por basename), lib por basename + sha256
(`null` en `--recorded`), traza por basename + sha256, cabecera saneada,
recuentos de lineas/eventos/campos/ignorados, `evaluation.{recorded,replay}`
(overall, buckets 0/1/2/3+, `by_request`, `by_pack`, `by_settings`),
`recorded_vs_replay`, `chips`, `alterations`, `false_positives` y `backspaces`.
`report.md` replica las mismas cifras en tablas. Sin reloj, sin aleatoriedad y sin
rutas absolutas: dos corridas con los mismos argumentos son byte-identicas
(verificado con `cmp` en `baseline` y `k25b` para ES/EN/RU).

## 2. Contrato del formato interpretado

Fuente: `teclado_blood_app` `f15677b` (`TypingTrace.kt`, `EditorSession.kt`,
`SuggestionPolicy.kt`, `BloodEngine.kt`, `TecladoBloodService.kt`).

- Cabecera obligatoria en primera linea no vacia:
  `{"format":"bloodboard-traces-v1","app":<str>,"app_code":<int>,"android_api":<int>,"abi":<str>}`.
  `format` distinto o cabecera ausente/ malformada aborta con error; una segunda
  cabecera se ignora y cuenta en `ignored_lines`.
- Eventos: `t` (int, ignorado por las metricas; solo orden de fichero), `action`
  (`START`, `STOP`, `LETTER`, `BOUNDARY`, `BACKSPACE`, `CHIP`, `ADD_WORD`,
  `COMMIT`, `SELECTION`), opcionales `char`, `kind`, `slot`, `label`, y estado
  `before`, `after`, `word`, `composition`, `prev1`, `prev2`, `request`, `pack`,
  `engine`, `autocorrect`, `suggestions`, `chips[{kind,slot,label}]`.
- Tolerancia (parser `parseTrace:142` y `parseEvent:211`):
  - `corrupt_lines` cuenta solo lineas que no son JSON valido o que no son un
    objeto JSON (`parseTrace:163-172`).
  - `unknown_actions` cuenta eventos con `action` string fuera de la lista.
  - `invalid_events` cuenta eventos con `t` o `action` mal tipados (incluido
    `null`), `char`/`kind`/`label`/`slot` opcionales con tipo no-null incorrecto,
    `chips` no-array no-null, campos de estado strings (`before`, `after`, `word`,
    `composition`, `prev1`, `prev2`, `request`, `pack`, `engine`) o booleanos
    (`autocorrect`, `suggestions`) con tipo no-null incorrecto, y cualquier chip de
    `chips[]` que no sea objeto o cuyo `kind`/`slot`/`label` sea `null` o de tipo
    incorrecto; un chip invalido invalida el evento completo (no entra en
    `events`). Los eventos invalidos o desconocidos se omiten sin abortar.
  - `events` cuenta los eventos aceptados.
- Tolerancia de `null` (identica a `TraceRecorder.load`, `TypingTrace.kt`): en el
  evento, `char`/`kind`/`label`/`slot` `null` equivalen a ausente/`undefined`;
  `chips: null` es lista vacia; los strings de estado (`before`, `after`, `word`,
  `composition`, `prev1`, `prev2`, `request`, `pack`, `engine`) `null` valen `""`
  y los booleanos (`autocorrect`, `suggestions`) `null` valen `false`; el evento se
  conserva. En `chips[]` los campos son solo `kind`, `slot` y `label` (no existe
  `char`; un campo extra se ignora) y `kind`/`slot`/`label` `null` o mal tipados
  invalidan el evento completo como en la app.

## 3. Algoritmo de extraccion (exacto)

1. **Segmentos**: `START` abre un segmento (campo/activacion); `STOP` lo cierra.
   Eventos fuera de `START..STOP` forman segmentos implicitos; `STOP` ausente no
   pierde eventos (`segments_with_stop`, `implicit_segments`).
2. **Prefijo**: en `LETTER`/`BACKSPACE`/`CHIP`/`ADD_WORD`/`SELECTION`, el prefijo
   es `composition` si no esta vacio, si no `word` (misma regla que
   `TraceStateBuilder`), con longitud en code points. `LETTER` incrementa
   `letter_events` del episodio abierto y fija `typed` al prefijo; `BACKSPACE`
   fija `typed` al prefijo restante (si queda vacio cierra el episodio como
   incompleto); `SELECTION` `range` sin prefijo cierra incompleto.
3. **Unidad**: cada observacion (`LETTER`, `BACKSPACE`, `CHIP`, `ADD_WORD`,
   `SELECTION` con prefijo) es una unidad con prefijo, letras, `request`,
   `prev1`/`prev2`, ajustes y `chips` visibles de ese evento.
4. **Cierre de palabra**: `BOUNDARY` cierra el episodio abierto con `final` =
   ultima palabra antes de la frontera (`before` menos el `char` final, sin tope de
   32 escalares para poder medir palabras largas; `boundaryWord:454`). `COMMIT`
   `replace`/`insert` con `label` igual al del ultimo `CHIP` pendiente marca ese
   chip aceptado y cierra el episodio con `final = label`; un `CHIP` sin `COMMIT`
   que case (o cualquier otro evento entre medias) queda ignorado; un `slot`
   presente fuera de `0..2` es invalido y el chip nunca se acepta (`isValidSlot:446`).
   `COMMIT` `direct` u huerfano cierra incompleto. Si `CHIP`/`COMMIT` aceptado
   ocurre sin episodio abierto (chip `NEXT_WORD` con 0 letras tras `BOUNDARY`),
   se crea un episodio de 0 letras cuyo `typed` es vacio.
5. **Contexto 0 letras**: solo si el contexto inicial tiene
   `request === "ForNextWord"` (`closeOpen:594`) el episodio de la palabra
   siguiente recibe una unidad inicial de 0 letras con ese contexto (sus `chips`
   grabados son normalmente `[]` porque la app no emite evento al renderizar el
   resultado asincrono). El contexto se actualiza solo con `BOUNDARY`, `COMMIT` o
   `SELECTION` cuyo `request === "ForNextWord"` (`:839`, `:866`); un `BOUNDARY`
   con otro `request` lo limpia a `null` y un `CHIP` ignorado (`NEXT_WORD` u otro)
   o `ADD_WORD` no lo sobrescribe.
6. **Flags del episodio**: `autocorrect`, `suggestions`, `pack`, `engine` tomados
   del `BOUNDARY` que cierra; si cierra por chip aceptado o sin `BOUNDARY`, de la
   ultima unidad (`ep.lastFlags`, p. ej. el `CHIP` que cierra; nunca del evento
   `COMMIT`). `inactive` si alguna unidad tiene `engine != READY` o `pack == ""`;
   `truncated_word` si algun prefijo alcanza 64 escalares; ambos (y episodios
   incompletos o con `final` vacio) se excluyen de la evaluacion y se cuentan
   aparte. `zero_letter` si `typed` es vacio y `letter_events == 0`.
   `altered_by_boundary` si el final difiere del `typed` sin chip aceptado.
7. **Ajustes**: `by_settings` agrupa por `suggestions=<bool>;autocorrect=<bool>`;
   `by_pack` por `pack` saneado (`<id> <semver>`); `by_request` por
   `ForWord`/`ForNextWord`/`None`/`Other`.

## 4. Replay con el motor (mapeo con la app)

- `ForWord` con prefijo de 1..32 code points: `teclado_blood_suggest_ex_ctx(word,
  prev1, prev2, max_edits, want_corrections)` con `max_edits = 2` si el prefijo
  tiene >= 7 code points y `1` si no (`BloodEngine.maxEditsForWord`) y
  `want_corrections = (code points >= 2)` (`SuggestionPolicy.plan`). Prefijo > 32
  code points o `suggestions=false`: la app no pide (`plan` -> `None`), el replay
  devuelve 0 candidatos.
- `ForNextWord` con 0 letras: `teclado_blood_next_words(prev=prev2,
  current=prev1)`, tal como `runNextWordRequest` recibe `(request.prev,
  request.current)` y `TraceStateBuilder` graba `prev1 = current`, `prev2 = prev`.
- Chips visibles reconstruidos con `buildWordChips` (`:971`; `C -> CORRECTION`,
  `S -> SPLIT`, `P -> PREFIX`, `next_words -> NEXT_WORD`; replica
  `SuggestionPolicy.buildWordChips`: prioridad correccion > split > prefijo,
  deduplicado por texto visible, un split visible reserva hueco, limite 3,
  correcciones filtradas por `isAllowedCorrection`) y colocados con
  `placeInSlots` (`:979`, espejo exacto de `SuggestionPolicy.placeInSlots`:
  `slots[1] = chips[0]` (centro, el mas probable); para `index` 1..`min(size,3)-1`,
  `NEXT_WORD`/`ADD_WORD` prefieren derecha `2` con fallback izquierda `0` y el
  resto prefiere izquierda `0` con fallback derecha `2`; maximo 3 chips).
  La evaluacion lee los chips visibles en orden de slots `[1,0,2]` (centro,
  izquierda, derecha) tanto en `recorded` como en replay; en `recorded` los chips
  del evento se ordenan por slot y se excluye `ADD_WORD`, y en replay la lista
  visible sale de `placeInSlots`. `ADD_WORD` nunca entra como candidato de
  prediccion.
- Episodios con `engine != READY` o `pack == ""` se excluyen (regla `inactive`).

## 5. Definiciones de metricas

- **Letras hasta top1 / top3**: minimo de letras del prefijo en el que la palabra
  final es el chip central (slot 1, primer chip visible) / cualquiera de los chips
  visibles. La unidad de 0 letras cuenta con 0 letras (p. ej. aceptar un
  `NEXT_WORD` ya visible). Si no aparece nunca cuenta como "no alcanzado"
  (`no_hit_words`). La semantica no cambia con el orden por slots: el centro
  sigue siendo el chip mas probable.
- **Medias de letras**: `mean_letters_top1_all` = letras hasta top1 con
  `final_len` como fallback para no alcanzados, dividida entre todas las palabras;
  `mean_letters_top1_reached` = media solo sobre alcanzadas.
- **Ahorro de teclas**: `max(0, len(final) - letras_hasta_top1/top3)` por palabra
  alcanzada; se publica total, media sobre alcanzadas
  (`mean_saved_top1_reached`) y por palabra (`saved_top1_per_word_all`).
- **Cubos y columnas tipo `eval_nextword.ts`**: por cubo (0, 1, 2, 3+ letras),
  `request` y modo, `pairs`, `top1_pct`, `top3_pct`, `recall@5`, `recall@10`,
  `mrr`, `empty_pairs`/`empty_pct` (sin candidatos), `no_hit_pairs`,
  `avg_candidates` y bloque `conditional` (solo pares con candidatos). El ranking
  (`candidates`) usa el orden completo devuelto por el motor en replay y solo las
  etiquetas visibles grabadas en `recorded`; `top1`/`top3` usan siempre los chips
  visibles. `by_pack`/`by_settings` usan las columnas por palabra.
- **Recorded vs replay (`recorded_vs_replay`)**: `words_compared`,
  `top1_both_reached`/`top1_agree_letters`/`top1_diverge_letters`/`top1_replay_only`/
  `top1_recorded_only`/`top1_neither`, `top3_both_reached`/`top3_agree_letters`/
  `top3_diverge_letters`, y por cada unidad con snapshot grabado no vacio
  (`shared_recorded_snapshots`): `snapshot_top1_same` = mismo chip central,
  `snapshot_top3_set_same` = mismo conjunto de etiquetas visibles, y
  `snapshot_visible_list_same` = misma secuencia ordenada de etiquetas visibles
  en slots `[1,0,2]` (sustituye a la comparacion antigua contra la lista completa
  del motor: la traza solo guarda los chips visibles, no la lista completa de
  candidatos).
- **Chips**: numero de `CHIP` (excluye `ADD_WORD`, contado aparte como
  `add_word_taps`), aceptados = `CHIP` con slot valido seguido de `COMMIT
  replace/insert` con la misma etiqueta, ignorados = resto; tasa global y por
  `kind` (`CORRECTION`, `SPLIT`, `PREFIX`, `NEXT_WORD`), mas `taps_at_0_letters`.
  Todo tap cuenta con su `kind` (un slot invalido cuenta como ignorado), de modo
  que `taps = accepted + ignored = sum(by_kind.taps)`.
- **Alteraciones**: palabras con texto tecleado y final distinto, clasificadas
  por chip aceptado (`CORRECTION`/`SPLIT`/`PREFIX`), autocorreccion en frontera
  (`autocorrect=true`, sin chip aceptado) o `unexplained` (incluye cambios en
  frontera sin chip con `autocorrect=false`); aparte los `NEXT_WORD` de 0 letras
  aceptados.
- **Falsos positivos (proxy reproducible)**: en la app el autocambio no es
  silencioso por defecto: `shouldApplyCorrection` solo aplica la correccion top
  si `autocorrect=true`, `auto=true`, longitud >= 4 y la correccion pasa
  `isAllowedCorrection` (un chip rojo se muestra antes; `EditorSession` aplica en
  `commitBoundary`). El proxy reporta (a) palabras grabadas cambiadas en frontera
  sin chip aceptado **y** con `autocorrect=true`
  (`recorded_boundary_autocorrect_words`; las de `autocorrect=false` quedan en
  `alterations.unexplained`) y (b) en replay, palabras sin cambiar, `typed ==
  final`, `autocorrect=true`, `suggestions=true` y >= 4 letras: cuantas
  recibirian un top `C` `auto=true` permitido (`replay_auto_would_change_words`),
  es decir, un autocambio que el usuario no pidio.
- **BACKSPACE**: grupos que reconcilian con `backspaces_total` =
  `backspaces_in_completed_words` (todos los episodios `completed`, incluidos los
  excluidos por inactivos/truncados/`final` vacio) + `backspaces_in_incomplete_words`
  (episodios `!completed`) + `backspaces_outside_words` (fuera de episodio);
  `words_with_backspace` y `mean_backspaces_per_word` siguen sobre palabras
  usables.

## 6. Fixture sintetica y resultados

Fixture ES (122 lineas en el recuento del harness: 121 con salto mas la cadena
vacia final; 117 eventos tras ignorar 3 lineas malas: 1 corrupta, 1 evento
invalido y 1 accion desconocida; 5 segmentos, 14 episodios, 12 utilizables, 2
inactivos): cubre `START`/`STOP`/nuevo campo, `LETTER`, `BOUNDARY` space, `CHIP`
aceptado e ignorado, `COMMIT replace`/`insert`, `BACKSPACE`, `ADD_WORD`, accion
desconocida y linea corrupta, palabras por prefijos 0/1/2/3+,
`NEXT_WORD` a 0 letras (aceptado e ignorado), `CORRECTION`, `PREFIX` (aceptado e
ignorado), `SPLIT`, palabra larga de 33 letras (sin `ForWord` a partir de 33),
truncado de `before` a 256 escalares y `after` a 64, y ajustes
`suggestions=false` y `autocorrect=true`; campos con `engine=UNAVAILABLE`/`pack=""`
y `engine=IDLE` quedan excluidos (`inactive`). EN (3 palabras) y RU (3 palabras)
cubren `hello`/`world`/`there` y `привет`/`как`/`мир` con `NEXT_WORD` a 0 letras.

Comandos usados (desde `teclado_blood_core/`, libs host baseline K25a
`268628c1d0fd484678010caa9b24b5826a91a54ff4051cd2e52c420df654612f` y K25b
`d0895e2a8c4dc902f17f9f371e8583bc3fb36a5d6413f4f9fc285ad5d33b97a2`):

```sh
bun scripts/replay_traces.ts --traces eval/predictions/traces-synthetic/es/traces.jsonl --pack packs/es --lib <lib> --lang es --label baseline --out eval/predictions/traces-k25h/baseline/es
bun scripts/replay_traces.ts --traces eval/predictions/traces-synthetic/en/traces.jsonl --pack packs/en --lib <lib> --lang en --label baseline --out eval/predictions/traces-k25h/baseline/en
bun scripts/replay_traces.ts --traces eval/predictions/traces-synthetic/ru/traces.jsonl --pack packs/ru --lib <lib> --lang ru --label baseline --out eval/predictions/traces-k25h/baseline/ru
bun scripts/replay_traces.ts --traces eval/predictions/traces-synthetic/es/traces.jsonl --pack packs/es --lang es --label recorded-es --recorded --out "$CACHE/tb-k25/h/recorded/es"
```

(y lo mismo con la lib K25b y `--label k25b`). Resultados (replay por palabra):

| Idioma | Lib | Palabras | top1 % | top3 % | letras top1 (todas) | ahorro top1 (alcanzadas) | cubo 0: pares/empty/avg cand/cond top1 % | recorded vs replay top1 (ambos/iguales/divergen/solo replay/solo recorded/ninguno) | snapshots grabados / centro igual / conjunto igual / lista visible igual |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- |
| es | baseline | 12 | 66.67 | 66.67 | 5.833 | 1.25 | 8 / 1 / 4.25 / 14.29 | 4 / 2 / 2 / 4 / 1 / 3 | 5 / 4 / 3 / 3 |
| es | K25b | 12 | 66.67 | 66.67 | 5.833 | 1.25 | 8 / 0 / 7.75 / 12.50 | 4 / 2 / 2 / 4 / 1 / 3 | 5 / 4 / 2 / 2 |
| en | baseline | 3 | 100.00 | 100.00 | 3.000 | 2.00 | 2 / 0 / 7.00 / 50.00 | 1 / 1 / 0 / 2 / 0 / 0 | 1 / 1 / 0 / 0 |
| en | K25b | 3 | 100.00 | 100.00 | 3.000 | 2.00 | 2 / 0 / 7.00 / 50.00 | 1 / 1 / 0 / 2 / 0 / 0 | 1 / 1 / 0 / 0 |
| ru | baseline | 3 | 100.00 | 100.00 | 1.333 | 2.667 | 2 / 0 / 3.00 / 50.00 | 1 / 1 / 0 / 2 / 0 / 0 | 1 / 1 / 0 / 0 |
| ru | K25b | 3 | 100.00 | 100.00 | 1.333 | 2.667 | 2 / 0 / 3.00 / 50.00 | 1 / 1 / 0 / 2 / 0 / 0 | 1 / 1 / 0 / 0 |

Diferencias baseline vs K25b en esta fixture (completas; EN y RU identicos, solo
cambian `label` y `harness.lib_sha256`):

- ES replay, cubo 0 y `by_request.ForNextWord` (contexto `ForNextWord` sin filas):
  baseline devuelve 0 candidatos y K25b aplica su fallback unigrama; cambian
  `empty_pairs 1 -> 0`, `empty_pct 12.50 -> 0.00`, `avg_candidates 4.25 -> 7.75`,
  `conditional.pairs 7 -> 8`, condicional `top1/top3/recall@5/recall@10 14.29 ->
  12.50` y `conditional.mrr 0.1429 -> 0.125`.
- ES `recorded_vs_replay`: `snapshot_top3_set_same 3 -> 2` y
  `snapshot_visible_list_same 3 -> 2` (el centro sigue igual en 4 y
  `shared_recorded_snapshots` en 5); el snapshot de `ForNextWord` sin filas pasa de
  coincidir a diferir con el fallback de K25b.
- Resto de ES (overall, `recorded`, cubos 1/2/3+, `ForWord`/`None`, chips,
  alteraciones, FP, BACKSPACE) y todo EN/RU: identicos.

Metricas de chips/alteraciones/FP/BACKSPACE (ES, iguales en baseline y K25b):
6 taps (4 aceptados, 2 ignorados; 2 a 0 letras), `CORRECTION` 1/1, `NEXT_WORD`
1/2, `PREFIX` 1/2, `SPLIT` 1/1, `ADD_WORD` 1; alteradas 4/11 (CORRECTION 1,
SPLIT 1, PREFIX 1, frontera autocorrect 1, sin explicar 0), 1 `NEXT_WORD` de 0
letras; proxy FP: 1/12 palabras cambiadas en frontera sin chip con
`autocorrect=true`, 0/1 autocambios replay en palabras sin cambiar; BACKSPACE:
total 1 = completadas 1 + incompletas 0 + fuera 0, 1/12 palabras usables con
borrado. EN: 1 tap `NEXT_WORD`, 0 alteradas, 0/2 autocambios replay, 0
BACKSPACE; RU: 1 tap `NEXT_WORD`, 0 alteradas, 0/1 autocambios replay, 0
BACKSPACE. `recorded` usa solo los chips grabados: en ES 5/12 top1 (41.67 %) y
EN/RU 1/3 (33.33 %) porque la app real no graba chips en `LETTER` ni `BOUNDARY`
(resultado asincrono sin evento), por eso `recorded` pierde aciertos frente a
replay (solo replay 4, solo recorded 1 en ES).

## 7. Privacidad (prueba negativa) y limitaciones

- `metrics.json` y `report.md` solo contienen contadores, ratios, etiquetas
  blanqueadas (`safeKind`/`safeRequest`/`safeEngine`/`safePack` y `META_RE` para
  `app`/`abi`) y el `--label` que aporta el usuario (emitido tal cual, no viene de
  la traza); nunca texto de la traza (palabras, etiquetas de chips, `char`,
  `before`/`after`). Prueba negativa ejecutada sobre los resultados versionados:
  `grep -rwoE 'hola|que|tal|perro|perrro|casa|holanque|sol|blorf|hipopotomonstrosesquipedaliofobia|hello|world|there|привет|как|мир' eval/predictions/traces-k25h/`
  no devuelve ninguna coincidencia (0 lineas).
- La fixture y los resultados versionados son sinteticos; no habia trazas reales
  en `$CACHE/tb-k25/traces/`. Para trazas reales: ejecutar con `--out` fuera del
  repo (p. ej. `$CACHE/tb-k25/h/recorded/...`) y no versionar las salidas.
- Limitaciones: fixture diminuta (12/3/3 palabras) no representa al usuario; los
  chips grabados de la app solo existen en `CHIP`/`ADD_WORD`/`SELECTION` (modo
  `recorded` infravalora aciertos); la traza no guarda la lista completa de
  candidatos del motor, por eso `recorded` solo puntua la tira visible y el
  ranking de `recorded` usa solo esas etiquetas; el proxy de falsos positivos mira
  solo el top `C` `auto` permitido y cambios en frontera con `autocorrect=true`;
  un chip con slot fuera de `0..2` cuenta como tap ignorado; `t` no se usa; no se
  modela personalizacion/aprendizaje ni `known` (la regla `ADD_WORD` se observa
  en la traza, no se recalcula).

Evidencia de corridas, hashes, doble corrida `cmp`, `git diff --check` y gates:
`$CACHE/tb-k25/h/evidence.txt`.

## Extension K30: trazas v2 y analizador offline

- El parser de `scripts/replay_traces_lib.ts` acepta `bloodboard-traces-v1` y
  `bloodboard-traces-v2` (cabecera v2 con `app`, `app_code`, `android_api`,
  `abi`; acciones v1 sin cambio mas `RESULT` y `HOST`; `STOP.reason`
  `field_end`/`disabled`); las metricas v1 de `replay_traces.ts` no cambian.
- `scripts/analyze_traces.ts --traces <file> --out <dir> [--format auto|v1|v2] [--json]`
  escribe `summary.json` (schema_version 1) y `report.md` deterministas con
  contadores, percentiles enteros en ms (nearest-rank) y enums blanqueados:
  acciones, segmentos START..STOP (con implicitos y un corte adicional ante
  retroceso de `t`, que no se reinicia por campo), intervalos LETTER->LETTER,
  BOUNDARY/SELECTION->siguiente, CHIP->COMMIT, CHIP->HOST, latencias `RESULT`
  por `outcome`/`request` y huecos de `request_id`, decisiones/fallos `HOST`,
  chips sin `HOST`/`COMMIT` y anomalias (seleccion que colapsa composicion,
  topes, `STOP` ausente en v2). Privacidad: nunca escribe ni imprime texto
  crudo de la traza; los errores solo indican linea/indice y tipo; una prueba
  negativa con centinelas vive en `scripts/analyze_traces.test.ts`.
- Fixture sintetica v2: `eval/predictions/traces-synthetic/v2/es/traces.jsonl`
  (varios campos `STOP field_end` sin reinicio de `t`, segmento implicito,
  reactivacion con `t` menor, `RESULT` ok/stale/error/cancelled, `HOST`
  Replace/Insert/Ignore con `ok=false`, `STOP disabled`, topes de snapshot).
- Fixtures v1 existentes (`eval/predictions/traces-synthetic/{es,en,ru}/`) y
  resultados versionados en `eval/predictions/traces-k25h/` siguen siendo la
  referencia de replay; `bun scripts/validate_packs.ts` y
  `bun test scripts/analyze_traces.test.ts` son los gates Bun del core.
