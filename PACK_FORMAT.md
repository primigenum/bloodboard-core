# teclado_blood_core: pack format and C API

`teclado_blood_core` is a generic, data-driven prediction engine written in Blood. No language-specific
rules (diacritics, case tables, plural endings, edit costs, suggestion limits) are compiled into the
engine: they all come from the pack directory passed to `Engine.load(dir)` / `teclado_blood_init(...)`,
so the same binary can load any compatible pack without recompiling. Segmentation is available in the
Blood API and tests; the C ABI exposes prefix prediction, next-word prediction, autocorrection, the
fused legacy `suggest` (prefix candidates plus optional correction) and the extended
`teclado_blood_suggest_ex` (ranked corrections `C`, space-separated splits `S` and prefix completions
`P`, with scores, an `auto` flag and a candidate `origin` byte), the contextual
`teclado_blood_suggest_ex_ctx` (two-word context for prefix ranking), the user dictionary
(`teclado_blood_is_known`,
`teclado_blood_user_add`, `teclado_blood_user_clear`) and local n-gram learning
(`teclado_blood_learn`, `teclado_blood_learn_clear`, `teclado_blood_set_personalization`).

## Pack directory

A pack is a directory whose root is the language/layout payload (no nested locale directory). The
Android shell will install an extracted pack at `filesDir/teclado_blood/lang/<id>/`.

```text
packs/es/
  manifest.json   required, pack metadata and file inventory
  rules.json      required, language rules
  lexicon.txt     required, word/frequency table
  ngrams.txt      required, context/next-word table
```

The pack `.zip` places these files at its root (`manifest.json`, `rules.json`, `lexicon.txt`,
`ngrams.txt`); no directory prefix and no extra files are inside the current ES archive.

### manifest.json

```json
{
  "schema_version": 1,
  "id": "es",
  "version": "0.2.4",
  "layout": "qwerty_es",
  "license": "CC-BY-2.0-FR",
  "source": "Tatoeba spa_sentences.tsv (CC BY 2.0 FR) + BloodBoard curated lexicon and n-grams",
  "attribution": "Tatoeba contributors, CC BY 2.0 FR, https://tatoeba.org; BloodBoard project",
  "files": [
    {"path": "rules.json", "size": 2422, "sha256": "324cad9d62d3b93461b83e6291a429176efdb1a12ca0004b49b30d12b91714b5"},
    {"path": "lexicon.txt", "size": 302352, "sha256": "85030db7c4afa922c4ffe962415d1be2ec04772d26f554f04f1ec46a0cbcdbed"},
    {"path": "ngrams.txt", "size": 2097147, "sha256": "c0a9a69f779bd18bf4d7166bb460c664a5e0e72af94dd7ff388d078d3856f5a5"}
  ]
}
```

Validation rules (`Engine.load`):

- `schema_version` must be `1`; `id`, `version`, `layout`, `license`, `source` and `attribution` must be
  non-empty strings.
- `files` is a non-empty list and must include `rules.json`, `lexicon.txt` and `ngrams.txt`.
- Each `path` is a single relative filename: non-empty, not absolute, not `.` / `..` / `manifest.json`,
  and containing no `/`, `\` or NUL byte. Duplicate paths are rejected.
- Each `sha256` is exactly 64 lowercase hexadecimal characters. Each file is read, its byte length must
  equal `size`, and `SHA-256(bytes)` must equal `sha256`; otherwise loading fails.
- Any file in `files` is read and hash-checked; only the three required files are parsed into engine
  state in 0.1.0.

**A file never contains its own `sha256`.** In particular `manifest.json` does not list itself in
`files[]` (and the engine rejects `manifest.json` as a listed path). The size and SHA-256 of the pack
`.zip` (and therefore of the archive that contains `manifest.json`) live outside the pack, in
`build/packs/es-0.2.4.json` and in the embedded `catalog.json` of the app. This avoids a
circular hash dependency.

### rules.json

All fields are required for schema 1. Arrays that carry replacement pairs use `{"from": "...", "to": "..."}`.

| Field | Meaning |
| --- | --- |
| `schema_version` | Must be `1`. |
| `word_chars` | Allowed word scalars. Upper forms are accepted through `upper`. `is_valid_token` accepts a non-empty token whose scalars are all a `word_char` (or its accepted upper form) or an internal `-` (U+002D) strictly between two word scalars: no leading, trailing or consecutive `-`, and several internal hyphens are allowed (`deep-research`, `a-b-c`). `-` is not a word scalar in the three shipped packs, which exclude it from `word_chars`, so `is_word_char` and `alphabet` omit it; the same token rule applies to lexicon tokens, n-gram tokens, `user_add` and `learn`; invalid inputs such as `deep-`, `--` or `-research` emit no `suggest_ex`/`suggest_ex_ctx` candidates. `=` (U+003D) is rejected because it is the reserved `suggest` wire header marker. ES uses `a-z` plus `ñ` and accented vowels (`áéíóúü`); EN uses `a-z` plus `'`; RU uses the full lowercase Cyrillic alphabet including `ё`, `ъ`, `ь` and `й`. |
| `fold` | Scalar-to-string folding table applied one Unicode scalar at a time. Unmapped scalars pass through. Used for case folding and diacritic folding (ES 0.2.4 maps uppercase to lowercase and accents/umlaut to plain vowels but keeps `ñ`/`Ñ` folded to `ñ`, distinct from `n`; EN maps `A-Z` to `a-z` and `’` to `'`; RU maps uppercase Cyrillic `А-Я` and `Ё` to lowercase, keeping `ё` distinct from `е`). Each `from` must be exactly one scalar; `to` must be non-empty. |
| `prefix_fold` | Optional list (default empty, so older packs remain valid) applied only when matching prefix candidates, after `fold`. ES maps `ñ` to `n` here so typing `manan` still reaches `mañana` while exact corrections keep `ñ` distinct. Same `{from, to}` shape and validation as `fold`. |
| `upper` | Lowercase-to-uppercase scalar table. Defines case detection (`Lower`, `Capitalized`, `Upper`, `Mixed`) and the uppercase applied to suggestions/corrections. Each `from` and `to` must be one scalar; `to` cannot be `=` (reserved `suggest` header marker). |
| `accept_capitalized` | If true, `is_known` also accepts the capitalized form of a lexicon word. |
| `accept_uppercase` | If true, `is_known` also accepts the full uppercase form of a lexicon word. |
| `accent_edit_cost` | Cost reported when a folded input exactly matches a folded lexicon word but the unaccented/casefolded spelling differs and no applied-case form is accepted (e.g. `accion` -> `acción`). Must be > 0. |
| `max_suggestions` | Upper bound on returned candidates for `predict` and `next_words`; `1..64`. |
| `max_edits_cap` | Upper bound applied to `autocorrect`'s `max_edits` parameter; `1..8`. |
| `plural_rules` | Ordered suffix rules `{from, to}` evaluated on folded forms to propose singular stems (`folded` ending in `from` is replaced by `to`). All matching rules contribute deduplicated candidates in order; a matching stem found in the lexicon makes the plural known and valid for autocorrect and segmentation. `from` must be non-empty. ES uses `ces->z`, `es->""`, `s->""`; EN uses `ies->y`, `es->""`, `s->""`; RU uses `[]`. |

### lexicon.txt

UTF-8 text, one entry per line:

```text
word<TAB>frequency
```

- Blank lines and lines whose trimmed text starts with `#` are ignored.
- Exactly two tab-separated fields; the word must satisfy `is_valid_token(rules)`.
- `frequency` is an unsigned decimal integer in `0..1_000_000_000_000_000` (`1e15`). On a duplicate
  exact word the highest frequency wins. Entries are stored sorted by folded key, then word, and looked
  up with binary search.

The ES pack `lexicon.txt` (0.2.4) has 25,509 unique words (302,352 bytes): the 1,100 manually curated
BloodBoard words, 3 curated supplement words (`transcripción`, `transcripciones`,
`transcribir`; the Tatoeba export contains no `transcrip-` token), and 24,406 forms mined from the Tatoeba Spanish
sentences export (`spa_sentences.tsv.bz2`, 444,524 sentences, 3,238,321 tokens; CC BY 2.0 FR). Keeping
`ñ` distinct in `fold` changed key grouping and lets `niño`, `año`, `peña`, `mañana` and `pingüino`
keep their `ñ` in the lexicon. The
mined frequencies are added to curated entries; for folded keys without a curated entry the most
frequent lowercase surface is kept when its corpus count is `>= 4` (uppercase-only forms and
single-letter words other than `a`, `e`, `o`, `u`, `y` are dropped). The generated files are
reproducible from the curated snapshots `scripts/es_curated_lexicon.txt` and
`scripts/es_curated_ngrams.txt`.

The EN pack `lexicon.txt` (0.2.0) has 31,383 unique words (363,870 bytes): 207 curated BloodBoard
words (function words, conversation/technology terms and contractions such as `don't`, `it's`,
`i'm`, `can't`, `won't`, `you're`) plus 31,176 forms mined from the Tatoeba English export
(`eng_sentences.tsv.bz2`, 2,043,615 sentences, 15,780,247 tokens; CC BY 2.0 FR), with no
effective mining cap (the `maxMinedWords` guard is 400,000 since 0.2.0; 27,662 lower-frequency
surfaces are dropped by the `minWordCount = 4` threshold). Lowercase-only surface counting is kept,
`'` is a word character, curly `’` is normalized to `'` while mining, and common missing-apostrophe
spellings (`dont`, `cant`, `wont`, `im`, `doesnt`, ...) are excluded so autocorrection can restore
the contraction. Single-letter words `a` and `i` are allowed.

The RU pack `lexicon.txt` (0.2.0) has 55,361 unique words (1,104,616 bytes): 152 curated
BloodBoard words (function words, single letters `в`, `и`, `с`, `к`, `о`, `у`, `я`,
conversation/technology terms and `ё` forms such as `всё`, `ещё`, `её`, `идёт`) plus 55,209 forms
mined from the Tatoeba Russian export (`rus_sentences.tsv.bz2`, 1,246,798 sentences, 7,127,395
tokens; CC BY 2.0 FR), with no effective mining cap (the `maxMinedWords` guard is 400,000 since
0.2.0; 90,036 lower-frequency surfaces are dropped by `minWordCount = 4`). Single-letter words
`а`, `в`, `и`, `к`, `о`, `с`, `у`, `я` are allowed.

All three packs are generated by the per-pack builder; `<pack>` is `es`, `en` or `ru`, the
corresponding `rules.json` must already exist in `<output_dir>`, and the curated snapshots are
`scripts/{es,en,ru}_curated_{lexicon,ngrams}.txt`:

