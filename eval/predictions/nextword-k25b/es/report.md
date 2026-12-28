# Next-word evaluation: k25b-interp-decontam (es)

- Pack: packs/es (lexicon 25509 words, n-grams 135081 rows, 9154 one-word and 22824 two-word contexts, 12504 distinct next tokens)
- Heldout: heldout.tsv sha256 f5c0171d675298aff40452edd7dec53d3ef3dbb0e19ff7fa94f741f54f08f3c3 (3145 sentences, 21150 tokens)
- Harness: teclado_blood_next_words via bun:ffi; matching exact lowercase token surface equality

| Mode | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty | top1 non-empty | top3 non-empty | MRR non-empty |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bigram | 18005 | 12.17 | 20.79 | 25.70 | 33.29 | 0.1811 | 0.00% | 12.17 | 20.79 | 0.1811 |
| trigram | 14860 | 15.60 | 25.24 | 30.41 | 37.84 | 0.2200 | 0.00% | 15.60 | 25.24 | 0.2200 |

Percentages are over all pairs of the mode; numbers are deterministic for fixed inputs.
