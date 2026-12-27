# Next-word evaluation: k25b-interp-decontam (ru)

- Pack: packs/ru (lexicon 26152 words, n-grams 30043 rows, 3026 one-word and 4419 two-word contexts, 4693 distinct next tokens)
- Heldout: heldout.tsv sha256 5b1f052defacd59e9502ae3dc1305a3ec1c15e33e4cf56a056fa68acbd1a2196 (8879 sentences, 45781 tokens)
- Harness: teclado_blood_next_words via bun:ffi; matching exact lowercase token surface equality

| Mode | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty | top1 non-empty | top3 non-empty | MRR non-empty |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bigram | 36902 | 9.28 | 15.73 | 19.07 | 23.36 | 0.1345 | 0.00% | 9.28 | 15.73 | 0.1345 |
| trigram | 28023 | 10.62 | 17.26 | 20.71 | 25.03 | 0.1491 | 0.00% | 10.62 | 17.26 | 0.1491 |

Percentages are over all pairs of the mode; numbers are deterministic for fixed inputs.
