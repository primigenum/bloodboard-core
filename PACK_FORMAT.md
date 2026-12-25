# teclado_blood_core: pack format and C API

`teclado_blood_core` is a generic, data-driven prediction engine written in Blood. No language-specific
rules (diacritics, case tables, plural endings, edit costs, suggestion limits) are compiled into the
engine: they all come from the pack directory passed to `Engine.load(dir)` / `teclado_blood_init(...)`,
so the same binary can load any compatible pack without recompiling. Segmentation is available in the
Blood API and tests; the C ABI exposes prefix prediction, next-word prediction, autocorrection, the
fused legacy `suggest` (prefix candidates plus optional correction) and the extended
`teclado_blood_suggest_ex` (ranked corrections `C`, space-separated splits `S` and prefix completions
`P`, with scores and an `auto` flag).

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
`ngrams.txt`); no directory prefix and no extra files are inside the 0.2.2 ES archive.

### manifest.json

```json
{
  "schema_version": 1,
  "id": "es",
  "version": "0.2.2",
  "layout": "qwerty_es",
  "license": "CC-BY-2.0-FR",
  "source": "Tatoeba spa_sentences.tsv (CC BY 2.0 FR) + BloodBoard curated lexicon and n-grams",
  "attribution": "Tatoeba contributors, CC BY 2.0 FR, https://tatoeba.org; BloodBoard project",
  "files": [
    {"path": "rules.json", "size": 2422, "sha256": "324cad9d62d3b93461b83e6291a429176efdb1a12ca0004b49b30d12b91714b5"},
    {"path": "lexicon.txt", "size": 302352, "sha256": "85030db7c4afa922c4ffe962415d1be2ec04772d26f554f04f1ec46a0cbcdbed"},
    {"path": "ngrams.txt", "size": 447171, "sha256": "3dd6e5c44a122a22f4c43b44bae2cf6d185873201c3cd67c10f89cd214486ca9"}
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
`build/packs/es-0.2.2.json` and in the embedded `catalog.json` of the app. This avoids a
circular hash dependency.

### rules.json

All fields are required for schema 1. Arrays that carry replacement pairs use `{"from": "...", "to": "..."}`.

| Field | Meaning |
| --- | --- |
| `schema_version` | Must be `1`. |
| `word_chars` | Allowed word scalars. Upper forms are accepted through `upper`; every scalar in a lexicon token or n-gram token must pass `is_valid_token`. `=` (U+003D) is rejected because it is the reserved `suggest` wire header marker. ES uses `a-z` plus `ñ` and accented vowels (`áéíóúü`); EN uses `a-z` plus `'`; RU uses the full lowercase Cyrillic alphabet including `ё`, `ъ`, `ь` and `й`. |
| `fold` | Scalar-to-string folding table applied one Unicode scalar at a time. Unmapped scalars pass through. Used for case folding and diacritic folding (ES 0.2.2 maps uppercase to lowercase and accents/umlaut to plain vowels but keeps `ñ`/`Ñ` folded to `ñ`, distinct from `n`; EN maps `A-Z` to `a-z` and `’` to `'`; RU maps uppercase Cyrillic `А-Я` and `Ё` to lowercase, keeping `ё` distinct from `е`). Each `from` must be exactly one scalar; `to` must be non-empty. |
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

The ES pack `lexicon.txt` (0.2.2) has 25,509 unique words (302,352 bytes): the 1,100 manually curated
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

The EN pack `lexicon.txt` (0.1.0) has 26,207 unique words (305,464 bytes): 207 curated BloodBoard
words (function words, conversation/technology terms and contractions such as `don't`, `it's`,
`i'm`, `can't`, `won't`, `you're`) plus 26,000 forms mined from the Tatoeba English export
(`eng_sentences.tsv.bz2`, 2,043,615 sentences, 15,780,247 tokens; CC BY 2.0 FR), capped to the
26,000 most frequent mined forms (5,176 lower-frequency forms skipped after the cap). Lowercase-only
surface counting is kept, `'` is a word character, curly `’` is normalized to `'` while mining, and
common missing-apostrophe spellings (`dont`, `cant`, `wont`, `im`, `doesnt`, ...) are excluded so
autocorrection can restore the contraction. Single-letter words `a` and `i` are allowed.

