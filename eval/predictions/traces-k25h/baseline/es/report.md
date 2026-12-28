# Trace replay evaluation: baseline (es)

- Mode: replay; lib libteclado_blood_host.so sha256 268628c1d0fd484678010caa9b24b5826a91a54ff4051cd2e52c420df654612f
- Pack: es 0.2.3 (dir es, manifest 33af8e030c565137b443923fb3b7f01e5d4904fa21b07bfb036aa71ccefd7ec6, lexicon 85030db7c4afa922c4ffe962415d1be2ec04772d26f554f04f1ec46a0cbcdbed, ngrams 3d71f2cd94e038607ab4eb4c51c1e0ee43aecf6a3314501e0673e8ecbfac28f1, rules 324cad9d62d3b93461b83e6291a429176efdb1a12ca0004b49b30d12b91714b5)
- Trace: traces.jsonl sha256 7795a1e853f07d7ed5cbe3b9dd96beb9f105376ed29e1ad7243e1d8b1f588e70; format bloodboard-traces-v1, app 0.1.26-blood (27), api 35, abi arm64-v8a
- Lines: 122 total, 1 blank, 1 corrupt, 1 invalid events, 1 unknown actions, 0 ignored, 117 events
- Fields: 5 segments (4 with STOP, 0 implicit); harness commits 0, direct commits 0; ADD_WORD taps 1; BACKSPACE 1
- Words: 14 episodes, 12 usable (excluded inactive 2, truncated 0, incomplete 0, empty final 0; zero-letter 1)
- Packs seen: es 0.2.3; engines seen: IDLE, READY, UNAVAILABLE

## Per-word metrics

| Mode | Words | top1 reached | top1 % | mean letters top1 (all) | mean letters top1 (reached) | mean saved top1 (reached) | top3 reached | top3 % | mean letters top3 (all) | mean saved top3 (reached) | no hit | empty candidates |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| recorded | 12 | 5 | 41.67 | 6.33 | 3.80 | 1.00 | 5 | 41.67 | 6.33 | 1.00 | 7 | 7 |
| replay | 12 | 8 | 66.67 | 5.83 | 3.25 | 1.25 | 8 | 66.67 | 5.75 | 1.38 | 4 | 1 |

## Prefix buckets (recorded)

| Bucket (letters) | Pairs | top1 % | top3 % | recall@5 % | recall@10 % | MRR | empty | empty % | no hit | avg candidates | non-empty pairs | top1 % (non-empty) | top3 % (non-empty) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 8 | 12.50 | 12.50 | 12.50 | 12.50 | 0.1250 | 7 | 87.50 | 7 | 0.125 | 1 | 100.00 | 100.00 |
| 1 | 11 | 0.00 | 0.00 | 0.00 | 0.00 | 0.0000 | 11 | 100.00 | 11 | 0.000 | 0 | 0.00 | 0.00 |
| 2 | 13 | 7.69 | 7.69 | 7.69 | 7.69 | 0.0769 | 12 | 92.31 | 12 | 0.077 | 1 | 100.00 | 100.00 |
| 3+ | 61 | 4.92 | 4.92 | 4.92 | 4.92 | 0.0492 | 58 | 95.08 | 58 | 0.049 | 3 | 100.00 | 100.00 |

## By request (recorded)

| Request | Pairs | top1 % | top3 % | recall@5 % | recall@10 % | MRR | empty | empty % | no hit | avg candidates | non-empty pairs | top1 % (non-empty) | top3 % (non-empty) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ForNextWord | 8 | 12.50 | 12.50 | 12.50 | 12.50 | 0.1250 | 7 | 87.50 | 7 | 0.125 | 1 | 100.00 | 100.00 |
| ForWord | 81 | 4.94 | 4.94 | 4.94 | 4.94 | 0.0494 | 77 | 95.06 | 77 | 0.049 | 4 | 100.00 | 100.00 |
| None | 4 | 0.00 | 0.00 | 0.00 | 0.00 | 0.0000 | 4 | 100.00 | 4 | 0.000 | 0 | 0.00 | 0.00 |

## By pack and settings (recorded)

| Group | Words | top1 reached | top1 % | mean letters top1 (all) | mean letters top1 (reached) | mean saved top1 (reached) | top3 reached | top3 % | mean letters top3 (all) | mean saved top3 (reached) | no hit | empty candidates |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| settings:suggestions=false;autocorrect=false | 1 | 0 | 0.00 | 3.00 | 0.00 | 0.00 | 0 | 0.00 | 3.00 | 0.00 | 1 | 1 |
| settings:suggestions=true;autocorrect=false | 9 | 5 | 55.56 | 7.11 | 3.80 | 1.00 | 5 | 55.56 | 7.11 | 1.00 | 4 | 4 |
| settings:suggestions=true;autocorrect=true | 2 | 0 | 0.00 | 4.50 | 0.00 | 0.00 | 0 | 0.00 | 4.50 | 0.00 | 2 | 2 |
| pack:es 0.2.3 | 12 | 5 | 41.67 | 6.33 | 3.80 | 1.00 | 5 | 41.67 | 6.33 | 1.00 | 7 | 7 |

## Prefix buckets (replay)

