# Next-word split leakage audit (es)

- Train: 437477 sentences sha256 f2ae7fb592a00204ef57f776762118c5e4a066a2f5dbb45d53ce54a809abfcb9
- Heldout: 3145 sentences sha256 f5c0171d675298aff40452edd7dec53d3ef3dbb0e19ff7fa94f741f54f08f3c3
- Exact heldout sentences found in train: 0
- 5-token shingles shared with train: 0/9099 (0.00%); heldout sentences with any shared shingle: 0 (0.00%)
- Heldout token types: 5464; seen in train corpus: 5210; heldout-only: 254
- Heldout-only token types in train-only lexicon: 0; in shipped lexicon: 0
- Curated lexicon words in heldout tokens: 829; exclusive to heldout: 0

## bigram pairs
- pairs: 18005; train pack row present: 8498 (47.20%); shipped row present: 11263 (62.55%)
- shipped-only rows matching heldout (upper bound): 2765 (15.36%); unique: 2639
- direct leak from heldout (train_count < 3): 16 unique pairs, 36 occurrences (0.200%)
- train_count >= 3 (30000-row cap effect): 2623 unique pairs, 2729 occurrences (15.157%)
- direct leak samples: como -> consultar (train_count=0, heldout=5); como -> obtener (train_count=1, heldout=3); compuestos -> perfluorinados (train_count=0, heldout=2); de -> débito (train_count=0, heldout=1); de -> infantes (train_count=0, heldout=1); de -> instrucciones (train_count=0, heldout=4); el -> arreglo (train_count=0, heldout=1); el -> lucero (train_count=0, heldout=1); en -> pensar (train_count=2, heldout=1); humano -> como (train_count=2, heldout=1); instrucciones -> adjunto (train_count=0, heldout=4); instrucciones -> sobre (train_count=0, heldout=6); la -> crisma (train_count=0, heldout=1); pasos -> agigantados (train_count=0, heldout=1); se -> casará (train_count=0, heldout=2); te -> aseguro (train_count=0, heldout=2)
- curated row matches: 94 (0.52%); curated context overrides: 749 (4.16%)

## trigram pairs
- pairs: 14860; train pack row present: 1568 (10.55%); shipped row present: 3415 (22.98%)
- shipped-only rows matching heldout (upper bound): 1847 (12.43%); unique: 1792
- direct leak from heldout (train_count < 3): 13 unique pairs, 34 occurrences (0.229%)
- train_count >= 3 (30000-row cap effect): 1779 unique pairs, 1813 occurrences (12.201%)
- direct leak samples: a escribir -> sobre (train_count=2, heldout=1); a pasos -> agigantados (train_count=0, heldout=1); cada vez -> con (train_count=2, heldout=2); de instrucciones -> adjunto (train_count=0, heldout=4); del espiritu -> de (train_count=2, heldout=2); el agua -> hirviendo (train_count=2, heldout=1); esperaba que -> pudieras (train_count=2, heldout=2); instrucciones sobre -> cómo (train_count=0, heldout=6); jardin de -> infantes (train_count=0, heldout=1); libro de -> instrucciones (train_count=0, heldout=4); para las -> que (train_count=2, heldout=3); sobre como -> consultar (train_count=0, heldout=5); te aseguro -> que (train_count=0, heldout=2)
- curated row matches: 4 (0.03%); curated context overrides: 114 (0.77%)
