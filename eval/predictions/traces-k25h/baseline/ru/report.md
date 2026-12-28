# Trace replay evaluation: baseline (ru)

- Mode: replay; lib libteclado_blood_host.so sha256 268628c1d0fd484678010caa9b24b5826a91a54ff4051cd2e52c420df654612f
- Pack: ru 0.1.0 (dir ru, manifest cf531f3b846227292495fe3dc7a652b6cd96703d747156c8e905ea06a7b96cd4, lexicon 320023c090d7c3c6d20e26963888596ceaca9cbc4084e186ddaa5e341b0cd801, ngrams 1d5c11b9e9312dc0456170edd4a5d284131d03bfdbc2cb72fd250fbcc937cf07, rules b26d160e8de6d6c9aff83e468fa49ff1b4f6d3d3d10a28b881d53b1179ff0162)
- Trace: traces.jsonl sha256 3f2d7e3767fb3ba146c5948c86b5b925151d1a3f4f9f63e7f62161ba39df46f5; format bloodboard-traces-v1, app 0.1.26-blood (27), api 35, abi arm64-v8a
- Lines: 17 total, 1 blank, 0 corrupt, 0 invalid events, 0 unknown actions, 0 ignored, 15 events
- Fields: 1 segments (1 with STOP, 0 implicit); harness commits 0, direct commits 0; ADD_WORD taps 0; BACKSPACE 0
- Words: 3 episodes, 3 usable (excluded inactive 0, truncated 0, incomplete 0, empty final 0; zero-letter 1)
- Packs seen: ru 0.1.0; engines seen: READY

## Per-word metrics

| Mode | Words | top1 reached | top1 % | mean letters top1 (all) | mean letters top1 (reached) | mean saved top1 (reached) | top3 reached | top3 % | mean letters top3 (all) | mean saved top3 (reached) | no hit | empty candidates |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| recorded | 3 | 1 | 33.33 | 3.00 | 0.00 | 3.00 | 1 | 33.33 | 3.00 | 3.00 | 2 | 2 |
| replay | 3 | 3 | 100.00 | 1.33 | 1.33 | 2.67 | 3 | 100.00 | 1.33 | 2.67 | 0 | 0 |

## Prefix buckets (recorded)

| Bucket (letters) | Pairs | top1 % | top3 % | recall@5 % | recall@10 % | MRR | empty | empty % | no hit | avg candidates | non-empty pairs | top1 % (non-empty) | top3 % (non-empty) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 2 | 50.00 | 50.00 | 50.00 | 50.00 | 0.5000 | 1 | 50.00 | 1 | 0.500 | 1 | 100.00 | 100.00 |
| 1 | 2 | 0.00 | 0.00 | 0.00 | 0.00 | 0.0000 | 2 | 100.00 | 2 | 0.000 | 0 | 0.00 | 0.00 |
| 2 | 2 | 0.00 | 0.00 | 0.00 | 0.00 | 0.0000 | 2 | 100.00 | 2 | 0.000 | 0 | 0.00 | 0.00 |
| 3+ | 5 | 0.00 | 0.00 | 0.00 | 0.00 | 0.0000 | 5 | 100.00 | 5 | 0.000 | 0 | 0.00 | 0.00 |

## By request (recorded)

| Request | Pairs | top1 % | top3 % | recall@5 % | recall@10 % | MRR | empty | empty % | no hit | avg candidates | non-empty pairs | top1 % (non-empty) | top3 % (non-empty) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ForNextWord | 2 | 50.00 | 50.00 | 50.00 | 50.00 | 0.5000 | 1 | 50.00 | 1 | 0.500 | 1 | 100.00 | 100.00 |
| ForWord | 9 | 0.00 | 0.00 | 0.00 | 0.00 | 0.0000 | 9 | 100.00 | 9 | 0.000 | 0 | 0.00 | 0.00 |

## By pack and settings (recorded)

| Group | Words | top1 reached | top1 % | mean letters top1 (all) | mean letters top1 (reached) | mean saved top1 (reached) | top3 reached | top3 % | mean letters top3 (all) | mean saved top3 (reached) | no hit | empty candidates |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| settings:suggestions=true;autocorrect=true | 3 | 1 | 33.33 | 3.00 | 0.00 | 3.00 | 1 | 33.33 | 3.00 | 3.00 | 2 | 2 |
| pack:ru 0.1.0 | 3 | 1 | 33.33 | 3.00 | 0.00 | 3.00 | 1 | 33.33 | 3.00 | 3.00 | 2 | 2 |

## Prefix buckets (replay)

