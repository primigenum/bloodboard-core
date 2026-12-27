# Next-word split (es)

- Source: Tatoeba sentence export (spa), CC BY 2.0 FR, https://tatoeba.org
- Input: spa_sentences.tsv, 24348732 bytes, sha256 b69ab51865c97393adacec5a39acbaf1122f54d12f08929b0de354cffdda70e1
- Rule: sha256(normalized sentence) first 32 bits modulo 1000 < 9 => heldout; else train
- Cleaning: drop empty, fewer than 2 word tokens, malformed rows, duplicate ids and exact duplicate normalized sentences (first id wins)
- Order: numeric ascending id; no randomness

| Partition | Lines | Bytes | SHA-256 |
| --- | ---: | ---: | --- |
| train.tsv | 437477 | 24052161 | f2ae7fb592a00204ef57f776762118c5e4a066a2f5dbb45d53ce54a809abfcb9 |
| heldout.tsv | 3145 | 164917 | f5c0171d675298aff40452edd7dec53d3ef3dbb0e19ff7fa94f741f54f08f3c3 |

- Decontamination: drop heldout sentences sharing any lowercased token shingle with a train sentence; train is unchanged (5-token shingles); raw heldout 4046 lines sha256 511df8d87ec5369687fc2f20cdc47bc61d27b56c86b845c59ce470d87a711526; dropped 901 lines; kept 3145; shared shingles with train before filtering 1841

Audit: {"input_lines":444525,"empty_lines":1,"malformed_lines":0,"bad_id_lines":0,"lang_mismatch_lines":0,"empty_sentence_lines":0,"short_sentence_lines":3000,"duplicate_id_lines":0,"duplicate_sentence_lines":1,"sentences_kept":441523,"min_id":"2481","max_id":"14160977","tokens_total":3235309,"token_surfaces_distinct":89155,"token_lower_distinct":79473,"uppercase_token_occurrences":529203,"duplicate_sentences_collapsed":1}