The RU pack `lexicon.txt` (0.1.0) has 26,152 unique words (511,646 bytes): 152 curated BloodBoard
words (function words, single letters `в`, `и`, `с`, `к`, `о`, `у`, `я`, conversation/technology
terms and `ё` forms such as `всё`, `ещё`, `её`, `идёт`) plus 26,000 forms mined from the Tatoeba
Russian export (`rus_sentences.tsv.bz2`, 1,246,798 sentences, 7,127,395 tokens; CC BY 2.0 FR),
capped to the 26,000 most frequent mined forms (29,209 skipped after the cap). Single-letter words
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
  1. If `current` is non-empty, try the two-word context `(fold(prev), fold(current))`.
  2. If that yields nothing, back off to the one-word context `fold(current)` (stored with empty
     previous key).
  3. If `current` is empty and `prev` is non-empty, query the one-word context `fold(prev)` as the
     previous key (the stored bigram for the preceding word).
- Candidates are ranked by weight descending, then lexicographic text, and truncated to
  `max_suggestions`.

The ES pack `ngrams.txt` (0.2.2) contains 30,075 entries (447,171 bytes): the 75 curated entries plus
30,000 entries mined from the same Tatoeba export (count `>= 3`, top 30,000 by weight; two-word and
one-word folded contexts; 6,361 contexts already in the curated set were skipped). The EN pack (0.1.0) contains 30,049 entries (461,450 bytes): 49 curated
plus 30,000 mined (832,908 candidates with count `>= 3`). The RU pack (0.1.0) contains 30,043 entries
(742,753 bytes): 43 curated plus 30,000 mined (450,420 candidates with count `>= 3`). Mined rows for
contexts already present in the curated set are skipped so the curated next-word behavior is
preserved. All three packs are generated by `scripts/build_pack_data.ts`; the total payload of every
pack stays within the 2 MiB per-file and 4 MiB total caps (ES 751,945 B rules + lexicon + n-grams,
EN 766,914 B, RU 1,254,399 B for lexicon + n-grams).

## Engine behaviour (Blood API)

- `Engine.load(dir) -> Engine needs { std.sys.Fs } fails { EngineError }` returns an immutable engine
  or one of `Io`, `BadJson`, `InvalidManifest`, `InvalidRules`, `BadLexicon`, `BadNgrams`,
  `MissingFile`, `BadSize`, `BadHash`.
- `Engine.is_known(engine, word)`: exact lexicon word, accepted capitalized/uppercase form, or a plural
  stem present in the lexicon.
