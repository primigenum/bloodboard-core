# Next-word split (ru)

- Source: Tatoeba sentence export (rus), CC BY 2.0 FR, https://tatoeba.org
- Input: rus_sentences.tsv, 92398554 bytes, sha256 d3589e38fb0618dae682a03d8e9ac8791bb0d6f7ac2abd473adb04b99e8e79f0
- Rule: sha256(normalized sentence) first 32 bits modulo 1000 < 9 => heldout; else train
- Cleaning: drop empty, fewer than 2 word tokens, malformed rows, duplicate ids and exact duplicate normalized sentences (first id wins)
- Order: numeric ascending id; no randomness

| Partition | Lines | Bytes | SHA-256 |
| --- | ---: | ---: | --- |
| train.tsv | 1232533 | 91477448 | 47fc954050664a4d6642b7fcfbfe5f8de7bca73da8bd493295c30042444521fb |
| heldout.tsv | 8879 | 618752 | 5b1f052defacd59e9502ae3dc1305a3ec1c15e33e4cf56a056fa68acbd1a2196 |

- Decontamination: drop heldout sentences sharing any lowercased token shingle with a train sentence; train is unchanged (5-token shingles); raw heldout 11274 lines sha256 8a6a8f8b3056c505832f29173155d60a6cca74eabc641769fabc2b1d6685213d; dropped 2395 lines; kept 8879; shared shingles with train before filtering 4603

Audit: {"input_lines":1246799,"empty_lines":1,"malformed_lines":0,"bad_id_lines":0,"lang_mismatch_lines":0,"empty_sentence_lines":0,"short_sentence_lines":2979,"duplicate_id_lines":0,"duplicate_sentence_lines":12,"sentences_kept":1243807,"min_id":"243","max_id":"14160749","tokens_total":7124360,"token_surfaces_distinct":185003,"token_lower_distinct":161319,"uppercase_token_occurrences":1471984,"duplicate_sentences_collapsed":12}
