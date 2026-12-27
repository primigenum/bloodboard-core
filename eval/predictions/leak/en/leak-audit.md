# Next-word split leakage audit (en)

- Train: 2023924 sentences sha256 986d573e55428f7c5be8d7ea2c50825dc4f82d937dcf2aa35cb6bf968accab79
- Heldout: 10061 sentences sha256 0f7cb60401a6aad1e8c87f5cf251e7af704a68c151f1ee07c28cdf7de898fe35
- Exact heldout sentences found in train: 0
- 5-token shingles shared with train: 0/26449 (0.00%); heldout sentences with any shared shingle: 0 (0.00%)
- Heldout token types: 9104; seen in train corpus: 8900; heldout-only: 204
- Heldout-only token types in train-only lexicon: 0; in shipped lexicon: 0
- Curated lexicon words in heldout tokens: 205; exclusive to heldout: 0

## bigram pairs
- pairs: 55636; train pack row present: 23921 (43.00%); shipped row present: 23984 (43.11%)
- shipped-only rows matching heldout (upper bound): 63 (0.11%); unique: 41
- direct leak from heldout (train_count < 3): 0 unique pairs, 0 occurrences (0.000%)
- train_count >= 3 (30000-row cap effect): 41 unique pairs, 63 occurrences (0.113%)
- curated row matches: 402 (0.72%); curated context overrides: 4398 (7.90%)

## trigram pairs
- pairs: 45575; train pack row present: 4405 (9.67%); shipped row present: 4443 (9.75%)
- shipped-only rows matching heldout (upper bound): 38 (0.08%); unique: 31
- direct leak from heldout (train_count < 3): 0 unique pairs, 0 occurrences (0.000%)
- train_count >= 3 (30000-row cap effect): 31 unique pairs, 38 occurrences (0.083%)
- curated row matches: 33 (0.07%); curated context overrides: 167 (0.37%)