- `Engine.predict(engine, prefix)`: all lexicon words whose folded form starts with the folded prefix,
  with the prefix's case pattern applied (`Lower`, `Capitalized`, `Upper`; `Mixed` keeps the stored
  spelling). When the folded prefix is itself a lexicon key with maximum frequency `>= 500`, the exact
  word is placed first and any other candidate with `candidate.freq * 20 < exact.freq` is dropped
  (relative frequency floor). For prefixes of at most two Unicode scalars the remaining candidates with
  at most two extra scalars are ranked before the rest, both groups by frequency; longer prefixes rank
  the remaining candidates by frequency. Ties use UTF-8 byte length ascending, then lexicographic order;
  prefixes without a prioritized exact word keep the same frequency-first ranking. Matching also
  compares the `prefix_fold`-folded prefix against each key's `prefix_fold` form, so ES `manan`
  reaches `mañana` while `fold` keeps `ñ` distinct. With `packs/es` 0.2.2 this yields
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
  `kind`, `text`, `score`, `auto`): deterministic extended suggestions ranked `C` then `S` then `P`,
  max 3 `C`, 3 `S` and 10 `P`; all scores are non-negative and larger is better (`C` score
  `(100 - min(rank_cost, 99)) * 10^12 + min(freq, 999999999) * 1000 + min(ctx, 999)`, `S` score
  `max(0, 1_000_000 - round(cost * 1000))`, `P` score = folded max frequency). `auto` is true only
  for the top `C` candidate when `want_autocorrect` is true. Empty input returns 10 `P` prefixes.
  - **C (corrections)**: skipped for empty/invalid/Mixed-case input, known surface forms (including
    accepted case/plural) and folded scalar length `< 4`; `max_edits` is capped to
    `min(max_edits, max_edits_cap, 2)` and to `1` below 7 scalars. Candidates come from (a) exact
    folded-key surface restorations (accents/umlaut, `rank_cost` 0), (b) missing first letter: prepend
    each unique folded `word_chars` scalar to the folded key and look it up (`rank_cost` 1), and
    (c) bounded OSA over folded lexicon keys up to the capped distance (`rank_cost` = distance).
    Rank order is `rank_cost`, frequency descending, previous-word bigram weight descending, then
    lexicographic text; `ctx` is the bigram weight of `(fold(prev), candidate_key)` when `prev` is
    non-empty. Input case pattern (`Lower`/`Capitalized`/`Upper`) is applied to candidate surfaces.
    `auto` requires the top candidate to have `dist <= 1 && rank_cost <= 1`; if the second has the
    same `rank_cost`, the top must have `top.freq * 2 >= second.freq * 3`, or context must give
    `top.ctx > 0 && top.ctx >= second.ctx * 2 && top.freq * 4 >= second.freq * 3`. Minimal pairs
    therefore stay `auto = 0`, and context can break ties (`vion` with `prev = "un"` -> `avión`
    auto, with `prev = "el"` -> auto 0). `want_autocorrect = 0` suppresses `C` only.
  - **S (splits)**: only when the input is not a valid surface/known form, the whole folded key is
    absent from the lexicon, the case pattern is not `Mixed`, length is 5..24 scalars, and the token
    is valid. DP over folded scalar positions finds up to 4 best paths (`SPLIT_K = 4` per
    `(position, parts)`) with 2..4 pieces of 1..16 scalars. Unigram cost is
    `ln(total_freq) - ln(freq + 1)`; bigram cost is `max(0, ln(prev_freq) - ln(bigram_weight))` when
    the bigram exists, else penalty `4.0`. A 1-letter piece needs frequency `>= freq3000` (the
    3000th lexicon frequency) with at most 2 single-letter pieces; a 2-letter piece needs
    frequency `>= freq3000` or adjacent bigram support on the path. Paths with cost `> 45.0` are
    rejected; up to 3 splits within `best_cost + 2.0` are returned by cost then text. Case is
    applied (`Lower`, `Capitalized` first piece, `Upper` all pieces). `S` is generated even when
    `want_autocorrect = 0` and never sets `auto`. Examples: `holamundo` -> `hola mundo`,
    `vamosalacasa` -> `vamos a la casa`, `porejemplo` -> `por ejemplo`; `CamelCase`, digits and
    symbols are rejected.
  - **P (prefixes)**: same ranked list as `predict`, truncated to 10, with the folded max frequency
    as score.