```sh
# from teclado_blood_core/ (the .tsv files are decompressed Tatoeba exports)
bun scripts/build_pack_data.ts es /path/to/spa_sentences.tsv packs/es
bun scripts/build_pack_data.ts en /path/to/eng_sentences.tsv packs/en
bun scripts/build_pack_data.ts ru /path/to/rus_sentences.tsv packs/ru
```

### ngrams.txt

UTF-8 text, one entry per line:

```text
context<TAB>next<TAB>weight
```

- Blank lines and `#` comment lines are ignored; exactly three tab-separated fields.
- `context` is one or two words separated by a single space. Each context word and `next` must satisfy
  `is_valid_token(rules)`. Context words are folded on load with `rules.fold`; `next` is kept verbatim
  and need not appear in the lexicon (it is returned as a candidate when the context matches).
- `weight` is an unsigned decimal integer in `0..1e15`. Duplicate candidates in one context keep the
  highest weight.
- Lookup in `next_words(prev, current)`:
  1. Contexts are folded with `rules.fold`. With non-empty `current`, the two-word context
     `(fold(prev), fold(current))` (when `prev` is non-empty) and the one-word context `fold(current)`
     (stored with empty previous key) are queried together; with empty `current` and non-empty
     `prev`, the one-word context `fold(prev)` (the stored bigram for the preceding word) is queried.
  2. Each queried context contributes its strongest `NEXT_MAX_ROWS = 32` rows by weight descending
     then lexicographic text, deduplicated by exact surface across contexts and keeping the trigram
     and bigram weights of the same surface; the context weight total `T` sums every row of the full
     context, not only the truncated top rows.
  3. Candidates are ranked by deterministic linear interpolation of trigram, bigram and unigram
     probabilities with `CTX_LAMBDA_TRIGRAM = 0.65`, `CTX_LAMBDA_BIGRAM = 0.25`,
     `CTX_LAMBDA_UNIGRAM = 0.10` and `CTX_SCORE_SCALE = 1e9`; when the trigram context has no
     rows, the bigram and unigram terms use `NEXT_BIGRAM_ONLY_LAMBDA_BIGRAM = 0.18` and
     `NEXT_BIGRAM_ONLY_LAMBDA_UNIGRAM = 0.04`:
     `score = round(1e9 * (λ3·w3/T3 + λ2·w2/T2 + λ1·freq/total) / active)`,
     where `active` is the sum of the weights of the orders with rows (missing orders renormalize
     away; the unigram-only context yields the same normalized score as the default weights),
     `freq` is the maximum folded-lexicon frequency of the candidate surface (including user
     words while personalized) and `total` is the lexicon frequency sum (plus `user_total_freq` while
     personalized). While personalized with a non-empty user dictionary, each user word whose folded
     key is not already offered by a context candidate joins the pool with trigram and bigram weights
     `0`, so it competes through `freq`/unigram only and never displaces a pack candidate with a higher
     score. When the queried context has no pack rows, the context word (the folded current word, or
     the folded previous word when current is empty) is an active user-dictionary key, and the visible
     strip (`min(3, max_suggestions)` leading candidates) would hold no user word, the user words are
     promoted ahead of the remaining candidates; learned-only rows stay listed after them.
  4. If neither a trigram nor a bigram context has rows, `next_words` does not return empty (unless
     `max_suggestions = 0`): it falls back to deterministic unigrams up to `max_suggestions`. While
     personalized with a non-empty user dictionary, the fallback first emits the user words ordered by
     insertion weight descending then text ascending (capped by `max_suggestions`) and fills the
     remaining slots with pack unigrams, one surface per folded lexicon key (highest frequency, then
     text ascending), ordered by frequency descending then text ascending, skipping folded keys already
     offered by the user layer. With no active user words (or personalization disabled) the fallback is
     pack-only.
  5. Ranked candidates are ordered by score descending, then lexicographic text ascending, and
     truncated to `max_suggestions`. Learned rows fuse in as documented in "Personal dictionary and
     local learning" (`merge_learned_next`). Decontaminated ES/EN/RU metrics, `empty_rate` and host
     latency for this contract are in `eval/predictions_k25b.md`.
  6. Candidate origin (`p` pack, `u` user dictionary, `l` local learning): a candidate whose folded
     key is in an active user dictionary is `u`, including user words that joined the context pool
     with zero n-gram weight and user words in the unigram fallback; otherwise a candidate backed by
     a pack context row or a pack lexicon key is `p`; otherwise a candidate that exists only as a
     learned row (absent from the queried pack context rows and from the pack lexicon) is `l`. The
     fallback emits user words as `u` and pack unigrams as `p`; there is no `l` in the fallback
     because learned rows are context rows only. `user_add` does not insert words already known by the pack
     (including accepted case/plural forms) and returns `0` as a no-op, so a folded-key collision
     between the layers resolves to `u`.

The ES pack `ngrams.txt` (0.2.4) contains 134,542 entries (2,097,147 bytes): the 81 curated entries
(the 75 earlier rows plus the 6 curated `hola`/`hola que` rows) plus 134,461 entries mined from the
same Tatoeba export (count `>= 3`, 224,569 candidates; 6,378 contexts already in the curated set
were skipped; 14,199 two-word rows ranked beyond 32 per context and 7,434 one-word rows beyond
1,280 per context were pruned, and 68,475 rows did not fit the remaining byte budget). The EN pack
(0.2.0) contains 129,779 entries (2,097,129 bytes): 49 curated plus 129,730 mined (837,914
candidates with count `>= 3`; 103,262 two-word rows beyond 32 per context and 100,655 one-word rows
beyond 192 per context pruned; 504,267 rows skipped by the byte budget). The RU pack (0.2.0)
contains 78,152 entries (2,097,148 bytes): 43 curated plus 78,109 mined (480,964 candidates with
count `>= 3`; 34,110 two-word rows beyond 32 per context and 65,976 one-word rows beyond 192 per
context pruned; 302,769 rows skipped by the byte budget). Mined rows for contexts already present
in the curated set are skipped so the curated next-word behavior is preserved. Rows are ranked by
weight descending (ties by context then next); two-word contexts keep at most the top 32 rows
(`NEXT_MAX_ROWS` in the engine), which are the only rows the next-word candidate window can
surface. One-word contexts also feed contextual prefix predictions (`ctx_collect`), whose
`collect_next` scan walks every row of the context, so they are capped too: 1,280 rows for ES and
192 rows for EN/RU (`maxRowsPerOneWordContext` in `scripts/build_pack_data.ts`). The caps were
chosen from heldout, typing-goal and latency measurements: heldout next-word top1 (bigram/trigram)
is ES 12.27/15.80, EN 11.13/14.19 and RU 10.26/12.79 (was 12.21/15.62, 10.14/11.60 and 9.30/10.62),
the default typing-goal actions improve or stay flat in every strategy and language, ES unseen-text
B stays within the 0.5% tolerance (-0.26% `next_word`, +0.39% `prefix`, +0.37% `greedy` against the
previous pack), and host `suggest_ex_ctx` p95 drops (empty scenario: ES short-prefix typing 2.49 ms
-> 1.43 ms, EN 1.26 -> 0.44 ms, RU 0.66 -> 0.53 ms). When the 2 MiB payload is full, the remaining
rows are skipped. All three packs are generated by `scripts/build_pack_data.ts`; that script writes
only `lexicon.txt` and `ngrams.txt` (manifest, zip and `build/packs/<id>-<version>.json` are
assembled separately) and refuses to write anything, exiting non-zero, when a payload would exceed
2 MiB or the pair would exceed 4 MiB. The total payload (rules + lexicon + n-grams) of every pack
stays within the 2 MiB per-file and 4 MiB total caps (ES 2,401,921 B, EN 2,404,419 B, RU 2,611,015 B).

## Engine behaviour (Blood API)

- `Engine.load(dir) -> Engine needs { std.sys.Fs } fails { EngineError }` returns an engine with empty
  personal layers, personalization enabled, or one of `Io`, `BadJson`, `InvalidManifest`,
  `InvalidRules`, `BadLexicon`, `BadNgrams`, `MissingFile`, `BadSize`, `BadHash`. The pack data is
  immutable after load; the personal layers documented below are mutable per engine.
- `Engine.is_known(engine, word)`: exact lexicon word, accepted capitalized/uppercase form, a plural
  stem present in the lexicon, or (when personalization is enabled) a folded key present in the user
  dictionary.
- `Engine.predict(engine, prefix)`: all lexicon words whose folded form starts with the folded prefix,
  with the prefix's case pattern applied (`Lower`, `Capitalized`, `Upper`; `Mixed` keeps the stored
  spelling). When the folded prefix is itself a lexicon key with maximum frequency `>= 500`, the exact
  word is placed first and any other pack candidate with `candidate.freq * 20 < exact.freq` is dropped
  (relative frequency floor); user-dictionary candidates are exempt from this floor while personalized
  (see "Personal dictionary and local learning"). For prefixes of at most two Unicode scalars the remaining candidates with
  at most two extra scalars are ranked before the rest, both groups by frequency; longer prefixes rank
  the remaining candidates by frequency. Ties use UTF-8 byte length ascending, then lexicographic order;
  prefixes without a prioritized exact word keep the same frequency-first ranking. Matching also
  compares the `prefix_fold`-folded prefix against each key's `prefix_fold` form, so ES `manan`
  reaches `mañana` while `fold` keeps `ñ` distinct. With `packs/es` 0.2.4 this yields
  `a` -> `a, al, año`, `va` -> `va, vale, vas`, `van` -> `van, vano`, `ah` -> `ah, ahí, ahora`,
  and keeps `rap` -> `rápido, rápida, rápidamente`; small packs without a frequent exact word (for
  example the mini-pack `ca`) keep frequency order.
- `Engine.autocorrect(engine, word, max_edits)`: returns `Option<str>`. Valid words return `None`.
  Distance is a bounded Damerau-Levenshtein (optimal string alignment) over Unicode scalars of the
  folded forms (insertion, deletion, substitution and adjacent transposition) with the cap
  `min(max_edits, max_edits_cap)`; candidates whose folded scalar count differs by more than the cap
  are skipped. Bytes are never used as the edit unit, so non-ASCII packs count one edit per scalar
  (e.g. a Cyrillic deletion or substitution). A folded distance of 0 whose unaccepted exact spelling
  differs costs `accent_edit_cost`. Best candidate is chosen by cost ascending, frequency descending,
  lexicographic ascending; the input's case pattern is applied to the result. `max_edits = 0` admits
  only cost-0 matches, which are already accepted valid words, so it returns `None`. Internally,
  `autocorrect` reuses one scalar vector and one `3 * (key_count + cap + 1)` DP scratch buffer across
  all lexicon candidates instead of allocating per candidate.
