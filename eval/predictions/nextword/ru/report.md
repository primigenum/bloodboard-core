# Next-word evaluation: shipped-0.1.0-decontam (ru)

- Pack: packs/ru (lexicon 26152 words, n-grams 30043 rows, 3026 one-word and 4419 two-word contexts, 4693 distinct next tokens)
- Heldout: heldout.tsv sha256 5b1f052defacd59e9502ae3dc1305a3ec1c15e33e4cf56a056fa68acbd1a2196 (8879 sentences, 45781 tokens)
- Harness: teclado_blood_next_words via bun:ffi; matching exact lowercase token surface equality

| Mode | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty | top1 non-empty | top3 non-empty | MRR non-empty |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bigram | 36902 | 8.63 | 14.00 | 16.73 | 20.23 | 0.1207 | 21.71% | 11.02 | 17.89 | 0.1541 |
| trigram | 28023 | 9.81 | 14.86 | 17.16 | 19.78 | 0.1289 | 24.54% | 13.00 | 19.69 | 0.1708 |

Percentages are over all pairs of the mode; numbers are deterministic for fixed inputs.