- `Engine.segment(engine, text)`: DP over UTF-8 scalar boundaries that partitions `text` into known
  words (including plural rules), minimizing `1000 + 1_000_000 / (frequency + 1)` per segment; returns
  an empty vector when no partition exists. Available to Blood callers/tests; not exported in C ABI.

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
extern void teclado_blood_close(uint64_t handle);
```

Runtime helpers generated in the same header: `blood_thread_enter`, `blood_thread_leave`,
`blood_last_trap_code`, `blood_last_trap_msg`, `blood_cdylib_last_trap`.

### Conventions and return codes

- All text inputs (`dir`, `prefix`, `prev`, `current`, `word`, `text`) are validated as **strict UTF-8**
  (overlongs, surrogates, truncated sequences, lone continuations and invalid bytes are rejected).
  Invalid UTF-8 or a NUL/relative/empty pack directory returns `-1` without trapping.
- `teclado_blood_init(pack_dir, len, out_handle)`: loads a pack directory (absolute path), writes the
  opaque `uint64_t` `std.hot` handle to `*out_handle` and returns `0`, or returns `-1` on a `NULL`
  `out_handle`, invalid arguments, missing/corrupt/incompatible pack (manifest, rules, lexicon, n-gram
  hashes/sizes/shape) or box allocation failure. On any `-1` path `*out_handle` is not written. The
  handle is an opaque raw token (its bits are not a pointer or a public id) and must be passed unchanged
  to `predict`, `next_words`, `autocorrect`, `suggest`, `suggest_ex` and `close`; there is no masking or reconstruction in the ABI.
  A `NULL` `out_handle` returns `-1` without trapping.
- `teclado_blood_predict(handle, prefix, out, out_len)`: writes candidate words as UTF-8 lines separated
  by `\n` (no trailing newline). Returns the number of bytes written (`> 0`), `0` when no candidate fits
  the prefix, `-1` for invalid handle/arguments (including invalid UTF-8), or `-2` when the encoded
  result does not fit in `out_len` bytes (nothing is written in that case).
- `teclado_blood_next_words(handle, prev, current, out, out_len)`: same encoding/return rules as
  `predict`; context is the two-word pair `(prev, current)` with backoff as described above.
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
  context. Wire lines are `kind\ttext\tscore\tauto\n` (`C` correction, `S` split with spaces, `P`
  prefix; `auto` is `0`/`1`), ordered all `C` then all `S` then all `P`, at most 3 `C`, 3 `S` and 10
  `P`; scores are non-negative integers where larger is better. Returns the number of bytes written
  (`0` when there are no items), `-1` for invalid handle/arguments or invalid UTF-8 (word or
  prev), and `-2` when the complete wire does not fit `out_len` (buffer untouched). Internal encoding
  is capped at 8,192 bytes at a complete-line boundary; packing truncates only whole lines. The old
  `suggest`/`predict`/`autocorrect`/`next_words` contracts are unchanged.
- Output buffers are caller-provided and are never written past `out_len`; there is no NUL terminator
  and no implicit size prefix. On `-2` the output buffer is untouched.
- `teclado_blood_close(handle)`: releases the engine box using the raw handle. It is idempotent and
  non-trapping for `0`, invalid, already-closed and double-closed handles. Calling
  `predict`/`next_words`/`autocorrect`/`suggest`/`suggest_ex` after `close` returns `-1`.

### Threading and safety

- Handles are raw `std.hot` thread-pinned opaque tokens passed unchanged across the C ABI. Use
  `teclado_blood_init` and every handle call on the **same OS thread**; foreign threads must call
  `blood_thread_enter()` before calling the ABI and `blood_thread_leave()` before exiting. The engine
  itself is immutable after load; the C ABI 0.1.0 is specified for serialized single-thread use (no
  concurrent calls on the same handle).
- Invalid handles, zero handles, stale/double-closed handles, a `NULL` `out_handle`, invalid UTF-8,
  small buffers and bad pack directories are handled without traps; the trap helpers in the header stay
  at `0` after these paths.

### Build commands

Host x86_64 (used by the C driver test):

```sh
blood --db <tmp-db> build teclado_blood_core --emit cdylib \
  --emit-header <tmp>/teclado_blood.h -o <tmp>/libteclado_blood_host.so
clang -std=c11 -Wall -Wextra -Werror driver.c libteclado_blood_host.so -o driver
```

Android arm64 (from `teclado_blood_core/`):

```sh
ANDROID_NDK_HOME=/opt/android-sdk/ndk/28.2.13676358 \
  blood --db <tmp-db> build teclado_blood_core --emit cdylib \
  --emit-header build/teclado_blood.h --target android-arm64 \
  -o build/libteclado_blood.so
```

Resulting artifact properties (measured 2026-12-25 with Blood 0.0.21, `#ecd70744`):