- `Engine.suggest(engine, text, max_edits, want_autocorrect) -> SuggestResult` (fields:
  `correction: Option<str>`, `candidates: Vec<str>`): folds `text` once, then computes
  `predict`-identical candidates and, only when `want_autocorrect` is true, the
  `autocorrect`-identical correction from the same folded key. The public `predict`, `autocorrect` and
  `is_known` entry points delegate to the same folded helpers, so results are exact and no export
  changes behaviour.
- `Engine.suggest_ex(engine, word, prev, max_edits, want_autocorrect) -> Vec<SuggestExItem>` (fields
  `kind`, `text`, `score`, `auto`, `origin`): deterministic extended suggestions ranked `C` then `S`
  then `P`, max 3 `C`, 3 `S` and 10 `P`; all scores are non-negative and larger is better (`C` score
  `(100 - min(rank_cost, 99)) * 10^12 + min(freq, 999999999) * 1000 + min(ctx, 999)`, `S` score
  `max(0, 1_000_000 - round(cost * 1000))`, `P` score = folded max frequency in `suggest_ex` and in
  `suggest_ex_ctx` without context (interpolated score documented under `suggest_ex_ctx`). `auto` is true only
  for the top `C` candidate when `want_autocorrect` is true. Empty input returns 10 `P` prefixes.
  `origin` is the provenance byte: `p` (pack lexicon or pack n-gram), `u` (user dictionary while
  personalization is enabled) or `l` (local learning). `suggest_ex` and `suggest_ex_ctx` emit only
  `u` or `p`: `C` and `S` report `u` when the candidate text, or any space-separated piece of a split,
  folds to a key held by the active user dictionary; `C` and `S` surfaces otherwise come from the
  pack lexicon. While personalization is enabled a non-empty user dictionary also contributes `C`
  and `S` candidates with the same length/edit thresholds, cost formulas and input case application
  as pack words. The layers do not exclude each other by folded key: `user_add` only refuses exact,
  accepted case/plural and existing user keys, so a word whose folded key is a pack key with a
  different surface (user `cafe` against pack `café`, user `CaSa` against pack `casa`) is stored.
  `origin` is then assigned by folded key: colliding `C` surfaces from both layers enter the same
  ranking (`rank_cost`, frequency, context, text; the pack surface ranks ahead when its frequency is
  higher) and all of them report `u`, including the pack one; a colliding split piece takes the pack
  surface (`lex_piece_surface` prefers the pack lexicon) and also reports `u`. An empty dictionary
  leaves pack results and order unchanged. `P` reports `u` when the
  candidate's folded key is in the active user dictionary (both user and pack prefix candidates) and
  `p` otherwise. Local learning never surfaces as a `C`/`S` surface, so `l` is not emitted by
  `suggest_ex`/`suggest_ex_ctx`; it appears only in `next_words` context candidates whose only
  source is a learned row.
  - **C (corrections)**: skipped for empty/invalid/Mixed-case input, known surface forms (including
    accepted case/plural) and folded scalar length `< 4`; `max_edits` is capped to
    `min(max_edits, max_edits_cap, 2)` (two edits for 4+ scalars). Candidates come from (a) exact
    folded-key surface restorations (accents/umlaut, `rank_cost` 0), (b) missing first letter: prepend
    each unique folded `word_chars` scalar to the folded key and look it up (`rank_cost` 1), and
    (c) bounded OSA over folded lexicon keys up to the capped distance (`rank_cost` = distance).
    Pack candidates are pre-selected by an in-memory deletion-variant index built at
    `Engine.load` (pack format unchanged): every distinct folded key registers its zero-, one- and
    two-deletion variants as `(variant scalar length, 32-bit rolling hash, first word index)`
    entries sorted by that tuple and grouped by variant length (8 bytes per entry, about 1 + m +
    m*(m-1)/2 entries for a key of m scalars; ~7.4 MB for a 26k-word pack, ~17.5 MB for the 55k-word
    full RU trial). A probe hashes its own variants and binary-searches only the buckets at
    `len`, `len - 1` and `len - 2` (empty buckets are skipped, keys above 255 scalars register no
    variants), then verifies each candidate with the exact OSA distance, so probe cost does not
    grow with lexicon size. While personalized with a non-empty dictionary the scan covers the
    sorted `user_words` (binary search for (a)/(b), scalar-count length pruning for (c)); user
    surfaces get the input case applied like pack surfaces.
    Rank order is `rank_cost`, frequency descending, previous-word bigram weight descending, then
    lexicographic text; `ctx` is the bigram weight of `(fold(prev), candidate_key)` when `prev` is
    non-empty. Input case pattern (`Lower`/`Capitalized`/`Upper`) is applied to candidate surfaces.
    `auto` requires the top candidate to have `dist <= 1 && rank_cost <= 1`. A `rank_cost` 0
    candidate (surface-only restoration) is `auto` only when the input carries no diacritics of its
    own (`fold` + input case applied to the key reproduces the typed word), so missing accents are
    restored but an existing accent is never moved (`vértio` -> `vertió` stays `auto = 0`). With a
    `rank_cost` 1 top and more than one `C`, `auto` needs a unique candidate at the cheapest
    `rank_cost`, or, against a second candidate at the same `rank_cost`, a wide margin on any
    available signal: `top.freq >= second.freq * 10`, context
    `top.ctx > 0 && top.ctx >= second.ctx * 2 && top.freq * 4 >= second.freq * 3`, or the top listed
    among the `P` prefixes (`top` in `predict`) with `top.freq * 2 >= second.freq * 3`. Minimal
    pairs therefore stay `auto = 0` (`maol` -> `mal`, `rova` -> `roja`), while context can break
    ties (`vion` with `prev = "un"` -> `avión` auto, with `prev = "el"`/`"la"` -> auto 0).
    `want_autocorrect = 0` suppresses `C` only.
  - **S (splits)**: only when the input is not a valid surface/known form, the whole folded key is
    absent from the lexicon, the case pattern is not `Mixed`, length is 5..24 scalars, and the token
    is valid. DP over folded scalar positions finds up to 4 best paths (`SPLIT_K = 4` per
    `(position, parts)`) with 2..4 pieces of 1..16 scalars. Unigram cost is
    `ln(total_freq) - ln(freq + 1)`; bigram cost is `max(0, ln(prev_freq) - ln(bigram_weight))` when
    the bigram exists, else penalty `4.0`. A 1-letter piece needs frequency `>= freq3000` (the
    3000th lexicon frequency) with at most 2 single-letter pieces; a 2-letter piece needs
    frequency `>= freq3000` or adjacent bigram support on the path. Paths with cost `> 45.0` are
    rejected; up to 3 splits within `best_cost + 2.0` are returned by cost then text. Case is
    applied (`Lower`, `Capitalized` first piece, `Upper` all pieces). Each piece uses the lexicon
    surface whose cased form matches the typed slice for that piece when it exists, otherwise the
    most frequent surface of the piece key, so typed accents and `ñ` survive (`buenosdias` ->
    `buenos días`, `bañocasa` -> `baño casa`). Piece keys and surfaces come from the pack lexicon
    and, while personalized with a non-empty dictionary, from `user_words` (same piece-length,
    `freq3000` and cost rules; a `SplitCandidate` whose pieces include a user key reports origin
    `u`). `S` is generated even when `want_autocorrect = 0`
    and never sets `auto`. Examples: `holamundo` -> `hola mundo`, `vamosalacasa` -> `vamos a la
    casa`, `porejemplo` -> `por ejemplo`; `CamelCase`, digits and symbols are rejected.
    - **One-edit split fallback**: runs only when the exact pass above returns no split. Folded
      key length is 5..16 scalars (`SPLIT_EDIT_MAX_LEN = 16`); for each boundary `1..n-1` both
      pieces must have 2..16 scalars and exactly one must be an exact lexicon key (both exact would
      have produced an exact split; neither exact is skipped). Exact and neighbor keys include the
      active user dictionary when non-empty. The approximate piece must have at
      least `SPLIT_EDIT_MIN_PIECE = 3` scalars and is searched among folded lexicon keys exactly
      one edit away (insertion, deletion, substitution or adjacent transposition using
      `alphabet_letters`, deduplicated, original substring excluded); per neighbor key the surface
      criterion is frequency descending then lexical word ascending. The same `freq > 0`, no
      1-letter piece, 2-letter piece (`freq >= freq3000` or bigram support), unigram/bigram cost,
      `45.0` cost cap, `2.0` alternative margin, case pattern and dedupe rules apply, plus a fixed
      `SPLIT_EDIT_PENALTY = 8.0` added to the cost; up to 3 splits are returned by cost then text.
      Surfaces come from the lexicon (never the typed token as chip text) and `S` stays
      `auto = false`. Examples: `holanque` -> `hola que` (`hola` exact plus `nque` one deletion
      from `que`), `Holanque` -> `Hola que`, `HOLANQUE` -> `HOLA QUE`, `holque` -> `hola que`
      (`hol` one insertion from `hola` plus `que`), `holsque`/`holaquw` (substitution) and
      `holaqeu` (adjacent transposition) -> `hola que`. Known words, `Mixed`, digits/symbols,
      short pieces (`holaqu`, `holaq`) and words with an exact split never reach the fallback.
  - **P (prefixes)**: for `suggest_ex`, and for `suggest_ex_ctx` when the folded `prev1` is empty,
    the same ranked list as `predict`, truncated to 10, with the folded max frequency as score.
    User-dictionary words matching a non-empty prefix lead the list while pack words keep their
    relative order (see "Personal dictionary and local learning").
- `Engine.suggest_ex_ctx(engine, word, prev1, prev2, max_edits, want_autocorrect) -> Vec<SuggestExItem>`:
  contextual variant of `suggest_ex`. `S` (splits) and `auto` keep the exact `suggest_ex` rules using
  `prev1` as the previous word; `prev2` never affects them. With an empty folded `prev1` (including
  both empty) the result is identical to `suggest_ex` for every kind, text, score and flag. With
  non-empty `prev1`, `C` keeps the legacy `suggest_ex` corrections (which need 4+ scalars) and adds
  the short contextual corrections below, and `P` fuses frequency prefixes with n-gram continuations:
  - **Short contextual corrections (`C`, K22a)**: only for `suggest_ex_ctx` with non-empty folded
    `prev1`. Applies to valid non-`Mixed` tokens of exactly 2..3 scalars (`word_scalars >= 2` and
    `word_scalars < 4`; 4+ scalars keep the legacy `collect_corrections`) with `max_edits` capped by
    the pack's `max_edits_cap` and non-zero (`max_edits = 0` returns no `C`). Protected (no `C`):
    user-dictionary keys while personalization is enabled, lexicon keys whose max frequency is
    `>= freq3000`, and known folded words; rare lexicon keys below `freq3000` (e.g. `mu`, frequency
    10) stay eligible so context can rescue them. Candidates are the continuations of the bigram
    `("", fold(prev1))` plus, when folded `prev2` is non-empty, the trigram `(fold(prev2),
    fold(prev1))`, folded and merged by candidate key with saturating weight addition. A folded
    candidate key is eligible only when it is exactly one scalar edit from the folded token (scalar
    distance 1: insertion, deletion, substitution or adjacent transposition), has a lexicon surface
    with frequency > 0 and an input case pattern (`apply_input_case`: `Tsl` -> `Tal`, `TSL` -> `TAL`);
    results are deduplicated by text. Order is real context weight desc, lexicon frequency desc,
    `rank_cost` asc, text asc, truncated to at most 3 `C`. When at least two candidates exist, a
    clear context margin is required: `ctx[0] * 2 < ctx[1] * 3` (top less than 1.5x the runner-up)
    discards all short `C` (no guessing). These chips are always `auto = false`, even with
    `want_autocorrect = 1`; their score is `(100 - rc) * 1e12 + min(ctx, 999999) * 1000 +
    min(freq, 999)` with `rc = min(rank_cost, 99)` (here `rc = 1`). Legacy `suggest_ex` is unchanged:
    it never emits these `C` and still requires 4+ scalars. With `packs/es` 0.2.4:
    `suggest_ex_ctx("tsl", "que", "hola", 1, false)` -> `C tal` (single chip, `auto = 0`);
    `Tsl` -> `Tal`; `qe` after `por` -> `que`; `mu` after `es` -> `muy`; `boy` after `me` -> `voy`;
    real exception `boy` after `yo` -> `C = [soy, voy]` (`yo soy` 414 > `yo voy` 62 in the corpus);
    known words (`que`, `por`, `con`, `el`, `de`, `es`, ...) yield no `C`; tokens with digits
    (`tsl1`), `Mixed` (`TsL`), 4+ scalars, `max_edits = 0` or `prev1` without n-gram rows (`tsl` with
    empty `prev1` or `prev1 = zzz`) yield no short `C`. The eval `phrases` block (16 cases: 14
    positive phrases with a typo, 2 negatives) simulates word-by-word typing through
    `suggest_ex_ctx` using the corrected history: e.g. `Hola que tsl` -> `Hola que tal`,
    `no entiendo por qe` -> `no entiendo por que`, `eso es mu raro` -> `eso es muy raro`,
    `me boy a casa` -> `me voy a casa`, `el perrro es mu grande` -> `el perro es muy grande`,
    `hola qeu tal` -> `hola que tal`; negatives `hola si que tal` and `tsl que tal`.
  - Candidate sources: `predict_folded(word, fold(word))` (bounded by `max_suggestions`) plus the raw
    `next` surfaces from the bigram context `fold(prev1)` (stored with empty previous key) and, when
    folded `prev2` is non-empty, the trigram context `(fold(prev2), fold(prev1))`. Duplicate raw
    surfaces in one context keep the maximum weight. Each continuation surface keeps its raw spelling
    (`qué` vs `que`) and the input case pattern is applied with `apply_input_case` (`q` after `por` ->
    `qué`; `Q` -> `QUÉ`; `Qu` -> `Qué`). Context candidates are filtered by `fold(prefix)` (vowel
    accents fold, `ñ` stays distinct from `n`) and exact-text duplicates are removed. While
    personalized with a non-empty folded prefix and a non-empty user dictionary,
    `predict_folded_ctx` also scans the user-dictionary ranges directly (`key` starts with the folded
    prefix plus `prefix_key` starts with it without repeating the `key` hits, mirroring
    `predict_folded`) instead of relying on the capped `predict_folded` list; matching surfaces get the
    input case pattern and are added with trigram/bigram weights `0` only when absent (existing
    surfaces keep their context weights).
  - Score (deterministic interpolation, constants `PREFIX_LAMBDA_*` and `CTX_SCORE_SCALE`):
    `p = (λ3·I3·p3 + λ2·I2·p2 + λ1·p1) / (λ3·I3 + λ2·I2 + λ1)` with `λ3 = 0.75`, `λ2 = 0.20`,
    `λ1 = 0.05`; `p3 = w3 / T3` when the trigram context total `T3 > 0` (`I3 = 1`, else 0),
    `p2 = w2 / T2` when the bigram total `T2 > 0` (`I2 = 1`, else 0), and
    `p1 = lex_max_freq(fold(text)) / total_freq` (`total_freq` is the sum of lexicon frequencies,
    plus `user_total_freq` while personalized; user words are included in `lex_max_freq` while
    personalized).
    Context totals are the sum of deduplicated raw-surface weights for that context. Missing orders
    drop their weight and the remaining weights renormalize, so a missing trigram falls back to
    bigram+unigram, unknown context falls back to unigram (without emptying the prefix list), and a
    missing `P` frequency surface contributes 0. `score = round(1e9 * p)` (non-negative `i64`).
  - Rank order is score desc, frequency desc, text ascending, truncated to 10 `P`, except that,
    for a non-empty folded prefix, user-dictionary words matching it are emitted before pack
    candidates when they pass `ctx_user_prefix_match` (prefix of at least `USER_PREFIX_MIN_PLEN = 2`
    scalars and user word of at least `USER_PREFIX_MIN_WLEN = 10` scalars; stable partition of that
    order, same 10 cap; see "Personal dictionary and local learning"). Shorter or one-key matches
    were hiding the expected pack completion on new text, so they keep their score rank.
    Contextual
    candidates outside the frequency top-10 can enter the list. A `prev1` with no n-gram rows
    renormalizes to the unigram term (frequency ranking); because that path skips the exact-word/
    short-extension ordering applied by `predict`, an unknown `prev1` can reorder short prefixes
    compared with `predict` without emptying the list. With `packs/es` 0.2.4:
    `suggest_ex_ctx("t", "que", "", ...)` ranks `te`, `tú`, ... and includes `tal` (old top was
    `también`); `q` after `por` ranks `qué` first; `q` after `hola` ranks `qué`, `que` (curated
    `hola` rows); `Q` after `hola` ranks `QUÉ`, `QUE`; `t` after `("hola", "que")` ranks `tal`;
    `l` after `(son, recomendaciones)` ranks `los`, `las`; `t` after `("a", "casa")` ranks
    `temprano` versus `también` with only `casa`; `next_words("", "hola")` returns `qué`, `cómo`,
    `soy`, `mi`, `a` and `next_words("hola", "que")` returns `tal`.
- `Engine.segment(engine, text)`: DP over UTF-8 scalar boundaries that partitions `text` into known
  words (including plural rules), minimizing `1000 + 1_000_000 / (frequency + 1)` per segment; returns
  an empty vector when no partition exists. Available to Blood callers/tests; not exported in C ABI.

### Personal dictionary and local learning

Each engine keeps two opt-in personal layers in memory: a user dictionary (`user_words`, sorted by
`(key, word)`, with a parallel index `user_prefix_order` sorted by `(prefix_key, key)`) and local
n-grams (`learned`, sorted by `(prev, cur, next_key)`). Both start empty and are independent; nothing is
persisted or shared between engines. `Engine.set_personalization(enabled)` toggles both layers at once:
while disabled, reading entry points ignore both layers (`is_known`, `predict`, `next_words`,
`suggest_ex`/`suggest_ex_ctx` ranking and scores use only the pack), `user_add`/`learn` return `-1`,
the clear calls still work, and the stored data is restored when re-enabled.

Limits and constants (`src/pack.blood`):

| Constant | Value | Meaning |
| --- | --- | --- |
| `USER_WORD_FREQ` | `500` | Base frequency of the first user-dictionary word. |
| `USER_WORD_FREQ_STEP` | `1` | Frequency increment per previously accepted user word. |
| `USER_WORD_FREQ_MAX_RANK` | `2000` (`MAX_USER_WORDS`) | Rank cap for the insertion-order frequency; the weight saturates at `USER_WORD_FREQ + MAX_USER_WORDS * USER_WORD_FREQ_STEP`. |
| `MAX_USER_WORDS` | `2000` | Maximum user-dictionary entries; adding a new key beyond this returns `-1`. |
| `MAX_USER_WORD_SCALARS` | `32` | Maximum Unicode scalars in a user-dictionary word. |
| `MAX_USER_WORD_BYTES` | `128` | Maximum UTF-8 bytes in a user-dictionary word. |
| `LEARN_WEIGHT_UNIT` | `100` | Weight added per `delta` unit (`increment = delta * 100`). |
| `MAX_LEARNED_ROWS` | `10000` | Maximum learned rows; a new row prunes one existing row first. |
| `MAX_LEARNED_WEIGHT` | `1_000_000_000_000` | Saturation ceiling for a learned row weight. |
| `MAX_LEARN_DELTA` | `1_000_000` | Maximum accepted `delta` (valid range `1..=1_000_000`). |
| `LEARNED_NEXT_SHARE_PCT` | `100` | `next_words` learned budget per pack context (`pack_total * pct / 100`); `MAX_LEARNED_WEIGHT` when the pack has no rows for the context. |
| `LEARNED_P_SHARE_PCT` | `4` | `collect_next` learned budget per pack context (`pack_total * pct / 100`) for the contextual `P`/`C` path; `MAX_LEARNED_WEIGHT` when the pack has no rows for the context. |
| `USER_PREFIX_MIN_PLEN` | `2` | Minimum typed scalars of the folded prefix for user-word promotion in contextual `P` (`ctx_user_prefix_match`). |
| `USER_PREFIX_MIN_WLEN` | `10` | Minimum scalars of a user word for promotion in contextual `P` (`ctx_user_prefix_match`). |

- `Engine.user_add(mut engine, word) -> i64`: returns `1` on insertion, `0` on a no-op and `-1` on
  rejection. The word must pass `rules.is_valid_token`, be non-empty, at most 32 scalars and 128
  bytes, and personalization must be enabled; otherwise `-1` with no mutation. A word already known
  by the pack (including accepted case/plural forms) or whose folded key already exists in
  `user_words` is a no-op returning `0` (the first stored surface is kept). A new key beyond
  `MAX_USER_WORDS` returns `-1`.
  Accepted words store the surface verbatim, `key = fold(word)`, `prefix_key = prefix_fold(key)` and
  `freq = user_word_weight(n)` where `n = user_words.len()` before insertion:
  `USER_WORD_FREQ + min(n, USER_WORD_FREQ_MAX_RANK) * USER_WORD_FREQ_STEP` with overflow-safe
  saturation. Every accepted dictionary entry therefore has a distinct, strictly increasing frequency
  (later additions win among siblings, including across a clear/replay of `lexicon.txt`), and the
  weight stays bounded by `USER_WORD_FREQ + MAX_USER_WORDS * USER_WORD_FREQ_STEP`; `user_total_freq`
  grows by that `freq` with saturation. Duplicates and pack-known words remain no-ops and do not
  consume a weight. User words participate in
  `is_known` by folded key (case/accent-folded equality, any accepted surface), in `predict`/`suggest_ex`
  prefix completion, in `lex_max_freq` (including the `exact_priority` calculation), in
  `next_words` (user-first unigram fallback and zero-n-gram-weight candidates in context pools), and
  as `C`/`S` candidates of `suggest_ex`/`suggest_ex_ctx` (sorted binary search or scalar-count-pruned
  scan of `user_words`; user surfaces get the input case pattern; `origin = u`).
  User words are exempt from the pack `exact_priority` relative-frequency floor: a matching user word
  is emitted even when the pack has a more frequent exact key (`freq * 20 < exact_freq` only filters
  pack candidates in `push_pred_at`). For a non-empty folded prefix, `predict_folded` emits the
  matching user words before pack words within the same caps (`max_suggestions` / 10 `P`) and with
  the pack case pattern applied; `predict_folded_ctx` promotes only the matching user words that pass
  `ctx_user_prefix_match` (`plen >= USER_PREFIX_MIN_PLEN` and `wlen >= USER_PREFIX_MIN_WLEN`); among
  user words an exact key
  match ranks first, then `freq` descending, then shorter UTF-8 byte
  length, then lexicographic text, without the pack short-prefix `extra <= 2` heuristic. Pack-only
  ranking is unchanged. `predict_folded_ctx` finds the matching user words with a direct scan of the
  user-dictionary ranges, so all of them enter the `P` pool even when `predict_folded`'s
  `max_suggestions` cap leaves them out. With an empty
  prefix, matching user words compete in the same ranking as pack words with their insertion weight
  and no user priority (the sorting `user` flag is only set for a non-empty prefix), subject to the
  same caps; surviving pack candidates are still filtered by `exact_priority`, while user candidates
  are not. An empty user dictionary (or personalization disabled) leaves the pack output and order
  unchanged.
- `Engine.user_clear(mut engine)`: empties `user_words`, `user_prefix_order` and `user_total_freq`;
  learned rows are untouched and a replay starts again from `USER_WORD_FREQ`.
- `Engine.learn(mut engine, prev2, prev1, next, delta) -> i64`: records a local n-gram increment and
  returns `0` on success or `-1` without mutating when personalization is disabled, `delta` is outside
  `1..=1_000_000`, or a token fails validation (non-empty, at most 32 scalars / 128 bytes and
  `rules.is_valid_token`). `prev1` and `next` are always required; `prev2` is validated only when
  non-empty. An empty `prev2` stores a bigram row with empty `prev` (`prev = ""`, `cur = fold(prev1)`);
  a non-empty `prev2` stores a trigram row (`prev = fold(prev2)`, `cur = fold(prev1)`). `next` is kept
  verbatim and `next_key = fold(next)`. `increment = delta * LEARN_WEIGHT_UNIT`; an existing row with
  the same `(prev, cur, next_key)` adds with saturation at `MAX_LEARNED_WEIGHT`, otherwise the new row
  is inserted (saturated too) after pruning if `learned.len() >= MAX_LEARNED_ROWS`. Pruning drops one
  row with the lowest weight; ties drop the greatest `(prev, cur, next_key)` tuple, making eviction
  deterministic.
- `Engine.learn_clear(mut engine)`: empties `learned`; the user dictionary is untouched.
- Learned rows integrate with the pack as follows when personalization is enabled:
  - `next_words` fuses each queried context through `merge_learned_next` with a bounded budget: the
    learned rows of `(prev, cur)` are taken by weight descending then `next_key` ascending, each adds
    `min(weight, remaining)` with the budget starting at `pack_total * LEARNED_NEXT_SHARE_PCT / 100`
    (`100%`, so learned mass can at most match the pack context total; `MAX_LEARNED_WEIGHT` when the
    pack has no rows for the context), at most `NEXT_MAX_ROWS` rows, saturated with `sat_add_u64`.
    A learned row whose folded `next_key` matches a pack candidate adds its effective weight to that
    candidate and otherwise appends a new one; the effective learned mass is also added to the context
    total `T`, so a learned row can promote a continuation but never hide the pack bigram or trigram
    distribution. Learned bigram rows (`prev = ""`, queried from `cur`) are merged only for bare
    one-word contexts (`prev` empty): in a two-word context they were learned from other text and
    compete with the pair's own trigram evidence (pack rows or the learned rows merged above),
    displacing candidates on new text. Learned trigram rows still merge for every two-word context
    under the same budget.
  - `collect_next` (the `P` candidates of `suggest_ex_ctx` and the short contextual `C` chips) merges
    learned rows for the queried `(prev, cur)` context into the pack candidates with a tighter budget:
    rows are taken by weight descending then `next_key` ascending, at most `NEXT_MAX_ROWS`, each
    adding `min(weight, remaining)` with the budget starting at `pack_total * LEARNED_P_SHARE_PCT / 100`
    (`4%` of the sum of the pack candidates' weights; `MAX_LEARNED_WEIGHT` when the context has no
    pack rows), adding weight when the folded `next_key` matches an existing surface and appending
    otherwise; missing
    orders still back off as documented above, and a triple context with no rows falls back to the
    bigram/one-word context. `bigram_weight` adds the learned bigram row `("", cur, next_key)` to the
    pack bigram only when that pack pair exists, capped by the pack weight (`min(learned, pack)`), so
    a learned row amplifies an existing pack context but cannot invent context support; it feeds `C`
    ranking, the autocorrect margin and `S` split costs.
  - `predict_folded_ctx` scans the matching user-dictionary ranges directly (not only the
    `predict_folded` top-`max_suggestions` prefixes) and adds `user_total_freq` to the unigram
    denominator only while personalized; `next_words` adds active user words to its candidate pool
    with zero n-gram weight, emits them first in its unigram fallback, and promotes them ahead of
    learned-only rows behind a user context word without pack rows, as documented under
    "Lookup in `next_words`".

## C API (`build/teclado_blood.h`)

The header is generated by `blood build ... --emit cdylib --emit-header`; the exact declarations are:

```c
extern int64_t teclado_blood_init(const uint8_t *dir_ptr, size_t dir_len, uint64_t *out_handle);
extern int64_t teclado_blood_predict(uint64_t handle, const uint8_t *prefix_ptr, size_t prefix_len,
                                     uint8_t *out_ptr, size_t out_len);
extern int64_t teclado_blood_next_words(uint64_t handle, const uint8_t *prev_ptr, size_t prev_len,
                                        const uint8_t *current_ptr, size_t current_len,
                                        uint8_t *out_ptr, size_t out_len);
extern int64_t teclado_blood_autocorrect(uint64_t handle, const uint8_t *word_ptr, size_t word_len,
                                         uint32_t max_edits, uint8_t *out_ptr, size_t out_len);
extern int64_t teclado_blood_suggest(uint64_t handle, const uint8_t *text_ptr, size_t text_len,
                                     uint32_t max_edits, int32_t want_autocorrect,
                                     uint8_t *out_ptr, size_t out_len);
extern int64_t teclado_blood_suggest_ex(uint64_t handle, const uint8_t *word_ptr, size_t word_len,
                                        const uint8_t *prev_ptr, size_t prev_len,
                                        uint32_t max_edits, int32_t want_autocorrect,
                                        uint8_t *out_ptr, size_t out_len);
extern int64_t teclado_blood_suggest_ex_ctx(uint64_t handle, const uint8_t *word_ptr, size_t word_len,
                                            const uint8_t *prev1_ptr, size_t prev1_len,
                                            const uint8_t *prev2_ptr, size_t prev2_len,
                                            uint32_t max_edits, int32_t want_autocorrect,
                                            uint8_t *out_ptr, size_t out_len);
extern int64_t teclado_blood_is_known(uint64_t handle, const uint8_t *word_ptr, size_t word_len);
extern int64_t teclado_blood_user_add(uint64_t handle, const uint8_t *word_ptr, size_t word_len);
extern int64_t teclado_blood_user_clear(uint64_t handle);
extern int64_t teclado_blood_learn(uint64_t handle, const uint8_t *prev2_ptr, size_t prev2_len,
                                   const uint8_t *prev1_ptr, size_t prev1_len,
                                   const uint8_t *next_ptr, size_t next_len, uint32_t delta);
extern int64_t teclado_blood_learn_clear(uint64_t handle);
extern int64_t teclado_blood_set_personalization(uint64_t handle, uint32_t enabled);
extern void teclado_blood_close(uint64_t handle);
```

Runtime helpers generated in the same header: `blood_thread_enter`, `blood_thread_leave`,
`blood_last_trap_code`, `blood_last_trap_msg`, `blood_cdylib_last_trap`.

### Conventions and return codes

- All text inputs (`dir`, `prefix`, `prev`, `prev1`, `prev2`, `current`, `word`, `text`) are validated as **strict UTF-8**
  (overlongs, surrogates, truncated sequences, lone continuations and invalid bytes are rejected).
  Invalid UTF-8 or a NUL/relative/empty pack directory returns `-1` without trapping.
- `teclado_blood_init(pack_dir, len, out_handle)`: loads a pack directory (absolute path), writes the
  opaque `uint64_t` `std.hot` handle to `*out_handle` and returns `0`, or returns `-1` on a `NULL`
  `out_handle`, invalid arguments, missing/corrupt/incompatible pack (manifest, rules, lexicon, n-gram
  hashes/sizes/shape) or box allocation failure. On any `-1` path `*out_handle` is not written. The
  handle is an opaque raw token (its bits are not a pointer or a public id) and must be passed unchanged
  to `predict`, `next_words`, `autocorrect`, `suggest`, `suggest_ex`, `suggest_ex_ctx`, `is_known`,
  `user_add`, `user_clear`, `learn`, `learn_clear`, `set_personalization` and `close`; there is no
  masking or reconstruction in the ABI.
  A `NULL` `out_handle` returns `-1` without trapping.
- `teclado_blood_predict(handle, prefix, out, out_len)`: writes candidate words as UTF-8 lines separated
  by `\n` (no trailing newline). Returns the number of bytes written (`> 0`), `0` when no candidate fits
  the prefix, `-1` for invalid handle/arguments (including invalid UTF-8), or `-2` when the encoded
  result does not fit in `out_len` bytes (nothing is written in that case).
- `teclado_blood_next_words(handle, prev, current, out, out_len)`: writes candidates as
  `text\torigin` lines separated by `\n` (no trailing newline), where `origin` is `p` (pack), `u`
  (user dictionary) or `l` (local learning), with the same return rules as `predict` (`> 0` bytes
  written, `0` when no candidate fits, `-1` invalid handle/arguments/UTF-8, `-2` when the complete
  wire does not fit `out_len`, buffer untouched); ranks the interpolated trigram `(prev, current)`,
  bigram `(prev)`/`(current)` and unigram candidates described in "Lookup in `next_words(prev,
  current)`", with the deterministic unigram fallback when no context rows exist and the same
  `max_suggestions` cap. Origin rules are documented in "Lookup in `next_words(prev, current)`"
  step 6.
- `teclado_blood_autocorrect(handle, word, max_edits, out, out_len)`: writes the corrected word bytes
  (not NUL-terminated) and returns the byte count (`> 0`); returns `0` when the word is valid or no
  correction fits `max_edits` (including `max_edits = 0`); `-1` invalid handle/arguments or invalid
  UTF-8; `-2` when the corrected word does not fit `out_len`.
- `teclado_blood_suggest(handle, text, max_edits, want_autocorrect, out, out_len)`: fused prefix
  suggestions and optional autocorrection for `text`. Wire: a header line starting with the reserved
  marker `=` terminated by `\n`—`=\n` when `want_autocorrect == 0` or there is no correction, or
  `=<correction>\n` when `want_autocorrect != 0` and a correction exists—followed by the
  `teclado_blood_predict` bytes for `text` (candidate words separated by `\n`, no trailing newline).
  Examples: `=\nhola` for `"hol"` with `want_autocorrect = 0`, `=hoy\nhola` for `"hol"` with
  `want_autocorrect = 1`, `=perro\n` for `"perrro"` with `want_autocorrect = 1`, and `=\n` when
  there is neither correction nor candidate. Returns the byte count (`>= 2`) on success, `-1` for
  invalid handle/arguments (including invalid UTF-8) or after `close`, and
  `-2` when the complete wire does not fit `out_len` (buffer untouched). `RuleSet.from_json` rejects
  `=` in `word_chars` and as `upper` `to`, so `=` never occurs inside a candidate or correction word.
- `teclado_blood_suggest_ex(handle, word, word_len, prev, prev_len, max_edits, want_autocorrect, out,
  out_len)`: extended deterministic suggestions. `prev` may be `(NULL, 0)` or an empty slice for no
  context. Wire lines are `kind\ttext\tscore\tauto\torigin\n` (`C` correction, `S` split with spaces,
  `P` prefix; `auto` is `0`/`1`; `origin` is `p` pack, `u` user dictionary or `l` local learning),
  ordered all `C` then all `S` then all `P`, at most 3 `C`, 3 `S` and 10 `P`; scores are non-negative
  integers where larger is better. The `origin` byte counts toward the 8,192-byte internal cap.
  Returns the number of bytes written (`0` when there are no items), `-1` for invalid
  handle/arguments or invalid UTF-8 (word or prev), and `-2` when the complete wire does not fit
  `out_len` (buffer untouched). Internal encoding is capped at 8,192 bytes at a complete-line
  boundary; packing truncates only whole lines. `origin` semantics are documented under
  `Engine.suggest_ex` (`l` never appears in this wire). `predict` and `suggest` keep their exact
  wire; `next_words` gained the `origin` column as documented above. This `suggest_ex`/
  `suggest_ex_ctx`/`next_words` wire is a breaking change for existing consumers: the app's
  `WireDecoder` and `next_words` parser must be updated to read the new `origin` field and to split
  `next_words` on `\t` before these libraries are shipped.
- `teclado_blood_suggest_ex_ctx(handle, word, word_len, prev1, prev1_len, prev2, prev2_len,
  max_edits, want_autocorrect, out, out_len)`: contextual extended suggestions with the same wire
  (`kind\ttext\tscore\tauto\torigin\n`, `C`/`S`/`P`, max 3/3/10), ordering, 8,192-byte cap, return
  codes and buffer rules as `suggest_ex`. `prev1` is the nearest previous word and `prev2` the older
  one; each may be `(NULL, 0)` or an empty slice for no context, and `prev2` is ignored when `prev1`
  is empty. Invalid UTF-8 in `word`, `prev1` or `prev2` returns `-1`; `-2` leaves `out` untouched.
  `S` and `auto` keep the `prev1` semantics; `C` keeps the legacy `suggest_ex` corrections for 4+
  scalars and, when `prev1` is non-empty, adds the contextual `C` chips for unknown 2-3 scalar tokens
  (margin 1.5, always `auto = 0`, at most 3 `C`); `P` uses the bigram/trigram fusion above. The
  ranking, scores and texts of `teclado_blood_suggest_ex` and `teclado_blood_suggest_ex_ctx` are
  otherwise unchanged (compared with the pre-origin wire, only the trailing `\torigin` column was
  added); legacy `suggest_ex` still emits no short contextual `C`.
- `teclado_blood_is_known(handle, word, word_len)`: returns `1` when `word` is known by the pack or,
  while personalization is enabled, by the user dictionary; `0` for an empty or invalid token, a valid
  token not in the lexicon, or a user word while personalization is disabled; `-1` for an
  invalid/closed handle or invalid UTF-8. It never writes output and never traps.
- `teclado_blood_user_add(handle, word, word_len)`: returns `1` after adding, `0` on a no-op
  (already known by the pack or already present by folded key); `-1` on invalid token/lengths over 32
  scalars or 128 bytes, reaching the 2000-word cap for a new key, disabled personalization, invalid or
  closed handle, or invalid UTF-8. Rejected calls leave the dictionary unchanged.
- `teclado_blood_user_clear(handle)`: returns `0` after emptying the user dictionary (learned rows
  stay), `-1` for an invalid/closed handle. It also works while personalization is disabled.
- `teclado_blood_learn(handle, prev2, prev2_len, prev1, prev1_len, next, next_len, delta)`: returns `0`
  on success; `-1` on invalid tokens/lengths, `delta` outside `1..=1_000_000`, disabled
  personalization, invalid/closed handle, or invalid UTF-8 in any token. `prev2` may be an empty slice
  `(NULL, 0)` or zero-length buffer for a bigram; `prev1` and `next` must be non-empty. Rejected calls
  do not mutate learned rows.
- `teclado_blood_learn_clear(handle)`: returns `0` after emptying learned rows (user words stay), `-1`
  for an invalid/closed handle. It also works while personalization is disabled.
- `teclado_blood_set_personalization(handle, enabled)`: `enabled != 0` enables both personal layers,
  `0` disables them (reads ignore both layers and `user_add`/`learn` return `-1`; stored data is
  retained for re-enabling). Returns `0` on success, `-1` for an invalid/closed handle.
- Output buffers are caller-provided and are never written past `out_len`; there is no NUL terminator
  and no implicit size prefix. On `-2` the output buffer is untouched.
- `teclado_blood_close(handle)`: releases the engine box using the raw handle. It is idempotent and
  non-trapping for `0`, invalid, already-closed and double-closed handles. Calling any other exported
  function (`predict`, `next_words`, `autocorrect`, `suggest`, `suggest_ex`, `suggest_ex_ctx`,
  `is_known`, `user_add`, `user_clear`, `learn`, `learn_clear`, `set_personalization`) after `close`
  returns `-1` (except `close` itself, which stays a no-op).

### Threading and safety

- Handles are raw `std.hot` thread-pinned opaque tokens passed unchanged across the C ABI. Use
  `teclado_blood_init` and every handle call on the **same OS thread**; foreign threads must call
  `blood_thread_enter()` before calling the ABI and `blood_thread_leave()` before exiting. The pack
  data is immutable after load, but the engine is no longer immutable after load: `user_add`,
  `user_clear`, `learn`, `learn_clear` and `set_personalization` mutate the engine box. The C ABI is
  specified for serialized single-thread use (no concurrent calls on the same handle, including a
  reader racing a mutator); callers must synchronize externally if they touch one handle from several
  threads.
- Invalid handles, zero handles, stale/double-closed handles, a `NULL` `out_handle`, invalid UTF-8,
  small buffers, invalid tokens/deltas, full user/learned caps, disabled personalization and bad pack
  directories are handled without traps; the trap helpers in the header stay at `0` after these paths.

### Build commands

Host x86_64 (used by the C driver test):

```sh
blood --db <tmp-db> build teclado_blood_core --emit cdylib \
  --emit-header <tmp>/teclado_blood.h -o <tmp>/libteclado_blood_host.so
