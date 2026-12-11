# FIXES — P0/P1 from `reviews/02-trading-review.md`

Date: 2026-12-12 · Node v22.22.1 · all numbers below are real command output, not estimates.
Reproduction commands are in each section.

## Summary

| ID | Fix | Status |
|---|---|---|
| P0-1 | `estimateRoundTripBps` round-trip impact `4N/(R+2N)` (`lib/screen.js`) + README §Pool-level cost estimate | **fixed** |
| P0-2 | Screening sort: verdict tier `BUY < WATCH < AVOID`, then score desc (`lib/screen.js`) | **fixed** |
| P1-1 | `max_roundtrip_cost_bps` added to `ruleString` (`lib/score.js`) | **fixed** |
| P1-2 | `top10ExLpPct` split out from `top10Pct`; gate + safety use ex-LP, both shown (`lib/screen.js`) | **fixed** |
| P1-3 | `simpleAvgBps` + `maxFillSharePct` + >30% concentration warning (`lib/audit.js`); SIGINT interruptible sleep (`audit.js`) | **fixed** |
| P1-5 | `fetchCandles` off-by-one (`lib/audit.js:44`) | **not fixed** — out of the requested scope; changing candle pages could shift the fill window, see "Remaining" |
| P2-1..P2-4 | cosmetic/UI polish | **not fixed** — see "Remaining" |

---

## P0-1 — round-trip impact was one-way (factor ~2)

`reserve_in_usd` is two-sided TVL (`R = R_a + R_b`), so one side is `R/2`. One-way impact on
`x·y = k` is `2N/(R+2N)`; a round trip is twice that: `4N/(R+2N)`.

```js
// lib/screen.js
- const impact = (2 * notional) / (reserveUsd + notional);
+ const impact = (4 * notional) / (reserveUsd + 2 * notional);
```

Proof (N = $1,000, R = $50,000, fee 2 × 30 bps):

| | impact | round trip |
|---|---:|---:|
| before `2N/(R+N)` | 392.16 bps | 452.16 bps |
| after `4N/(R+2N)` | **769.23 bps** | **829.23 bps** |

Expected by the review: 769 bps impact (not 392) → matches exactly.

Reproduce (the function is exported from `lib/screen.js`):
```js
// check-formula.mjs
import fs from 'node:fs';
import { estimateRoundTripBps } from './lib/screen.js';
const cfg = JSON.parse(fs.readFileSync('config.json', 'utf8'));
for (const R of [50000, 1000000]) {
  const v = estimateRoundTripBps(R, cfg);
  console.log(`R=${R} N=${cfg.screening.notional_usd}: impact ${(v - 60).toFixed(2)} bps, total ${v.toFixed(2)} bps`);
}
```
```
$ node check-formula.mjs
R=50000 N=1000: impact 769.23 bps, total 829.23 bps
R=1000000 N=1000: impact 39.92 bps, total 99.92 bps
```
README `### Pool-level cost estimate` now shows `4N / (R + 2N)` with the same worked example
(769 bps impact → 829 bps round trip).

## P0-2 + P0-1 visible in `--screen` (same cached API payload, only code changed)

Both runs used the same cached megafilter/token payloads (after run: `API calls 0 · cache hits 25`;
the reserve/volume columns are identical), so every difference below is caused by the code change.

Before:
```
  DECISION  SCORE  PAIR                        RESERVE    24H VOL       6H    GT   TOP10    COST
  AVOID      75.7  PONKE / SOL                  $1.01M    $816.8k   +71.5%  77.1  50.79%    80bp
  BUY        72.4  CLAUDIA / SOL               $473.9k    $740.7k    +0.4%  82.1  20.58%   102bp
  BUY        71.8  SI / NVDAx                  $463.2k    $346.5k    +3.2%  78.7  19.24%   103bp
  BUY        70.6  Punch / SOL                 $417.1k    $13.10M   -15.8%  81.9  14.64%   108bp
  WATCH      66.4  JOB / SOL                   $186.3k    $896.6k   +13.6%  82.3   10.5%   167bp
  WATCH      64.2  mihao / SOL                 $198.0k    $243.1k    +3.1%  79.8  25.58%   161bp
  WATCH      56.3  Punch / SOL                 $126.3k     $2.83M   -16.3%  81.9  14.64%   217bp
  AVOID      52.7  QEPE / WBTC                  $60.1k     $1.18M   +46.6%  78.7  27.17%   387bp
```
After:
```
  DECISION  SCORE  PAIR                        RESERVE    24H VOL       6H    GT   TOP10   EX-LP    COST
  BUY        70.3  CLAUDIA / SOL               $473.9k    $740.7k    +0.4%  82.1  20.58%  18.26%   144bp
  WATCH      69.5  SI / NVDAx                  $463.2k    $346.5k    +3.2%  78.7  19.24%  19.24%   146bp
  WATCH        68  Punch / SOL                 $417.1k    $13.10M   -15.8%  81.9  14.64%   9.28%   155bp
  AVOID      75.7  PONKE / SOL                  $1.01M    $816.8k   +71.5%  77.1  50.79%  45.77%    99bp
  AVOID      60.7  JOB / SOL                   $186.3k    $896.6k   +13.6%  82.3   10.5%   7.03%   272bp
  AVOID      59.6  mihao / SOL                 $198.0k    $243.1k    +3.1%  79.8  25.58%  21.76%   260bp
  AVOID      54.2  QEPE / WBTC                  $60.1k     $1.18M   +46.6%  78.7  27.17%  17.49%   704bp
  AVOID      51.8  Punch / SOL                 $126.3k     $2.83M   -16.3%  81.9  14.64%   9.28%   372bp
```

