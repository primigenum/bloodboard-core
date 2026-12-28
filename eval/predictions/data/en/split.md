# Next-word split (en)

- Source: Tatoeba sentence export (eng), CC BY 2.0 FR, https://tatoeba.org
- Input: eng_sentences.tsv, 109086144 bytes, sha256 a7bc1d7e17573e704d7005958004c988eb1552de3f75b57a45b9e9044b10070f
- Rule: sha256(normalized sentence) first 32 bits modulo 1000 < 9 => heldout; else train
- Cleaning: drop empty, fewer than 2 word tokens, malformed rows, duplicate ids and exact duplicate normalized sentences (first id wins)
- Order: numeric ascending id; no randomness

| Partition | Lines | Bytes | SHA-256 |
| --- | ---: | ---: | --- |
| train.tsv | 2023926 | 108070807 | 986d573e55428f7c5be8d7ea2c50825dc4f82d937dcf2aa35cb6bf968accab79 |
| heldout.tsv | 10061 | 493796 | 0f7cb60401a6aad1e8c87f5cf251e7af704a68c151f1ee07c28cdf7de898fe35 |

- Decontamination: drop heldout sentences sharing any lowercased token shingle with a train sentence; train is unchanged (5-token shingles); raw heldout 18680 lines sha256 38b6356d80ed9a1fb26b033cf58355fb467a0820e5ed099e3cd37bcf0f3441ee; dropped 8619 lines; kept 10061; shared shingles with train before filtering 22541

Audit: {"input_lines":2043616,"empty_lines":1,"malformed_lines":0,"bad_id_lines":0,"lang_mismatch_lines":0,"empty_sentence_lines":0,"short_sentence_lines":1009,"duplicate_id_lines":0,"duplicate_sentence_lines":0,"sentences_kept":2042606,"min_id":"1276","max_id":"14160693","tokens_total":15789310,"token_surfaces_distinct":98779,"token_lower_distinct":82503,"uppercase_token_occurrences":2948933,"duplicate_sentences_collapsed":0}