clang -std=c11 -Wall -Wextra -Werror driver.c libteclado_blood_host.so -o driver
```

Android arm64 (from `teclado_blood_core/`):

```sh
ANDROID_NDK_HOME=<ndk-r28c-install> \
  blood --db <tmp-db> build teclado_blood_core --emit cdylib \
  --emit-header build/teclado_blood.h --target android-arm64 \
  -o build/libteclado_blood.so
```

Resulting artifact properties. Current prebuilts (2027-01-01, Blood 0.0.29 + NDK r28c;
gates: `load`/`check` ok, tests 96/96, `lint` 0 findings, eval 285/285,
`bun test scripts/analyze_traces.test.ts` 37 pass, `validate_packs.ts` 3 packs ok,
`sim_typing_goal.ts --self-test` PASS; host and arm64 rebuilt twice with the same
basenames, `cmp` exit 0):

- Android arm64 `libteclado_blood.so`: 472,440 bytes, SHA-256
  `a73e91ddd26da4bd64abbeeee3a995dfcd787947b042970e56980aa576e78c15`.
- Host x86_64 `libteclado_blood_host.so`: 572,448 bytes, SHA-256
  `1f509ccf141b2921c4d3001203a340cb134b8aca0949dc6acc9464200c18eafb`.
- `teclado_blood.h`: 3,444 bytes, SHA-256
  `6ac566d188f429ba3bff63554c799ecd75736e270145e9b14ddf81b040c2505f`; generated
  header, byte-identical between host and arm64 builds, 19 exported symbols
  (unchanged).

These builds use the in-memory deletion-variant index for edit probes
(outside the pack format; corrections `(c)`); the 2027-01-01 morning prebuilts
of the linear-scan engine (arm64 `219ea74ec0789d7a568f031d4f8caef70a6564de45197130aface4e847ac8219`
453,688 bytes, host `fc9a3fd8c7bb26802f9330646a4331f0d53b805930cd2528653009f0a5c4d644`
545,632 bytes) are superseded by the artifacts above.

Historical prebuilts (2026-12-31, Blood 0.0.27 + NDK r28c; superseded by the
2027-01-01 prebuilts above; gates: `load`/`check` ok, tests 96/96, `lint` 0
findings, eval 285/285, `bun test scripts/analyze_traces.test.ts` 37 pass,
`validate_packs.ts` 3 packs ok, byte-identical rebuilds):

- Android arm64 `libteclado_blood.so`: 470,640 bytes, SHA-256
  `e27a6e3b343f25e007180b1a390eac2797f7b9550bb951920ccb92855b872bd5`.
- Host x86_64 `libteclado_blood_host.so`: 556,664 bytes, SHA-256
  `d15971c7f72ec27c1c09b4e0669e5122275086bac2d07376781562ac5db33b55`.
- `teclado_blood.h`: 3,444 bytes, SHA-256
  `6ac566d188f429ba3bff63554c799ecd75736e270145e9b14ddf81b040c2505f`; generated
  header, byte-identical between host and arm64 builds, 19 exported symbols.

Historical prebuilts (2026-12-30, Blood 0.0.27 + NDK r28c; superseded by the
2027-01-01 prebuilts above; gates: `load`/`check` ok, tests 87/87 at that build,
`lint` 0 findings, eval 285/285, `bun test scripts/analyze_traces.test.ts` 35
pass, `validate_packs.ts` 3 packs ok; independent tester rebuilds byte-identical):

- Android arm64 `libteclado_blood.so`: 465,264 bytes, SHA-256
  `5de21481c0275481c8a7280671eefe7790bb48c18c468c542115f0bce953a096`.
- Host x86_64 `libteclado_blood_host.so`: 547,640 bytes, SHA-256
  `0c24c0a0f0ee59b030dd860dddc47167b13ae7c85797307d82db2fa77d2cd53f`.
- `teclado_blood.h`: 3,444 bytes, SHA-256
  `6ac566d188f429ba3bff63554c799ecd75736e270145e9b14ddf81b040c2505f`; generated
  header, byte-identical between host and arm64 builds, 19 exported symbols.

Historical K25b measurements (2026-12-27/28 with Blood 0.0.21, `#ecd70744` + NDK r28c for
the arm64 build and default Blood 0.0.23 for the host build; gates with the 0.0.23
toolchain: `load`/`check` ok, tests 63/63 at K25b (45 base + 10 K14 + 3 K22a + 5 K25b;
current suite 82/82 including 2 K25d, 1 allocation budget, 8 properties, the 2
compound-hyphen tests, the 2 user-prefix tests and the 4 insertion-weight tests); `bun scripts/validate_packs.ts --zips
build/packs` 3 packs ok; independent tester rebuilds in `tb-k25/b-tester/` byte-identical;
superseded by the current 2027-01-01 (Blood 0.0.29) prebuilts above, see AGENTS.md):

