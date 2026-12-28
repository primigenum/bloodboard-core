# Negative/valid auto suite (ru)

- Seed: 20261225; cases: 1400 generated (+ 3000 legacy context and 3000 ctx variants)
- Pack lexicon 26152 words; lexicon sha256 320023c090d7c3c6d20e26963888596ceaca9cbc4084e186ddaa5e341b0cd801; rules sha256 b26d160e8de6d6c9aff83e468fa49ff1b4f6d3d3d10a28b881d53b1179ff0162
- Lib sha256 b2de77345fc841f7a8d5b54e3f4f328385d9178bd686317b38a3e5262d6cc1a4
- Alphabet size 33, log2 5.0444 bits per saved keystroke

| Group | Cases | C non-empty | orig top1 | orig top3 | auto | auto correct | autoBAD | autoBAD % | dist>1 | keystrokes saved | bits saved | bad-auto keystrokes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| oneEdit | 500 | 471 | 383 | 460 | 371 | 353 | 18 | 3.60% | 0 | 353 | 1780.67 | 18 |
| twoEdit | 300 | 239 | 176 | 204 | 50 | 26 | 24 | 8.00% | 0 | 26 | 131.15 | 24 |
| validExact | 200 | 0 | 0 | 0 | 0 | 0 | 0 | 0.00% | 0 | 0 | 0.00 | 0 |
| validStripped | 200 | 18 | 12 | 18 | 8 | 7 | 1 | 0.50% | 0 | 7 | 35.31 | 1 |

- Splits: exact 200/200, generated 200, noAuto 198, neverAuto 200, noneKnown 200

| Context (suggest_ex) | Cases | auto | autoBAD | keystrokes saved | bits saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| и | 500 | 378 | 24 | 354 | 1785.72 |
| в | 500 | 376 | 21 | 355 | 1790.76 |
| не | 500 | 379 | 24 | 355 | 1790.76 |
| на | 500 | 377 | 24 | 353 | 1780.67 |
| я | 500 | 372 | 19 | 353 | 1780.67 |
| что | 500 | 371 | 18 | 353 | 1780.67 |

| Context (suggest_ex_ctx) | Cases | auto | autoBAD | keystrokes saved | bits saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| и | 500 | 378 | 24 | 354 | 1785.72 |
| в | 500 | 376 | 21 | 355 | 1790.76 |
| не | 500 | 379 | 24 | 355 | 1790.76 |
| на | 500 | 377 | 24 | 353 | 1780.67 |
| я | 500 | 372 | 19 | 353 | 1780.67 |
| что | 500 | 371 | 18 | 353 | 1780.67 |

- Personalization history: heldout.tsv sha256 5b1f052defacd59e9502ae3dc1305a3ec1c15e33e4cf56a056fa68acbd1a2196; permille 500; history 4444 sentences sha256 dd82e67277b79724e9de04bd56bfa9d86835d509364ef9f46b59b2c0a987a7c8; evaluation 4433 sentences sha256 8345d6fc06f66c4b49d1515abd8dd45b2611cd3559a217cebfb18cf7bcfedfa5; overlap 0; learn calls 32960 accepted 32960 rejected 0
