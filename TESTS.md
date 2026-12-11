# Verification run — 11 December 2026

All output below is pasted from real runs against the CoinGecko Pro API
(`https://pro-api.coingecko.com/api/v3`, `solana`) on 11 Dec 2026, 22:5x–23:0x WIB
(15:5x–16:0x UTC). The API key is loaded from `.env` and never printed.

Environment: Node v22.22.1, npm 9.2.0, Linux, no npm dependencies installed.

## 0. API reachability

```
$ curl -s -H "x-cg-pro-api-key: $COINGECKO_API_KEY" "$B/ping"
{"gecko_says":"(V3) To the Moon!"}

$ curl -s -o /dev/null -w "%{http_code}" .../onchain/pools/megafilter?networks=solana&...
200
```

## 1. Finding a wallet with real Solana trades

`top_traders` on a liquid Solana token (Punch, `NV2RYH954…pump`), then each candidate's
`/wallets/{address}/trades` was checked for a non-empty fill history:

```
$ curl -s .../onchain/networks/solana/tokens/NV2RYH954cTJ3ckFUpvfqaQXU4ARqqDH3562nFSpump/top_traders
6u9jyRaT1UEWeZR7CLe9CZ5NgX96n1Txmu9Thb9nHmy5 buys 14 sells 922 buyUSD 1397.7
7JCe3GHwkEr3feHgtLXnmuJ1yB3A7coSeyynxTBgdG8k buys 7199 sells 3585 buyUSD 1342666.44
AgmLJBMDCqWynYnQiPCuj9ewsNNsBJXyzoUhD9LJzN51 buys 60566 sells 57309 buyUSD 16609444.36

$ curl -s .../onchain/networks/solana/wallets/JD25qVdtd65FoiXNmR89JjmoJdYk9sjYQeSTZAALFiMy/trades
returned 100 next_cursor True
```

`JD25qVdtd65FoiXNmR89JjmoJdYk9sjYQeSTZAALFiMy` was used for the audit below: 100 recent fills,
96 priceable, spread over Raydium CLMM / Orca / Meteora pools and spanning ~36 h.

## 2. Wallet audit (`--once`) — full CLI output

```
$ node audit.js --once --wallet JD25qVdtd65FoiXNmR89JjmoJdYk9sjYQeSTZAALFiMy
EXECUTION QUALITY AUDIT — JD25qVdtd65FoiXNmR89JjmoJdYk9sjYQeSTZAALFiMy
────────────────────────────────────────────────────────────────────────
Portfolio value      $4,781.26 across 1648 tokens
Fills measured       96 of 100 (96% coverage)
Swapped volume       $66,322.59
Net hidden cost      $67.45  (+10.2 bps of volume)
Abs. deviation       $113.94
Fills above ref      77.1%   median |gap| +18.4 bps

VERDICT  AVOID  ·  score 80.5
parts    safety 72.8 · cost 100 · liquidity 75.4 · momentum 49.5
  • 96 of 100 recent fills measured against their pool's 1-minute reference; $66,322.59 of swapped volume
  • Net execution gap +$67.45 (10.2 bps of volume); 77% of fills paid above reference, median |gap| 18.4 bps
  • Largest single cost: buy PYTH on orca at $0.0412603 vs reference $0.0409084 (86.0 bps, $6.33 on $735.41)
  • Costliest venue: orca PYTH pool — 65 fills, $56.34 gap (29.3 bps)
  • Largest holding SOL is 33.08% of portfolio value ($1,581.76); top-10 holder data unavailable
  • Authority gate exempted for SOL, USDC, WETH (stablecoin/wrapped asset with protocol-controlled keys)
  • WSC (24.29% of value): top-10 98.7% > 60%
  • $BC (18.59% of value): top-10 82.94% > 60%
  • LUCE (0.3% of value): top-10 99.91% > 60%
  • 43.2% of portfolio value sits in tokens that fail a safety gate (limit 20%)
  • 24.6% of portfolio value is in tokens whose top pool reserve is below $50,000

Fills (newest first)
  2026-12-11T15:30:33Z  BUY  PYTH        $83.17  gap   +9.8 bps  cost      $0.08  orca
  2026-12-11T15:26:23Z  BUY  PYTH       $736.41  gap   +7.3 bps  cost      $0.54  raydium-clmm
  2026-12-11T15:00:24Z  BUY  PYTH        $82.40  gap  -20.1 bps  cost     -$0.17  orca
  2026-12-11T15:00:24Z  SELL INJ         $82.41  gap  +19.2 bps  cost      $0.16  raydium-clmm
  2026-12-11T14:30:16Z  BUY  PYTH        $83.44  gap   +7.4 bps  cost      $0.06  orca
  2026-12-11T14:26:06Z  BUY  PYTH       $736.04  gap   +3.9 bps  cost      $0.29  raydium-clmm
  2026-12-11T13:56:01Z  BUY  PYTH       $736.18  gap  +43.8 bps  cost      $3.22  orca
  2026-12-11T13:30:05Z  BUY  PYTH        $84.21  gap  +35.1 bps  cost      $0.30  orca
  2026-12-11T13:25:54Z  BUY  PYTH       $736.57  gap  +27.9 bps  cost      $2.06  raydium-clmm
  2026-12-11T12:55:49Z  BUY  PYTH       $734.22  gap  +61.1 bps  cost      $4.49  raydium-clmm
  2026-12-11T12:29:47Z  BUY  PYTH        $84.33  gap  +11.0 bps  cost      $0.09  raydium-clmm
  2026-12-11T11:59:47Z  BUY  PYTH        $84.19  gap  +12.8 bps  cost      $0.11  orca
  … 84 more fills in data/last-audit.json

Saved /home/ubuntu/superteam/trading/data/last-audit.json
API calls 2 · cache hits 29
```