| Bucket (letters) | Pairs | top1 % | top3 % | recall@5 % | recall@10 % | MRR | empty | empty % | no hit | avg candidates | non-empty pairs | top1 % (non-empty) | top3 % (non-empty) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 2 | 50.00 | 50.00 | 50.00 | 50.00 | 0.5000 | 0 | 0.00 | 1 | 3.000 | 2 | 50.00 | 50.00 |
| 1 | 2 | 0.00 | 0.00 | 100.00 | 100.00 | 0.2000 | 0 | 0.00 | 0 | 10.000 | 2 | 0.00 | 0.00 |
| 2 | 2 | 100.00 | 100.00 | 100.00 | 100.00 | 1.0000 | 0 | 0.00 | 0 | 10.000 | 2 | 100.00 | 100.00 |
| 3+ | 5 | 80.00 | 100.00 | 100.00 | 100.00 | 0.7500 | 0 | 0.00 | 0 | 7.800 | 5 | 80.00 | 100.00 |

## By request (replay)

| Request | Pairs | top1 % | top3 % | recall@5 % | recall@10 % | MRR | empty | empty % | no hit | avg candidates | non-empty pairs | top1 % (non-empty) | top3 % (non-empty) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ForNextWord | 2 | 50.00 | 50.00 | 50.00 | 50.00 | 0.5000 | 0 | 0.00 | 1 | 3.000 | 2 | 50.00 | 50.00 |
| ForWord | 9 | 66.67 | 77.78 | 100.00 | 100.00 | 0.6833 | 0 | 0.00 | 0 | 8.778 | 9 | 66.67 | 77.78 |

## By pack and settings (replay)

| Group | Words | top1 reached | top1 % | mean letters top1 (all) | mean letters top1 (reached) | mean saved top1 (reached) | top3 reached | top3 % | mean letters top3 (all) | mean saved top3 (reached) | no hit | empty candidates |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| settings:suggestions=true;autocorrect=true | 3 | 3 | 100.00 | 1.33 | 1.33 | 2.67 | 3 | 100.00 | 1.33 | 2.67 | 0 | 0 |
| pack:ru 0.1.0 | 3 | 3 | 100.00 | 1.33 | 1.33 | 2.67 | 3 | 100.00 | 1.33 | 2.67 | 0 | 0 |

## Recorded vs replay

- Words compared: 3
- top1 reached: both 1, agree letters 1, diverge letters 0, replay only 2, recorded only 0, neither 0
- top3 reached: both 1, agree letters 1, diverge letters 0
- Shared recorded snapshots: 1; same top1 1, same visible top3 set 0, same visible list (slots [1,0,2]) 0

## Chips, alterations, false positives, backspaces

- Chip taps: 1 (accepted 1, ignored 0, acceptance 100.00%; at 0 letters 1); ADD_WORD taps 0
  - NEXT_WORD: taps 1, accepted 1, ignored 0, acceptance 100.00%
- Alterations: 0/2 words with typed text changed (0.00%): by chip CORRECTION 0, SPLIT 0, PREFIX 0, boundary autocorrect 0, unexplained 0; unchanged 2; 0-letter NEXT_WORD accepts 1
- False-positive proxy: recorded words changed at boundary without an accepted chip with autocorrect=true 0/3 (0.00%); replay autocorrect would change unchanged words 0/1 (0.00%)
- Backspaces: total 0 = completed words 0 + incomplete words 0 + outside words 0; usable words with backspace 0/3 (0.00%), mean per usable word 0.000

Definitions: letters count code points of the typed prefix; visible chips are ordered by strip slot [1,0,2] (centre, left, right), the strip mirrors the app's buildWordChips + placeInSlots (max 3; NEXT_WORD prefers right with left fallback, other kinds prefer left with right fallback); a word is top1/top3 reached at the first unit whose visible chips have the final word at the centre/among the visible chips; saved keystrokes = final word length minus letters reached (0 if not reached); a 0-letter unit is added only for ForNextWord context chips (BOUNDARY/COMMIT/SELECTION with request ForNextWord feed the context). Recorded mode uses only the visible chips stored in the trace (the trace does not keep the full engine candidate list); replay mode calls suggest_ex_ctx (ForWord: max_edits 2 for 7+ scalars else 1, want_corrections from 2 scalars) and next_words (ForNextWord: prev=prev2, current=prev1) and rebuilds visible chips with the app rules. JSON null in optional fields is treated like the app's TraceRecorder.load: absent/default (chips -> empty list), not an invalid event. Chip-closed episodes take flags from the CHIP/last unit. The algorithm reports top1/top3 over visible chips; recorded-vs-replay snapshot counters compare visible chips only (same centre, same visible set, same ordered visible list). The false-positive proxy counts recorded words changed at the boundary without an accepted chip only when autocorrect=true (other unexplained changes stay in alterations.unexplained). Backspace groups reconcile with total (completed + incomplete + outside). Only counters, ratios, whitelisted labels and the user-supplied --label are reported; raw trace text is never written.