- `build/libteclado_blood.so`: 421,952 bytes, SHA-256
  `125c11b8b203a922e221351bcc28d62fc173434228a4c11771cb8b40ec25bd6f`; ELF 64-bit LSB shared
  object, ARM aarch64, dynamically linked, for Android 28, NDK r28c, stripped; SONAME
  `libteclado_blood.so`; LOAD segments aligned `0x4000`; exported:
  `teclado_blood_{init,predict,next_words,autocorrect,suggest,suggest_ex,close}` plus the runtime
  helpers `blood_{thread_enter,thread_leave,last_trap_code,last_trap_msg,cdylib_last_trap}`.
- `build/teclado_blood.h`: 2,575 bytes, SHA-256
  `58cda49b792e500b937ecdc3ba25a340791f7e539d67688693a629d3899e9ed1`; generated header,
  identical to the host header for the same source.
- Reproducibility: rebuilding in a clean copy with the same output basenames
  (`teclado_blood.h`, `libteclado_blood.so`) produced byte-identical files (same SHA-256); the
  header include guard derives from the output file name, so a different basename changes only the
  guard lines.

### Latency harness

`eval/latency_bench.c` is a C11 harness measuring `clock_gettime(CLOCK_MONOTONIC)` per call over
`N = 20000` requests after `2000` warmups against a host shared library. It selects a case table from
the pack directory suffix (`/es`, `/en`, `/ru`): the ES table covers `predict` (`h`, `hol`, `xqz`),
`autocorrect` (`perrro`, `hola`), `next_words` (`son`, `recomendaciones`), `suggest` for
`hol`/`perrro` with `want_autocorrect` 0 and 1, `suggest_ex` for `vion`, `vion` with `prev = un`,
`holamundo` (want 1 and 0), `vamosalacasa`, `porejemplo` and the valid long word `recomendaciones`,
plus one-keystroke "pulse" comparisons between two-call `predict` + `autocorrect` and one-call
`suggest`; the EN table mirrors this with `hel`,
`hello`, `helllo`, `helllo m2` and `next_words(thank, you)`; the RU table mirrors it with Cyrillic
UTF-8 probes `п`, `прив`, `ъъъ`, `привет`, `приветт`, `приветт m2` and `next_words(как, дела)`. It
also checks invalid pack/handle/NULL/small-buffer/invalid-UTF-8 returns before timing (the
small-buffer probe uses the first timed case of the selected table). The measured host x86_64 tables
for ES, EN and RU, environment and build/run commands are in `eval/latency_report.md`; it is a host
measurement, not an Android device measurement.

## Pack artifact and catalog entry

`build/packs/es-0.2.2.zip` is built from the four pack files at archive root (no directory prefix,
entry order `manifest.json`, `rules.json`, `lexicon.txt`, `ngrams.txt`) with
`zip -X` (253,027 bytes, SHA-256
`54d4d16c769fd51f9895afe5a84631fa275f7042002494622bf887f271b820ee`).
`build/packs/en-0.1.0.zip` (273,436 bytes, SHA-256
`725286ad8c5e495677e8bd31fc8c79a66e3b5ed9f8b6178726c7f4f1de9fe1bb`) and
`build/packs/ru-0.1.0.zip` (307,024 bytes, SHA-256
`ba2edc857c2357dc29684c4929e5390a5e0c701a25c58f587ec1526702007746`) use the same layout and
`zip -X` command. The historical `es-0.2.1.zip` and its JSON remain for reference; the catalog
points at 0.2.2. Each `build/packs/<id>-<version>.json` is the catalog entry for that version and
carries the zip size and SHA-256 (`schema_version`, `id`, `version`, `layout`, `file`, `size`,
`sha256`, `license`, `source`, `attribution`). Rebuilding ES 0.2.2 from the same Tatoeba snapshot
with `bun scripts/build_pack_data.ts es <spa_sentences.tsv> packs/es` reproduces the payload
byte-for-byte (`lexicon.txt` 302,352 B, `ngrams.txt` 447,171 B, `manifest.json` 763 B), and
re-running `zip -X` over the same files reproduces the archive SHA-256; because `zip -X` keeps
source mtimes, any data edit still requires recomputing `manifest.json` hashes and both artifact
fields.

