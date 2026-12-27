# Next-word evaluation: k25b-interp-decontam (en)

- Pack: packs/en (lexicon 26207 words, n-grams 30049 rows, 2063 one-word and 4881 two-word contexts, 2886 distinct next tokens)
- Heldout: heldout.tsv sha256 0f7cb60401a6aad1e8c87f5cf251e7af704a68c151f1ee07c28cdf7de898fe35 (10061 sentences, 65697 tokens)
- Harness: teclado_blood_next_words via bun:ffi; matching exact lowercase token surface equality

| Mode | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty | top1 non-empty | top3 non-empty | MRR non-empty |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bigram | 55636 | 10.14 | 18.02 | 22.05 | 28.27 | 0.1531 | 0.00% | 10.14 | 18.02 | 0.1531 |
| trigram | 45575 | 11.61 | 19.55 | 23.91 | 30.17 | 0.1689 | 0.00% | 11.61 | 19.55 | 0.1689 |

Percentages are over all pairs of the mode; numbers are deterministic for fixed inputs.