- Android arm64 `libteclado_blood.so`: 526,240 bytes, SHA-256
  `a01efc97c8c51e08421675293db004dc505f9524b6b2a5160a33668e436650c5`; ELF 64-bit LSB shared
  object, ARM aarch64, dynamically linked, for Android 28, NDK r28c, stripped; SONAME
  `libteclado_blood.so`; 4 LOAD segments aligned `0x4000`; 19 dynamic defined symbols: the 14
  `teclado_blood_{init,predict,next_words,autocorrect,suggest,suggest_ex,suggest_ex_ctx,is_known,
  user_add,user_clear,learn,learn_clear,set_personalization,close}` plus the runtime helpers
  `blood_{thread_enter,thread_leave,last_trap_code,last_trap_msg,cdylib_last_trap}`.
- Host x86_64 `libteclado_blood_host.so`: 595,168 bytes, SHA-256
  `d0895e2a8c4dc902f17f9f371e8583bc3fb36a5d6413f4f9fc285ad5d33b97a2`; same exported symbols and
  header declarations.
- `teclado_blood.h`: 3,444 bytes, SHA-256
  `6ac566d188f429ba3bff63554c799ecd75736e270145e9b14ddf81b040c2505f`; generated header, byte-identical
  between the host and arm64 builds for the same source and unchanged since K22 (19 exported
  symbols and the ABI are unchanged).