- Sorting: `PONKE` (AVOID, score 75.7) is now #4, below `Punch` (WATCH, 68). Before it was #1.
- Round-trip gate now fires on the two pools the review named:

| Pool | reserve | est. before | est. after | verdict before → after |
|---|---:|---:|---:|---|
| Punch / SOL (2nd pool) | $126.3k | 217 bps | **372 bps** | WATCH 56.3 → **AVOID 51.8** |
| mihao / SOL | $198.0k | 161 bps | **260 bps** | WATCH 64.2 → **AVOID 59.6** |

The review predicted 363 and 259 bps on its snapshot; reserves moved slightly since, the gate
behaviour is the same (`est. round trip X bps > 250 bps`). `JOB / SOL` (272 bps) is also gated now,
and `Punch / SOL` #1 and `SI / NVDAx` dropped from BUY to WATCH because their cost sub-score fell
with the corrected impact.

Reproduce: `node audit.js --screen`

## P1-2 — LP/vault addresses no longer counted as holders

The CoinGecko `top_holders` rows carry the label on the row itself (`row.label === "LP"`), not
under `attributes`. Both shares are now computed from the returned top-10 rows:

- `top10Pct` — raw sum (unchanged definition, still displayed)
- `top10ExLpPct` — sum excluding `label = "LP"` rows; **used by the top-10 gate and the safety score**
- `top10LpPct` = `top10Pct − top10ExLpPct` (exposed for the UI)

Reason string now reads e.g. `Top-10 holders 25.58% of supply; 21.76% excluding 1 LP/vault address
(gate 60%)`. The CLI table has a separate `EX-LP` column and the web UI adds a `top-10 ex-LP` chip.
No pool in this run crossed 60% either way, so the gate outcome is unchanged here; the split is what
prevents a false positive on a token whose liquidity is locked.

## P1-1 — `rule` string now names every gate

`ruleString()` ends with `..., or est. round trip > 250 bps`. Every new `decisions.jsonl` entry
carries it, including entries whose `gates` contain `est. round trip ... > 250 bps`
(e.g. QEPE: gate `est. round trip 704 bps > 250 bps`, and the rule string mentions the 250 bps gate).

## P1-3 — audit concentration metrics + SIGINT

`--once --wallet JD25qVdtd65FoiXNmR89JjmoJdYk9sjYQeSTZAALFiMy` before and after (same cached API
payloads for candles/token info; the trade window was identical):

| Summary field | before | after |
|---|---:|---:|
| fills | 85 | 85 |
| volumeUsd | 298,906.02 | 298,906.02 |
| hiddenCostUsd | **+12.06** | **+12.06** |
| absoluteDeviationUsd | 171.51 | 171.51 |
| weightedBps | **0.4** | **0.4** |
| costlySharePct / medianAbsBps | 74.1 / 17.9 | 74.1 / 17.9 |
| simpleAvgBps | *(not computed)* | **14.93** |
| maxFillSharePct | *(not computed)* | **16.0** |

Hidden cost did **not** change: all 85 fills match exactly between the two runs on
`(at, txHash, side, symbol, volumeUsd, gapBps, costUsd, refPriceUsd)` — 0 field differences.
Internal check of the after run:
`sum(fill cost) = 12.06`, `sum(fill volume) = 298,906.02` → `0.404 bps`, `simple avg = 14.928`.

The `Concentration warning` reason is emitted when `maxFillSharePct > 30`. In the current 100-fill
window the largest fill is 16.0% (`$47,903.90`), so no warning is shown today; the review's 46.3%
case came from an earlier window that the live API no longer returns. The metric itself is the
guard, and it is reported on every audit.

SIGINT: the loop's sleep is now interruptible (`clearTimeout` + resolve on `SIGINT`/`SIGTERM`).

```
before: timeout -s INT 5 node audit.js --loop --interval 20s  -> elapsed 21s (hung through the 20s sleep)
after:  timeout -s INT 5 node audit.js --loop --interval 20s  -> elapsed 5s  (exits at the signal)
```
(exit status is 124 in both cases because `timeout` itself sent the signal; the elapsed time is the
proof that the process no longer waits out the interval.)

## decisions.jsonl stays append-only

`appendDecision` uses `fs.appendFileSync`; the file grew from 36 to 77 lines with monotonically
increasing `at` timestamps and the original 36 lines untouched at the top.

## Server

```
$ node server.js
GET /                     -> 200 text/html 3870B
GET /api/health           -> {"ok":true,"keyConfigured":true,"upstream":"https://pro-api.coingecko.com/api/v3","network":"solana"}
GET /api/last             -> 200 (audit + screen + decisions)
GET /api/decisions?limit=2 -> 200
GET /api/screen           -> 200, 8 rows, each with top10Pct/top10ExLpPct/estimatedRoundTripBps
```

## Remaining

- **P1-5** `fetchCandles` stop condition (`lib/audit.js:44`) not touched: fetching one more page could
  change the audited fill set, and this task required hidden-cost numbers to stay identical.
- **P2-1..P2-4**: `token-wide reserve` label, pool timestamp in the UI, `Cost` label measured vs
  estimated, cache filename hash.
- `README.md` demo numbers (96/100 fills, +10.2 bps) and `TESTS.md` transcripts are from older live
  windows; the pooling section of `TESTS.md` is now marked as a historical transcript.
- Submission TODOs: screenshots are stale after the UI chip change, and the 3-minute demo video +
  public deploy/live URL are still missing.