Coverage accounting from the same response:

```
fetched 100 · audited 96 · coverage 96%
skipped: anomalous 0, dust 0, noReference 4, otherLeg 0, noPool 0
volumeUsd 66,322.59 · hiddenCostUsd 67.45 · weightedBps 10.2
weightedBps5m 22.0 (93 fills) · medianAbsBps 18.4 · costlySharePct 77.1
```

The four skipped fills are trades whose pool had no candle within 300 s of the fill; they are
counted, not silently dropped.

## 3. Decision log entries written by that audit

`decisions.jsonl` (append-only, one JSON object per line). Wallet entry:

```json
{
 "at": "2026-12-11T16:03:53.659Z",
 "subject": "JD25qVdtd65FoiXNmR89JjmoJdYk9sjYQeSTZAALFiMy",
 "kind": "wallet",
 "pool": null,
 "decision": "AVOID",
 "score": 80.5,
 "parts": { "safety": 72.8, "momentum": 49.5, "liquidity": 75.4, "cost": 100 },
 "rule": "score >= 70 BUY, >= 45 WATCH, else AVOID; forced AVOID when top10 > 60%, mint/freeze authority = yes, reserve < $50,000, pool age < 24h, or GT score < 45",
 "gates": ["43.2% of value in tokens failing a safety gate > 20% limit"],
 "reasons": [
  "96 of 100 recent fills measured against their pool's 1-minute reference; $66,322.59 of swapped volume",
  "Net execution gap +$67.45 (10.2 bps of volume); 77% of fills paid above reference, median |gap| 18.4 bps",
  "Largest single cost: buy PYTH on orca at $0.0412603 vs reference $0.0409084 (86.0 bps, $6.33 on $735.41)",
  "Costliest venue: orca PYTH pool — 65 fills, $56.34 gap (29.3 bps)",
  "Largest holding SOL is 33.08% of portfolio value ($1,581.76); top-10 holder data unavailable",
  "Authority gate exempted for SOL, USDC, WETH (stablecoin/wrapped asset with protocol-controlled keys)",
  "WSC (24.29% of value): top-10 98.7% > 60%",
  "$BC (18.59% of value): top-10 82.94% > 60%",
  "LUCE (0.3% of value): top-10 99.91% > 60%",
  "43.2% of portfolio value sits in tokens that fail a safety gate (limit 20%)",
  "24.6% of portfolio value is in tokens whose top pool reserve is below $50,000"
 ]
}
```