- Reproducibility: measured for K14 (rebuilding twice with the same output basenames
  (`teclado_blood.h`, `libteclado_blood.so`, `libteclado_blood_host.so`) produced byte-identical
  files for host and arm64, same SHA-256, `cmp` exit 0); K25b kept the same basenames and both
  toolchains rebuilt the sources byte-identically (0.0.21 + NDK r28c arm64 and 0.0.23 host
  matched the SHA-256 above). The header include guard derives from the output file name, so a
  different basename changes only the guard lines.
- C driver check (K14, ABI unchanged in K22 and K25b): a temporary C11 driver (`clang -std=c11
  -Wall -Wextra -Werror`) linked against the host library exercises the six new ABI functions with
  positive, no-op, boundary, invalid UTF-8, invalid/zero/closed handle, clear-separation and
  disable/re-enable cases; it reports `driver: PASS (6 new ABI functions, trap code 0)` with
  `blood_last_trap_code()` and `blood_cdylib_last_trap()` both `0`.
- K22 artifacts are historical and superseded by the K25b list above and by the current
  2027-01-01 (Blood 0.0.29) prebuilts listed at the top of this section: arm64 `0bba37bb…`
  502,048 bytes and host `268628c1…` 568,160 bytes.

Blood 0.0.26 measurements (2026-12-29, C1-C3 sources; the build commands above are unchanged):
host `libteclado_blood_host.so` 575,928 bytes, SHA-256
`c9ed3d00240237acacbdc69f1e967d5f8be759ae2aa9352afe28d597e0d7e578`; Android arm64
`libteclado_blood.so` 478,608 bytes, SHA-256
`896ea9c30770f0f7a2d0e073447c1d08b6bf735e2bdfe24f0ca64c789f9bca2f` (Blood 0.0.26 + NDK
r28c); `teclado_blood.h` unchanged at 3,444 bytes, SHA-256
`6ac566d188f429ba3bff63554c799ecd75736e270145e9b14ddf81b040c2505f`, same 19 exported symbols.
Compilation flags measured in C4 on the host build (`--opt 3`, `--lto thin`, `BLOOD_CPU=generic`,
`--pgo generate`/`use`; `--pass` is not a build flag): `--opt 3` and `--lto thin` produced
byte-identical host libraries; `BLOOD_CPU=generic` and `--pgo use` were not adopted (regressions
and profile reproducibility caveats; see `eval/latency_report.md`). The default build flags remain
the reference.

