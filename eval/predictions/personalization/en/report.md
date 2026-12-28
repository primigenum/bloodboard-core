# Personalization evaluation: k25d (en)

- Pack: packs/en (en 0.1.0); manifest sha256 58d8f84795dde012fca318cceed41236029ab323a3532d027048d1081acaf0df; lexicon sha256 d70fb4862f25ff8f35481bc6dcdd43812fe5ec15b9f8b442916e4a6ff8ccf089; ngrams sha256 09a0e0b0fb5c699ef3bd5ad4593efff997542506d350c1237c5c5a63110d4c4a
- Heldout: heldout.tsv sha256 0f7cb60401a6aad1e8c87f5cf251e7af704a68c151f1ee07c28cdf7de898fe35 (10061 sentences, 65697 tokens)
- Lib: libteclado_blood_host.so sha256 b2de77345fc841f7a8d5b54e3f4f328385d9178bd686317b38a3e5262d6cc1a4; api teclado_blood_next_words; matching exact lowercase token surface equality
- Split (history_permille 500): top32bits(sha256("blood-personalization-v1:" + id + ":" + sentence)) mod 1000 < history_permille
  history 5036 sentences / 32890 tokens sha256 f7d8199ec914f404e2554c10a8686bbfe1e880c0db11f769b43dec55e50b0c33; evaluation 5024 sentences / 32803 tokens sha256 7bdb14c9c47de43def8e096876410ea6e950c915ca24c16690df8885d1c8b5b3; input 10061, duplicate normalized dropped 1, overlap 0 (disjoint true)
- History feed: 50672 learn calls (27854 bigram, 22818 trigram), accepted 50672, rejected 0

| Arm | Unit | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| clean | bigram | 27779 | 9.90 | 18.01 | 22.11 | 28.33 | 0.1518 | 0.00% |
| clean | trigram | 22755 | 11.24 | 19.40 | 23.87 | 30.08 | 0.1663 | 0.00% |
| clean | combined | 50534 | 10.50 | 18.63 | 22.90 | 29.12 | 0.1583 | 0.00% |
| personalized | bigram | 27779 | 10.19 | 18.38 | 22.51 | 28.50 | 0.1551 | 0.00% |
| personalized | trigram | 22755 | 11.36 | 19.33 | 23.77 | 29.76 | 0.1664 | 0.00% |
| personalized | combined | 50534 | 10.72 | 18.81 | 23.08 | 29.07 | 0.1602 | 0.00% |
| disabled_after_history | bigram | 27779 | 9.90 | 18.01 | 22.11 | 28.33 | 0.1518 | 0.00% |
| disabled_after_history | trigram | 22755 | 11.24 | 19.40 | 23.87 | 30.08 | 0.1663 | 0.00% |
| disabled_after_history | combined | 50534 | 10.50 | 18.63 | 22.90 | 29.12 | 0.1583 | 0.00% |

| Unit | Δ top1 | Δ top3 | Δ recall@5 | Δ recall@10 | Δ MRR | Δ empty | top1 changed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bigram | 0.30 | 0.38 | 0.39 | 0.18 | 0.0033 | 0.00 | 3441/27779 (12.39%) |
| trigram | 0.12 | -0.07 | -0.09 | -0.32 | 0.0001 | 0.00 | 1811/22755 (7.96%) |
| combined | 0.22 | 0.18 | 0.17 | -0.05 | 0.0019 | 0.00 | 5252/50534 (10.39%) |

Negative check (set_personalization(0) with history equals clean): pass.

Deltas are personalized minus clean (absolute percentage points; MRR absolute). Numbers are deterministic for fixed inputs.
