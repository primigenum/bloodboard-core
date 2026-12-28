# Personalization evaluation: k25d (es)

- Pack: packs/es (es 0.2.3); manifest sha256 33af8e030c565137b443923fb3b7f01e5d4904fa21b07bfb036aa71ccefd7ec6; lexicon sha256 85030db7c4afa922c4ffe962415d1be2ec04772d26f554f04f1ec46a0cbcdbed; ngrams sha256 3d71f2cd94e038607ab4eb4c51c1e0ee43aecf6a3314501e0673e8ecbfac28f1
- Heldout: heldout.tsv sha256 f5c0171d675298aff40452edd7dec53d3ef3dbb0e19ff7fa94f741f54f08f3c3 (3145 sentences, 21150 tokens)
- Lib: libteclado_blood_host.so sha256 b2de77345fc841f7a8d5b54e3f4f328385d9178bd686317b38a3e5262d6cc1a4; api teclado_blood_next_words; matching exact lowercase token surface equality
- Split (history_permille 500): top32bits(sha256("blood-personalization-v1:" + id + ":" + sentence)) mod 1000 < history_permille
  history 1542 sentences / 10375 tokens sha256 9e19390ba9dcaab7ef5b7acb062da0a7c58f302f1fc7837ea7aa82be1dcd5c4a; evaluation 1603 sentences / 10775 tokens sha256 3e790bf668733a778c0694d9c63366194c1a868cb3c9961f81c5c7d61e5088fd; input 3145, duplicate normalized dropped 0, overlap 0 (disjoint true)
- History feed: 16124 learn calls (8833 bigram, 7291 trigram), accepted 16124, rejected 0

| Arm | Unit | Pairs | top1 | top3 | recall@5 | recall@10 | MRR | empty |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| clean | bigram | 9172 | 11.99 | 21.02 | 25.68 | 33.31 | 0.1803 | 0.00% |
| clean | trigram | 7569 | 15.51 | 25.45 | 30.61 | 38.02 | 0.2202 | 0.00% |
| clean | combined | 16741 | 13.58 | 23.02 | 27.91 | 35.44 | 0.1984 | 0.00% |
| personalized | bigram | 9172 | 11.50 | 20.53 | 25.26 | 32.44 | 0.1749 | 0.00% |
| personalized | trigram | 7569 | 14.84 | 25.08 | 30.08 | 37.19 | 0.2140 | 0.00% |
| personalized | combined | 16741 | 13.01 | 22.59 | 27.44 | 34.59 | 0.1926 | 0.00% |
| disabled_after_history | bigram | 9172 | 11.99 | 21.02 | 25.68 | 33.31 | 0.1803 | 0.00% |
| disabled_after_history | trigram | 7569 | 15.51 | 25.45 | 30.61 | 38.02 | 0.2202 | 0.00% |
| disabled_after_history | combined | 16741 | 13.58 | 23.02 | 27.91 | 35.44 | 0.1984 | 0.00% |

| Unit | Δ top1 | Δ top3 | Δ recall@5 | Δ recall@10 | Δ MRR | Δ empty | top1 changed |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| bigram | -0.49 | -0.49 | -0.41 | -0.87 | -0.0055 | 0.00 | 2073/9172 (22.60%) |
| trigram | -0.67 | -0.37 | -0.53 | -0.83 | -0.0061 | 0.00 | 1294/7569 (17.10%) |
| combined | -0.57 | -0.44 | -0.47 | -0.85 | -0.0058 | 0.00 | 3367/16741 (20.11%) |

Negative check (set_personalization(0) with history equals clean): pass.

Deltas are personalized minus clean (absolute percentage points; MRR absolute). Numbers are deterministic for fixed inputs.