## Catalogo y publicacion

`catalog.json` is the single catalog source (copied byte-for-byte to
`teclado_blood_app/app/src/main/assets/catalog.json`):

```json
{
  "schema_version": 1,
  "packs": [
    {
      "id": "es",
      "name": "Español",
      "version": "0.2.2",
      "layout": "qwerty_es",
      "url": "https://github.com/primigenum/bloodboard/releases/download/v0.2.2/es-0.2.2.zip",
      "page": "https://github.com/primigenum/bloodboard",
      "size": 253027,
      "sha256": "54d4d16c769fd51f9895afe5a84631fa275f7042002494622bf887f271b820ee",
      "license": "CC-BY-2.0-FR",
      "source": "Tatoeba spa_sentences.tsv (CC BY 2.0 FR) + BloodBoard curated lexicon and n-grams",
      "attribution": "Tatoeba contributors, CC BY 2.0 FR, https://tatoeba.org; BloodBoard project"
    },
    {
      "id": "en",
      "name": "Inglés",
      "version": "0.1.0",
      "layout": "qwerty_en",
      "url": "https://github.com/primigenum/bloodboard/releases/download/v0.1.0/en-0.1.0.zip",
      "page": "https://github.com/primigenum/bloodboard",
      "size": 273436,
      "sha256": "725286ad8c5e495677e8bd31fc8c79a66e3b5ed9f8b6178726c7f4f1de9fe1bb",
      "license": "CC-BY-2.0-FR",
      "source": "Tatoeba eng_sentences.tsv (CC BY 2.0 FR) + BloodBoard curated lexicon and n-grams",
      "attribution": "Tatoeba contributors, CC BY 2.0 FR, https://tatoeba.org; BloodBoard project"
    },
    {
      "id": "ru",
      "name": "Ruso",
      "version": "0.1.0",
      "layout": "jcyuken",
      "url": "https://github.com/primigenum/bloodboard/releases/download/v0.1.0/ru-0.1.0.zip",
      "page": "https://github.com/primigenum/bloodboard",
      "size": 307024,
      "sha256": "ba2edc857c2357dc29684c4929e5390a5e0c701a25c58f587ec1526702007746",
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
- Release archives are named `<id>-<version>.zip` (`es-0.2.2.zip`, `en-0.1.0.zip`, `ru-0.1.0.zip`)
  and uploaded to GitHub Releases under the URL pattern
  `https://github.com/primigenum/bloodboard/releases/download/v<version>/<id>-<version>.zip`
  (ES uses `v0.2.2`; EN/RU use `v0.1.0`). The `page` points at the project repository.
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
- The EN/RU release zips above are published in the `primigenum/bloodboard` GitHub
  releases (`v0.1.0`); the `es-0.2.2.zip` release asset still requires explicit approval
  and upload once the `v0.2.2` URL exists:

```sh
gh release upload v0.2.2 build/packs/es-0.2.2.zip --repo primigenum/bloodboard
gh release upload v0.1.0 build/packs/en-0.1.0.zip build/packs/ru-0.1.0.zip --repo primigenum/bloodboard
```

## Scope and limits

- Languages written without spaces (CJK: Chinese, Japanese, Korean) are out of scope. Mining and
  tokenization assume whitespace-separated tokens: `lexicon.txt` is built from tokens delimited by
  whitespace/punctuation and `word_chars` lists the accepted scalars. There is no dictionary-based
  segmentation for unsegmented text; `Engine.segment` only partitions a string into known space-less
  words of the same pack and is available to Blood callers, not in the C ABI. `suggest_ex` exposes a
  separate bounded split DP (`S` suggestions) over 2..4 known words for a glued token, never an
  automatic split.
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
- Pack payloads are capped at 2 MiB per file and 4 MiB total; frequencies below the mining top-N
  cutoff are not included.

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