| Bucket (letters) | Pairs | top1 % | top3 % | recall@5 % | recall@10 % | MRR | empty | empty % | no hit | avg candidates | non-empty pairs | top1 % (non-empty) | top3 % (non-empty) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 0 | 8 | 12.50 | 12.50 | 12.50 | 12.50 | 0.1250 | 1 | 12.50 | 7 | 4.250 | 7 | 14.29 | 14.29 |
| 1 | 11 | 0.00 | 9.09 | 9.09 | 18.18 | 0.0545 | 1 | 9.09 | 9 | 9.091 | 10 | 0.00 | 10.00 |
| 2 | 13 | 15.38 | 15.38 | 15.38 | 46.15 | 0.1996 | 1 | 7.69 | 7 | 10.077 | 12 | 16.67 | 16.67 |
| 3+ | 61 | 24.59 | 26.23 | 31.15 | 31.15 | 0.2500 | 27 | 44.26 | 42 | 2.705 | 34 | 44.12 | 47.06 |

## By request (replay)

| Request | Pairs | top1 % | top3 % | recall@5 % | recall@10 % | MRR | empty | empty % | no hit | avg candidates | non-empty pairs | top1 % (non-empty) | top3 % (non-empty) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| ForNextWord | 8 | 12.50 | 12.50 | 12.50 | 12.50 | 0.1250 | 1 | 12.50 | 7 | 4.250 | 7 | 14.29 | 14.29 |
| ForWord | 81 | 20.99 | 23.46 | 27.16 | 33.33 | 0.2277 | 25 | 30.86 | 54 | 4.889 | 56 | 30.36 | 33.93 |
| None | 4 | 0.00 | 0.00 | 0.00 | 0.00 | 0.0000 | 4 | 100.00 | 4 | 0.000 | 0 | 0.00 | 0.00 |

## By pack and settings (replay)

| Group | Words | top1 reached | top1 % | mean letters top1 (all) | mean letters top1 (reached) | mean saved top1 (reached) | top3 reached | top3 % | mean letters top3 (all) | mean saved top3 (reached) | no hit | empty candidates |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| settings:suggestions=false;autocorrect=false | 1 | 0 | 0.00 | 3.00 | 0.00 | 0.00 | 0 | 0.00 | 3.00 | 0.00 | 1 | 1 |
| settings:suggestions=true;autocorrect=false | 9 | 6 | 66.67 | 6.67 | 3.17 | 1.33 | 6 | 66.67 | 6.56 | 1.50 | 3 | 0 |
| settings:suggestions=true;autocorrect=true | 2 | 2 | 100.00 | 3.50 | 3.50 | 1.00 | 2 | 100.00 | 3.50 | 1.00 | 0 | 0 |
| pack:es 0.2.3 | 12 | 8 | 66.67 | 5.83 | 3.25 | 1.25 | 8 | 66.67 | 5.75 | 1.38 | 4 | 1 |

## Recorded vs replay

- Words compared: 12
- top1 reached: both 4, agree letters 2, diverge letters 2, replay only 4, recorded only 1, neither 3
- top3 reached: both 4, agree letters 2, diverge letters 2
- Shared recorded snapshots: 5; same top1 4, same visible top3 set 3, same visible list (slots [1,0,2]) 3

## Chips, alterations, false positives, backspaces

- Chip taps: 6 (accepted 4, ignored 2, acceptance 66.67%; at 0 letters 2); ADD_WORD taps 1
  - CORRECTION: taps 1, accepted 1, ignored 0, acceptance 100.00%
  - NEXT_WORD: taps 2, accepted 1, ignored 1, acceptance 50.00%
  - PREFIX: taps 2, accepted 1, ignored 1, acceptance 50.00%
  - SPLIT: taps 1, accepted 1, ignored 0, acceptance 100.00%
- Alterations: 4/11 words with typed text changed (36.36%): by chip CORRECTION 1, SPLIT 1, PREFIX 1, boundary autocorrect 1, unexplained 0; unchanged 7; 0-letter NEXT_WORD accepts 1
- False-positive proxy: recorded words changed at boundary without an accepted chip with autocorrect=true 1/12 (8.33%); replay autocorrect would change unchanged words 0/1 (0.00%)
- Backspaces: total 1 = completed words 1 + incomplete words 0 + outside words 0; usable words with backspace 1/12 (8.33%), mean per usable word 0.083

Definitions: letters count code points of the typed prefix; visible chips are ordered by strip slot [1,0,2] (centre, left, right), the strip mirrors the app's buildWordChips + placeInSlots (max 3; NEXT_WORD prefers right with left fallback, other kinds prefer left with right fallback); a word is top1/top3 reached at the first unit whose visible chips have the final word at the centre/among the visible chips; saved keystrokes = final word length minus letters reached (0 if not reached); a 0-letter unit is added only for ForNextWord context chips (BOUNDARY/COMMIT/SELECTION with request ForNextWord feed the context). Recorded mode uses only the visible chips stored in the trace (the trace does not keep the full engine candidate list); replay mode calls suggest_ex_ctx (ForWord: max_edits 2 for 7+ scalars else 1, want_corrections from 2 scalars) and next_words (ForNextWord: prev=prev2, current=prev1) and rebuilds visible chips with the app rules. JSON null in optional fields is treated like the app's TraceRecorder.load: absent/default (chips -> empty list), not an invalid event. Chip-closed episodes take flags from the CHIP/last unit. The algorithm reports top1/top3 over visible chips; recorded-vs-replay snapshot counters compare visible chips only (same centre, same visible set, same ordered visible list). The false-positive proxy counts recorded words changed at the boundary without an accepted chip only when autocorrect=true (other unexplained changes stay in alterations.unexplained). Backspace groups reconcile with total (completed + incomplete + outside). Only counters, ratios, whitelisted labels and the user-supplied --label are reported; raw trace text is never written.