Note the verdict is **AVOID at score 80.5** — the gate, not the score, decides, and the reason
states the exact share and limit.

## 4. Pool screening (`--screen`) — full CLI output

> **Historical transcript.** Recorded before the round-trip impact fix (`4N/(R+2N)`, see
> `FIXES.md`): the `COST` column and `est. round trip` figures below are roughly half the
> current estimate on the price-impact component, and the table predates verdict-tier
> sorting and the ex-LP holder split. Current before/after numbers live in `FIXES.md`.

```
$ node audit.js --screen
POOL SCREENING — 8 pools · filters: reserve ≥ $50000, 24h vol ≥ $100000, age ≥ 24h, tx ≥ 500, good_gt_score
────────────────────────────────────────────────────────────────────────────────────────────────
  DECISION  SCORE  PAIR                        RESERVE    24H VOL       6H    GT   TOP10    COST
  AVOID        76  PONKE / SOL                 $994.3k    $669.5k   +62.4%  77.1  50.69%    80bp
  BUY          75  KMNO / USDC                  $1.15M     $1.64M    +1.6%    87  52.39%    77bp
  AVOID      72.2  ACT / SOL                    $1.22M    $921.1k   +13.3%  86.5   80.5%    76bp
  BUY          71  Punch / SOL                 $411.5k    $12.01M   -25.8%  81.9  15.44%   109bp
  BUY        70.5  CLAUDIA / SOL               $459.2k    $716.7k    -6.4%  82.1   20.6%   104bp
  WATCH      65.4  mihao / SOL                 $196.1k    $236.7k    +2.6%  79.8  25.52%   162bp
  WATCH      58.2  Punch / SOL                 $135.8k     $2.41M   -25.3%  81.9  15.44%   206bp
  AVOID      51.5  TWO / SOL                    $77.2k     $1.93M   +28.2%  81.8  19.23%   316bp

Decision log: /home/ubuntu/superteam/trading/decisions.jsonl

API calls 0 · cache hits 25
```

Three different gates fired in one pass: `mint authority enabled` (PONKE), `top-10 holders
80.5% > 60%` (ACT), `est. round trip 316 bps > 250 bps` (TWO). ACT/SOL is the important case:
**score 72.2 → AVOID** because holder concentration dominates.

ACT decision entry as written:

```json
{
 "at": "2026-12-11T16:03:54.075Z",
 "subject": "ACT",
 "kind": "pool",
 "pool": "B4PHSkL6CeZbxVqm1aUPQuVpc5ERFcaZj7u9dhtphmVX",
 "decision": "AVOID",
 "score": 72.2,
 "parts": { "safety": 62.2, "momentum": 67.3, "liquidity": 86.5, "cost": 81.3 },
 "rule": "score >= 70 BUY, >= 45 WATCH, else AVOID; forced AVOID when top10 > 60%, mint/freeze authority = yes, reserve < $50,000, pool age < 24h, or GT score < 45",
 "gates": ["top-10 holders 80.5% > 60%"],
 "reasons": [
  "GT score 86.5 (min 45); token verified",
  "Top-10 holders 80.50% of supply (gate 60%)",
  "Mint authority no, freeze authority no",
  "Pool reserve $1,216,589; token-wide reserve $727,990 across 3 top pools",
  "24h volume $921,063; 5,771 buys vs 5,429 sells in 24h",
  "Pool age 783.2 days; created 2024-10-19T11:36:39Z",
  "Est. round-trip cost on $1,000: 76 bps (2 × 30 bps assumed fee + 16 bps price impact)",
  "6h +13.3%, 24h +7.0%"
 ]
}
```

9 entries were appended by the two commands (1 wallet + 8 pools).

## 5. Web server — page and API routes

```
$ node server.js
Execution Quality Auditor running at http://127.0.0.1:4180
Demo wallet: JD25qVdtd65FoiXNmR89JjmoJdYk9sjYQeSTZAALFiMy

$ curl -s -o /dev/null -w "GET / -> %{http_code} (%{size_download} bytes)\n" http://127.0.0.1:4180/
GET / -> 200 (3870 bytes)

$ curl -s http://127.0.0.1:4180/api/health
{"ok":true,"keyConfigured":true,"upstream":"https://pro-api.coingecko.com/api/v3","network":"solana"}
```

