# Custom style test: a fast anime-recap channel

Plan 33 P5 test (2026-11-13). The goal was to match one reference channel's narration style (AntiClimsx, an anime
recap; the transcript is not kept here) using ONLY the custom style a user can type, with the house style off and
narration person "third". Built with `narrate-ab.ts --style-file style-vN.txt --no-house --person third`, written by
the `narrator-writer` subagent (Sonnet), batches 1-2 of Return of the Mad Demon ch1 and Raising Villains ch30.

| | reference | v1 MD | v2 MD | v3 MD | v1 RV | v2 RV | v3 RV |
|---|---|---|---|---|---|---|---|
| avg words per sentence | 21.4 | 41.9 | 21.7 | 21.1 | 34.7 | 19.9 | 21.4 |
| sentences led by a connective | 59% | 84% | 42% | 57% | 66% | 35% | 38% |
| insults per 1k | 1.0 | 1.8 | 5.3 | 1.8 | 0 | 3.6 | 0 |
| "began" per 1k | 7.1 | 0 | 0 | 5.5 | 0 | 0 | 3.6 |
| past tense | yes | yes | yes | yes | yes | yes | yes |

v3 is the one to use. The style text is generic: no line from the reference video and no series-specific example.
