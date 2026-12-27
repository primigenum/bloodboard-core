# Next-word split leakage audit (ru)

- Train: 1232533 sentences sha256 47fc954050664a4d6642b7fcfbfe5f8de7bca73da8bd493295c30042444521fb
- Heldout: 8879 sentences sha256 5b1f052defacd59e9502ae3dc1305a3ec1c15e33e4cf56a056fa68acbd1a2196
- Exact heldout sentences found in train: 0
- 5-token shingles shared with train: 0/12537 (0.00%); heldout sentences with any shared shingle: 0 (0.00%)
- Heldout token types: 11749; seen in train corpus: 11239; heldout-only: 510
- Heldout-only token types in train-only lexicon: 0; in shipped lexicon: 0
- Curated lexicon words in heldout tokens: 147; exclusive to heldout: 0

## bigram pairs
- pairs: 36902; train pack row present: 12885 (34.92%); shipped row present: 13027 (35.30%)
- shipped-only rows matching heldout (upper bound): 142 (0.38%); unique: 119
- direct leak from heldout (train_count < 3): 1 unique pairs, 1 occurrences (0.003%)
- train_count >= 3 (30000-row cap effect): 118 unique pairs, 141 occurrences (0.382%)
- direct leak samples: нажми -> на (train_count=0, heldout=1)
- curated row matches: 426 (1.15%); curated context overrides: 4559 (12.35%)

## trigram pairs
- pairs: 28023; train pack row present: 2452 (8.75%); shipped row present: 2511 (8.96%)
- shipped-only rows matching heldout (upper bound): 59 (0.21%); unique: 49
- direct leak from heldout (train_count < 3): 0 unique pairs, 0 occurrences (0.000%)
- train_count >= 3 (30000-row cap effect): 49 unique pairs, 59 occurrences (0.211%)
- curated row matches: 26 (0.09%); curated context overrides: 360 (1.28%)
