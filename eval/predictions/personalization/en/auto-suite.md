# Negative/valid auto suite (en)

- Seed: 20261225; cases: 1400 generated (+ 3000 legacy context and 3000 ctx variants)
- Pack lexicon 26207 words; lexicon sha256 d70fb4862f25ff8f35481bc6dcdd43812fe5ec15b9f8b442916e4a6ff8ccf089; rules sha256 eebc33469e22c10bf2fa2411f493b6332faaa5e9b15f4354cddea2cb2856311a
- Lib sha256 b2de77345fc841f7a8d5b54e3f4f328385d9178bd686317b38a3e5262d6cc1a4
- Alphabet size 26, log2 4.7004 bits per saved keystroke

| Group | Cases | C non-empty | orig top1 | orig top3 | auto | auto correct | autoBAD | autoBAD % | dist>1 | keystrokes saved | bits saved | bad-auto keystrokes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| oneEdit | 500 | 460 | 356 | 433 | 351 | 318 | 33 | 6.60% | 0 | 318 | 1494.74 | 33 |
| twoEdit | 300 | 237 | 166 | 202 | 55 | 30 | 25 | 8.33% | 0 | 30 | 141.01 | 25 |
| validExact | 200 | 0 | 0 | 0 | 0 | 0 | 0 | 0.00% | 0 | 0 | 0.00 | 0 |
| validStripped | 200 | 0 | 0 | 0 | 0 | 0 | 0 | 0.00% | 0 | 0 | 0.00 | 0 |

- Splits: exact 200/200, generated 200, noAuto 198, neverAuto 200, noneKnown 200

| Context (suggest_ex) | Cases | auto | autoBAD | keystrokes saved | bits saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| the | 500 | 366 | 41 | 325 | 1527.64 |
| a | 500 | 369 | 44 | 325 | 1527.64 |
| an | 500 | 351 | 33 | 318 | 1494.74 |
| of | 500 | 355 | 36 | 319 | 1499.44 |
| to | 500 | 365 | 45 | 320 | 1504.14 |
| and | 500 | 355 | 35 | 320 | 1504.14 |

| Context (suggest_ex_ctx) | Cases | auto | autoBAD | keystrokes saved | bits saved |
| --- | ---: | ---: | ---: | ---: | ---: |
| the | 500 | 366 | 41 | 325 | 1527.64 |
| a | 500 | 369 | 44 | 325 | 1527.64 |
| an | 500 | 351 | 33 | 318 | 1494.74 |
| of | 500 | 355 | 36 | 319 | 1499.44 |
| to | 500 | 365 | 45 | 320 | 1504.14 |
| and | 500 | 355 | 35 | 320 | 1504.14 |

- Personalization history: heldout.tsv sha256 0f7cb60401a6aad1e8c87f5cf251e7af704a68c151f1ee07c28cdf7de898fe35; permille 500; history 5036 sentences sha256 f7d8199ec914f404e2554c10a8686bbfe1e880c0db11f769b43dec55e50b0c33; evaluation 5024 sentences sha256 7bdb14c9c47de43def8e096876410ea6e950c915ca24c16690df8885d1c8b5b3; overlap 0; learn calls 50672 accepted 50672 rejected 0
