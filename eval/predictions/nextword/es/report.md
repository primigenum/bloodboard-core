# Next-word evaluation: shipped-0.2.3-decontam (es)

- Pack: packs/es (lexicon 25509 words, n-grams 135081 rows, 9154 one-word and 22824 two-word contexts, 12504 distinct next tokens)
- Heldout: heldout.tsv sha256 f5c0171d675298aff40452edd7dec53d3ef3dbb0e19ff7fa94f741f54f08f3c3 (3145 sentences, 21150 tokens)
- Harness: teclado_blood_next_words via bun:ffi; matching exact lowercase token surface equality

| Mode | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty | top1 non-empty | top3 non-empty | MRR non-empty |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bigram | 18005 | 11.70 | 19.96 | 24.19 | 30.40 | 0.1713 | 9.58% | 12.94 | 22.07 | 0.1895 |
| trigram | 14860 | 14.97 | 23.45 | 27.42 | 32.46 | 0.2030 | 9.06% | 16.47 | 25.79 | 0.2233 |

Percentages are over all pairs of the mode; numbers are deterministic for fixed inputs.