`GET /api/audit?wallet=JD25…FiMy` (real response, trimmed to the fields quoted):

```json
{
 "wallet": "JD25qVdtd65FoiXNmR89JjmoJdYk9sjYQeSTZAALFiMy",
 "at": "2026-12-11T16:03:57.690Z",
 "weights": { "safety": 35, "cost": 35, "liquidity": 20, "momentum": 10 },
 "trades": {
  "fetched": 100, "audited": 96, "volumeUsd": 66322.59, "nextCursor": true,
  "skipped": { "anomalous": 0, "dust": 0, "noReference": 4, "otherLeg": 0, "noPool": 0 },
  "coveragePct": 96
 },
 "summary": {
  "hiddenCostUsd": 67.45, "absoluteDeviationUsd": 113.94, "weightedBps": 10.2,
  "weightedBps5m": 22, "fills5m": 93, "medianAbsBps": 18.4,
  "costlySharePct": 77.1, "fills": 96
 },
 "decision": { "decision": "AVOID", "score": 80.5, "gates": ["43.2% of value in tokens failing a safety gate > 20% limit"] }
}
```

First fill in that payload:

```json
{
 "at": "2026-12-11T15:30:33Z",
 "pool": "8erNF5u3CHrqZJXtkfY8CjSxFYF1yqHmN8uDbAhk6tWM",
 "dex": "orca",
 "side": "buy",
 "symbol": "PYTH",
 "amount": 2033.509087,
 "volumeUsd": 83.17,
 "execPriceUsd": 0.04090137866884688,
 "refPriceUsd": 0.04086117289733629,
 "refAt": "2026-12-11T15:29:00.000Z",
 "gapBps": 9.84,
 "costUsd": 0.0818,
 "gap5mBps": -17.01,
 "txHash": "Fpw5sE5N3fkokZdtzmKL3rA6FVHAFS81mfTb3VBdB5dCYbQokxGgKkgJ7WHdrbRtvZ1L5BLcXxBnMGdsW6qim1F"
}
```

`GET /api/last` returned the persisted audit, the persisted screening and 9 decisions;
`GET /api/decisions?limit=12` returned the same log. `GET /api/screen` returned 8 rows with
`count: 8` and the trusted verdicts above.

## 6. Loop mode (`--loop --interval 10s`)

```
$ timeout 14 node audit.js --loop --interval 10s
Loop mode: screening every 10s (10000 ms). Ctrl+C to stop.

POOL SCREENING — 8 pools · ...
  BUY        74.3  KMNO / USDC ...
  AVOID      72.5  ACT / SOL ...
Next pass in 10s

POOL SCREENING — 8 pools · ...
  ...
```

`decisions.jsonl` grew from 9 to 25 lines (two passes × 8 pools) before `timeout` sent SIGTERM
— the loop runs, sleeps for the interval, and appends each pass.

## 7. API call accounting

```
$ wc -l logs/api-calls.jsonl
90
$ ls data/cache | wc -l
51
$ head -2 logs/api-calls.jsonl
{"at":"2026-12-11T15:39:23.089Z","path":"/onchain/wallets/JD25…/balances?networks=solana","status":200,"ms":1712,"ok":true}
{"at":"2026-12-11T15:39:23.557Z","path":"/onchain/networks/solana/wallets/JD25…/trades","status":200,"ms":439,"ok":true}
```

The log records path/status/latency only — no key material. Repeated runs report
`API calls 0 · cache hits 25`, confirming the disk cache works.

## Reproduce

```bash
cp .env.example .env   # add COINGECKO_API_KEY
node audit.js --once --wallet JD25qVdtd65FoiXNmR89JjmoJdYk9sjYQeSTZAALFiMy
node audit.js --screen
node server.js         # http://127.0.0.1:4180
```

Numbers will differ on later dates because fills, prices and the trending pool set move; the
commands and the arithmetic are fixed.