### Latency harness

`eval/latency_bench.c` is a C11 harness measuring `clock_gettime(CLOCK_MONOTONIC)` per call over
`N = 20000` requests after `2000` warmups against a host shared library. It selects a case table from
the pack directory suffix (`/es`, `/en`, `/ru`): the ES table covers `predict` (`h`, `hol`, `xqz`),
`autocorrect` (`perrro`, `hola`), `next_words` (`son`, `recomendaciones`), `suggest` for
`hol`/`perrro` with `want_autocorrect` 0 and 1, `suggest_ex` for `vion`, `vion` with `prev = un`,
`holamundo` (want 1 and 0), `vamosalacasa`, `porejemplo`, the one-edit split fallback `holanque` and
the valid long word `recomendaciones`, `suggest_ex_ctx` for `q` with `prev1 = hola`, for `holanque`
with `prev1 = hola`, and for `t` with `prev1 = que`, `prev2 = hola`,
plus one-keystroke "pulse" comparisons between two-call `predict` + `autocorrect` and one-call
`suggest`; the EN table mirrors this with `hel`,
`hello`, `helllo`, `helllo m2` and `next_words(thank, you)`; the RU table mirrors it with Cyrillic
UTF-8 probes `п`, `прив`, `ъъъ`, `привет`, `приветт`, `приветт m2` and `next_words(как, дела)`. It
also checks invalid pack/handle/NULL/small-buffer/invalid-UTF-8 returns before timing (the
small-buffer probe uses the first timed case of the selected table). The measured host x86_64 tables
for ES, EN and RU, environment and build/run commands are in `eval/latency_report.md`; it is a host
measurement, not an Android device measurement.

## Pack artifact and catalog entry

`build/packs/es-0.2.4.zip` is built from the four pack files at archive root (no directory prefix,
entry order `manifest.json`, `rules.json`, `lexicon.txt`, `ngrams.txt`) with
`zip -X` (723,851 bytes, SHA-256
`b51ddfe6ca8cf14ff85dbbd8071a05cf11f23a21847a805d3ac2c955c01dcebe`).
`build/packs/en-0.2.0.zip` (778,814 bytes, SHA-256
`afe1bb9ebd3268a64506db7035bc20da7c2741c39dc197d16b1b159b8a7bfb39`) and
`build/packs/ru-0.2.0.zip` (716,451 bytes, SHA-256
`3e3a1c56bce5c6ee4f05a040a0530e2d142f1b3b6a4d357daa88eb2201e1cdb1`) use the same layout and
`zip -X` command. The historical `es-0.2.1.zip`/`es-0.2.2.zip` and their JSON remain for reference;
the catalog points at 0.2.4/0.2.0. Each `build/packs/<id>-<version>.json` is the catalog entry for
that version and carries the zip size and SHA-256 (`schema_version`, `id`, `version`, `layout`,
`file`, `size`, `sha256`, `license`, `source`, `attribution`). Rebuilding ES 0.2.4 from the same
Tatoeba snapshot with `bun scripts/build_pack_data.ts es <spa_sentences.tsv> packs/es` reproduces the
payload byte-for-byte (`lexicon.txt` 302,352 B, `ngrams.txt` 2,097,147 B, `manifest.json` 764 B);
rebuilding EN/RU 0.2.0 from `eng_sentences.tsv`/`rus_sentences.tsv` reproduces their payloads too
(EN `lexicon.txt` 363,870 B, `ngrams.txt` 2,097,129 B, `manifest.json` 764 B; RU `lexicon.txt`
1,104,616 B, `ngrams.txt` 2,097,148 B, `manifest.json` 763 B), and
re-running `zip -X` over the same files and pinned mtimes (`touch -d 2026-01-01T00:00:00Z` with
`TZ=UTC`) reproduces the archive SHA-256; because `zip -X` keeps source mtimes, any data edit still
requires recomputing `manifest.json` hashes and both artifact fields. The builder writes only
`lexicon.txt` and `ngrams.txt`; `manifest.json`, the zip and the `build/packs/*.json` artifact are
generated separately.

## Catalog and publication

`catalog.json` is the single catalog source (copied byte-for-byte to
`teclado_blood_app/app/src/main/assets/catalog.json`):

