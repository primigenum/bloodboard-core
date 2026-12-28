# Next-word evaluation: shipped-0.2.3-raw-control (es)

- Pack: packs/es (lexicon 25509 words, n-grams 135081 rows, 9154 one-word and 22824 two-word contexts, 12504 distinct next tokens)
- Heldout: heldout.tsv sha256 511df8d87ec5369687fc2f20cdc47bc61d27b56c86b845c59ce470d87a711526 (4046 sentences, 30109 tokens)
- Harness: teclado_blood_next_words via bun:ffi; matching exact lowercase token surface equality

| Mode | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty | top1 non-empty | top3 non-empty | MRR non-empty |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bigram | 26063 | 13.57 | 22.49 | 27.16 | 33.84 | 0.1943 | 8.72% | 14.86 | 24.64 | 0.2128 |
| trigram | 22017 | 18.69 | 28.20 | 32.51 | 37.88 | 0.2459 | 8.09% | 20.33 | 30.68 | 0.2675 |

Percentages are over all pairs of the mode; numbers are deterministic for fixed inputs.
