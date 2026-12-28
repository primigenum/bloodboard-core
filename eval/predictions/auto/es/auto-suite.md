# Negative/valid auto suite (es)

- Seed: 20261225; cases: 1600 generated (+ 3000 legacy context and 3000 ctx variants)
- Pack lexicon 25509 words; lexicon sha256 85030db7c4afa922c4ffe962415d1be2ec04772d26f554f04f1ec46a0cbcdbed; rules sha256 324cad9d62d3b93461b83e6291a429176efdb1a12ca0004b49b30d12b91714b5
- Lib sha256 268628c1d0fd484678010caa9b24b5826a91a54ff4051cd2e52c420df654612f
- Alphabet size 27, log2 4.7549 bits per saved keystroke

| Group | Cases | C non-empty | orig top1 | orig top3 | auto | auto correct | autoBAD | autoBAD % | dist>1 | keystrokes saved | bits saved | bad-auto keystrokes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| oneEdit | 500 | 457 | 342 | 428 | 341 | 310 | 31 | 6.20% | 0 | 310 | 1474.02 | 38 |
| twoEdit | 300 | 243 | 146 | 195 | 50 | 19 | 31 | 10.33% | 0 | 19 | 90.34 | 33 |
| validExact | 200 | 0 | 0 | 0 | 0 | 0 | 0 | 0.00% | 0 | 0 | 0.00 | 0 |
| validStripped | 200 | 34 | 33 | 33 | 34 | 33 | 0 | 0.00% | 0 | 34 | 161.67 | 0 |
| validTildes | 200 | 32 | 32 | 32 | 32 | 32 | 0 | 0.00% | 0 | 33 | 156.91 | 0 |

- Splits: exact 199/200, generated 200, noAuto 200, neverAuto 200, noneKnown 200

| Context (suggest_ex) | Cases | auto | autoBAD | keystrokes saved | bits saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| el | 500 | 370 | 55 | 315 | 1497.79 |
| la | 500 | 355 | 43 | 312 | 1483.52 |
| un | 500 | 355 | 43 | 312 | 1483.52 |
| una | 500 | 354 | 41 | 313 | 1488.28 |
| de | 500 | 366 | 51 | 315 | 1497.79 |
| que | 500 | 364 | 47 | 317 | 1507.30 |

| Context (suggest_ex_ctx) | Cases | auto | autoBAD | keystrokes saved | bits saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| el | 500 | 370 | 55 | 315 | 1497.79 |
| la | 500 | 355 | 43 | 312 | 1483.52 |
| un | 500 | 355 | 43 | 312 | 1483.52 |
| una | 500 | 354 | 41 | 313 | 1488.28 |
| de | 500 | 366 | 51 | 315 | 1497.79 |
| que | 500 | 364 | 47 | 317 | 1507.30 |
