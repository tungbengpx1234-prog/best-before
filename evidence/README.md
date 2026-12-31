# Evidence

Everything needed to check the numbers in the main README. No network, no keys, no packages to install.

```bash
node --experimental-strip-types score.mjs   # Node 22 or newer
```

The script checks the answer key and the protocol against hashes recorded before the run, reads all 480 raw outputs, scores them again, recomputes the token, time and search figures, and compares everything with `results/`.

| Folder | What is in it |
|---|---|
| `data/search/` | The 40 tickets and the Meko Cloud search results captured for them |
| `data/run/` | 480 raw outputs, one file per step, with token counts and timings |
| `data/memories.json` | The 16 fixes loaded into Meko: 8 current ones and 8 older ones they replaced |
| `protocol.md` | The scoring rules and pass marks, fixed before the run |
| `answer-key/` | The answer key and the random bytes used to seal it |
| `code/` | The agent, the runner and the scorer, as used in the run |
| `results/` | The official score, plus the secondary figures. `score_sensitivity.json` counts RECHECK answers more loosely and decides nothing |

The 120 outputs per system are 40 tickets run three times, not 120 separate tickets.

The current fixes carry an expiry date of 10 January 2027. The run compares each ticket's own date with that label, so scoring gives the same result after that day.

`protocol.md` is unchanged so its hash still matches. Its links point to our private planning repository and will not open.

One edit: an account email was removed from a note in `data/run/controller_state.json`. No output, count or timing changed.