```json
{
  "schema_version": 1,
  "packs": [
    {
      "id": "es",
      "name": "Español",
      "version": "0.2.4",
      "layout": "qwerty_es",
      "url": "https://github.com/primigenum/bloodboard/releases/download/v0.2.4/es-0.2.4.zip",
      "page": "https://github.com/primigenum/bloodboard",
      "size": 723851,
      "sha256": "b51ddfe6ca8cf14ff85dbbd8071a05cf11f23a21847a805d3ac2c955c01dcebe",
      "license": "CC-BY-2.0-FR",
      "source": "Tatoeba spa_sentences.tsv (CC BY 2.0 FR) + BloodBoard curated lexicon and n-grams",
      "attribution": "Tatoeba contributors, CC BY 2.0 FR, https://tatoeba.org; BloodBoard project"
    },
    {
      "id": "en",
      "name": "Inglés",
      "version": "0.2.0",
      "layout": "qwerty_en",
      "url": "https://github.com/primigenum/bloodboard/releases/download/v0.2.0/en-0.2.0.zip",
      "page": "https://github.com/primigenum/bloodboard",
      "size": 778814,
      "sha256": "afe1bb9ebd3268a64506db7035bc20da7c2741c39dc197d16b1b159b8a7bfb39",
      "license": "CC-BY-2.0-FR",
      "source": "Tatoeba eng_sentences.tsv (CC BY 2.0 FR) + BloodBoard curated lexicon and n-grams",
      "attribution": "Tatoeba contributors, CC BY 2.0 FR, https://tatoeba.org; BloodBoard project"
    },
    {
      "id": "ru",
      "name": "Ruso",
      "version": "0.2.0",
      "layout": "jcyuken",
      "url": "https://github.com/primigenum/bloodboard/releases/download/v0.2.0/ru-0.2.0.zip",
      "page": "https://github.com/primigenum/bloodboard",
      "size": 716451,
      "sha256": "3e3a1c56bce5c6ee4f05a040a0530e2d142f1b3b6a4d357daa88eb2201e1cdb1",
      "license": "CC-BY-2.0-FR",
      "source": "Tatoeba rus_sentences.tsv (CC BY 2.0 FR) + BloodBoard curated lexicon and n-grams",
      "attribution": "Tatoeba contributors, CC BY 2.0 FR, https://tatoeba.org; BloodBoard project"
    }
  ]
}
```

- The catalog requires `schema_version == 1`, a non-empty `packs` list, non-empty strings for every
  field, `id` matching `[a-z]{2,8}`, `sha256` as 64 lowercase hex characters, `size > 0` and `https`
  URLs for `url` and `page`. Pack order in the catalog is the installed-pack cycle order used by the
  keyboard language switch key and the deterministic active-pack fallback.
- Release archives are named `<id>-<version>.zip` (`es-0.2.4.zip`, `en-0.2.0.zip`, `ru-0.2.0.zip`)
  and uploaded to GitHub Releases under the URL pattern
  `https://github.com/primigenum/bloodboard/releases/download/v<version>/<id>-<version>.zip`
  (ES uses `v0.2.4`; EN/RU use `v0.2.0`). The `page` points at the project repository.
- The import path accepts only archives whose byte size and SHA-256 match a catalog entry (unknown
  hashes are rejected). The zip must contain exactly the four root entries
  `manifest.json`, `rules.json`, `lexicon.txt` and `ngrams.txt` (no directories, duplicates, paths,
  extra entries or symlinks). The central directory is read directly: ZIP64, multi-disk archives,
  corrupt records and central entries that do not match the four required root names are rejected.
  Extra fields in local and central headers are walked as `(id, size, data)` blocks; truncated
  blocks and any ZIP64 block (header id `0x0001`) are rejected. External attributes are checked
  independently of `version made by`: the Unix type bits
  (`externalAttrs >> 16 & 0xF000`) must be a regular file (`S_IFREG`, `0x8000`) or empty (`0`), so
  symlinks (`0xA000`), directories (`0x4000`), FIFOs (`0x1000`), sockets (`0xC000`) and
  character/block devices (`0x2000`/`0x6000`) are rejected on any host, and the DOS directory bit
  (`externalAttrs & 0x10`) is rejected even without a trailing slash. Local headers are validated
  against the central directory: signature, bounds, exact flags equality (cipher, data descriptor,
  UTF-8 and every other bit), matching method and exact name bytes; without bit 3 local CRC/sizes
  must match the central values, and with bit 3 they must be zero or match. Each entry range is
  `[localOffset, descriptorEnd)` or `[localOffset, dataEnd)` using
  `dataEnd = dataStart + compressedSize` from the central directory; when bit 3 is set the data
  descriptor that follows the data is validated (16 bytes with optional `0x08074b50` signature or
  12 bytes without signature) and its CRC and compressed/uncompressed sizes must match the central
  entry. Ranges must end at or before the central directory, and sorted ranges must be disjoint;
  overlapping entries or a shared `localOffset` are rejected as a possible zip bomb. Caps are
  64 KiB for `manifest.json`, 2 MiB per payload file, 4 MiB total and 16 MiB for the uploaded
  archive. Real and declared sizes must match, `manifest.json` must agree with the catalog entry
  (`id`, `version`, `layout`) and every payload file's size and SHA-256. Installation is staged and
  renamed atomically with backup/rollback.
- The `v0.1.0` (EN/RU 0.1.0) and `v0.2.3` (ES 0.2.3) release assets are published on
  `primigenum/bloodboard`. The current catalog points at `v0.2.4` (ES 0.2.4) and `v0.2.0`
  (EN/RU 0.2.0), neither published yet, whose archives are built under `build/packs` and
  become downloadable once uploaded to those release tags; download them from the catalog URLs or
  with `gh release download`:

```sh
gh release download v0.2.4 --repo primigenum/bloodboard
gh release download v0.2.0 --repo primigenum/bloodboard
```

## Scope and limits

- Languages written without spaces (CJK: Chinese, Japanese, Korean) are out of scope. Mining and
  tokenization assume whitespace-separated tokens: `lexicon.txt` is built from tokens delimited by
  whitespace/punctuation and `word_chars` lists the accepted scalars. There is no dictionary-based
  segmentation for unsegmented text; `Engine.segment` only partitions a string into known space-less
  words of the same pack and is available to Blood callers, not in the C ABI. `suggest_ex` exposes a
  separate bounded split DP (`S` suggestions) over 2..4 known words for a glued token, restoring
  lexicon accents/`ñ` per piece, never an automatic split; when that exact pass finds nothing, a
  two-piece fallback allows one piece to be one edit (insertion, deletion, substitution or adjacent
  transposition) from a lexicon key, with a fixed penalty and `auto = false`.
- Right-to-left scripts (Arabic, Hebrew) are out of scope: the engine performs no bidi handling and
  the Android keyboard does not insert bidi controls or reorder key labels; display would depend on
  the text field's own bidi support.
- `fold` is applied one Unicode scalar at a time and performs no NFC/NFD normalization. Inputs must
  use the same normalization form as the pack data (the three packs are NFC); a decomposed sequence
  such as `e` + U+0301 does not match precomposed `é`, and any scalar not accepted by `word_chars` /
  `upper` is treated as a non-word character.
- Case handling comes from the pack tables (`fold`, `upper`, `accept_capitalized`,
  `accept_uppercase`), not from full Unicode or locale-specific casing (for example no special
  casing for Turkish dotted/dotless i).
- The `layout` field in `manifest.json` is a registry id interpreted by the Android app; unknown
  layout ids fall back to `qwerty_es`.
- Pack payloads are capped at 2 MiB per file and 4 MiB total; forms below the `minWordCount = 4`
  corpus cutoff are not included (the EN/RU `maxMinedWords` guard is 400,000 since 0.2.0, so the
  full mined lexicon fits; ES has no cap).
- The user dictionary and local learning layers live in engine memory only; the core does not persist
  them, and each engine starts with both layers empty when loaded.

## Provenance and license

- ES pack data (`packs/es/rules.json`, curated lexicon/ngrams and script snapshots
  `scripts/es_curated_*.txt`): authored for this project (BloodBoard contribution, `CC0-1.0`); no data
  was copied from Claviatura, `claviatura/data`, `tools/claviatura`. EN/RU pack rules and their
  curated snapshots `scripts/{en,ru}_curated_{lexicon,ngrams}.txt` are likewise authored for this
  project (`CC0-1.0`).
- ES word frequencies and n-grams in `packs/es/lexicon.txt` and `packs/es/ngrams.txt` include data
  derived from the Tatoeba Spanish sentences export (`spa_sentences.tsv.bz2`, 6,400,536 bytes, SHA-256
  `dc9cbf6c7d2f18564a530769f021b4c9801d29e83be2771aa8d55898375a6e21`,
  https://downloads.tatoeba.org/exports/per_language/spa/spa_sentences.tsv.bz2): Tatoeba contributors,
  CC BY 2.0 FR, https://tatoeba.org.
- EN word frequencies and n-grams in `packs/en/lexicon.txt` and `packs/en/ngrams.txt` include data
  derived from the Tatoeba English sentences export (`eng_sentences.tsv.bz2`, 24,989,973 bytes, SHA-256
  `3de4dfae557e97f78f579501f465af0623981aa51bcc56254277196c7258c347`,
  https://downloads.tatoeba.org/exports/per_language/eng/eng_sentences.tsv.bz2; 2,043,615 sentences,
  15,780,247 tokens): Tatoeba contributors, CC BY 2.0 FR, https://tatoeba.org.
- RU word frequencies and n-grams in `packs/ru/lexicon.txt` and `packs/ru/ngrams.txt` include data
  derived from the Tatoeba Russian sentences export (`rus_sentences.tsv.bz2`, 15,758,032 bytes, SHA-256
  `5a1c3d7d01e26decf2f81fdd8b0a9de82e52b304d4cfea7767f575e8366d7a33`,
  https://downloads.tatoeba.org/exports/per_language/rus/rus_sentences.tsv.bz2; 1,246,798 sentences,
  7,127,395 tokens): Tatoeba contributors, CC BY 2.0 FR, https://tatoeba.org.
- Each pack license is therefore `CC-BY-2.0-FR` with attribution
  `Tatoeba contributors, CC BY 2.0 FR, https://tatoeba.org; BloodBoard project`; modification statement:
  tokenized, lowercased/folded, filtered by frequency threshold, merged with curated words and
  re-serialized as `word<TAB>frequency` and `context<TAB>next<TAB>weight`.
- The Android app bundles the CC BY 2.0 FR attribution and summary for the three exports in
  `app/src/main/assets/licenses/Tatoeba-CC-BY-2.0-FR.txt` and shows it in the Licencias dialog; K7b
  must carry the same NOTICE and source/attribution into the public repository and release page.
- Engine source (`src/*.blood`, `package.blood`, `eval/run_eval.blood`, `scripts/build_pack_data.ts`):
  proposed code license `MIT-0`; confirm final licensing before public publication in K7b.
- No network access at runtime, no external dependencies beyond Blood `std`, no secrets.
