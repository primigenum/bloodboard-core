# Personalization evaluation: k25d (ru)

- Pack: packs/ru (ru 0.1.0); manifest sha256 cf531f3b846227292495fe3dc7a652b6cd96703d747156c8e905ea06a7b96cd4; lexicon sha256 320023c090d7c3c6d20e26963888596ceaca9cbc4084e186ddaa5e341b0cd801; ngrams sha256 1d5c11b9e9312dc0456170edd4a5d284131d03bfdbc2cb72fd250fbcc937cf07
- Heldout: heldout.tsv sha256 5b1f052defacd59e9502ae3dc1305a3ec1c15e33e4cf56a056fa68acbd1a2196 (8879 sentences, 45781 tokens)
- Lib: libteclado_blood_host.so sha256 b2de77345fc841f7a8d5b54e3f4f328385d9178bd686317b38a3e5262d6cc1a4; api teclado_blood_next_words; matching exact lowercase token surface equality
- Split (history_permille 500): top32bits(sha256("blood-personalization-v1:" + id + ":" + sentence)) mod 1000 < history_permille
  history 4444 sentences / 23146 tokens sha256 dd82e67277b79724e9de04bd56bfa9d86835d509364ef9f46b59b2c0a987a7c8; evaluation 4433 sentences / 22629 tokens sha256 8345d6fc06f66c4b49d1515abd8dd45b2611cd3559a217cebfb18cf7bcfedfa5; input 8879, duplicate normalized dropped 2, overlap 0 (disjoint true)
- History feed: 32960 learn calls (18702 bigram, 14258 trigram), accepted 32960, rejected 0

| Arm | Unit | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| clean | bigram | 18196 | 9.29 | 15.78 | 19.21 | 23.35 | 0.1346 | 0.00% |
| clean | trigram | 13763 | 10.54 | 17.37 | 20.93 | 25.13 | 0.1493 | 0.00% |
| clean | combined | 31959 | 9.83 | 16.46 | 19.95 | 24.12 | 0.1409 | 0.00% |
| personalized | bigram | 18196 | 9.10 | 15.42 | 18.84 | 22.92 | 0.1321 | 0.00% |
| personalized | trigram | 13763 | 10.53 | 17.07 | 20.68 | 24.77 | 0.1478 | 0.00% |
| personalized | combined | 31959 | 9.72 | 16.13 | 19.63 | 23.72 | 0.1388 | 0.00% |
| disabled_after_history | bigram | 18196 | 9.29 | 15.78 | 19.21 | 23.35 | 0.1346 | 0.00% |
| disabled_after_history | trigram | 13763 | 10.54 | 17.37 | 20.93 | 25.13 | 0.1493 | 0.00% |
| disabled_after_history | combined | 31959 | 9.83 | 16.46 | 19.95 | 24.12 | 0.1409 | 0.00% |

| Unit | Δ top1 | Δ top3 | Δ recall@5 | Δ recall@10 | Δ MRR | Δ empty | top1 changed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bigram | -0.19 | -0.36 | -0.36 | -0.43 | -0.0025 | 0.00 | 2545/18196 (13.99%) |
| trigram | -0.01 | -0.30 | -0.25 | -0.36 | -0.0015 | 0.00 | 1555/13763 (11.30%) |
| combined | -0.12 | -0.33 | -0.31 | -0.40 | -0.0021 | 0.00 | 4100/31959 (12.83%) |

Negative check (set_personalization(0) with history equals clean): pass.

Deltas are personalized minus clean (absolute percentage points; MRR absolute). Numbers are deterministic for fixed inputs.
