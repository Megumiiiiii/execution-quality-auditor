# Execution Quality Auditor

**What did your Solana swaps actually cost, and was the pool behind them safe to use?**

Most screeners sell you a score. This tool does the accounting: it takes a Solana wallet's
recent fills, prices each one against the pool's own 1-minute reference, and reports the
execution gap in **USD and basis points**. It then screens trending Solana pools with hard
risk gates (holder concentration, mint/freeze authority, liquidity, age) and writes every
verdict to an append-only decision log with the exact numbers that produced it.

Built for the **Long Tail** hackathon, Trading & Financial Markets track (CoinGecko API × Superteam).

**Showcase page:** https://megumiiiiii.github.io/execution-quality-auditor/
**Demo video (51s, narrated):** https://megumiiiiii.github.io/execution-quality-auditor/#demo · [file](docs/demo.mp4)

![Audit overview](docs/screenshot-audit.png)

---

## Why this is not a reskin of the official screener recipe

The official recipe answers *"which token is trending and looks safe?"* — a screener with a
score and a decision log. This project answers a different question: *"what did execution
actually cost, and can I reproduce that number?"*

| Official `trading-screener` recipe | Execution Quality Auditor |
|---|---|
| Ranks tokens by momentum/safety from `/coins/markets` + megafilter | Starts from your **wallet's fills** and measures the price you actually got |
| Score is the product | Score is a summary; the **measured cost in USD/bps** is the product |
| No fill-level accounting | Every fill has exec price, reference price, gap bps, cost USD, tx hash |
| Cost assumed / not modelled | Cost is measured from pool OHLCV, with a 1m vs 5m reference sensitivity check |
| Decision log is a side output | Decision log is the audit trail: parts, gates, rule string, numeric reasons |
| — | Explicit **reference staleness** and **coverage** accounting (fills priced / fills skipped) |

The score weights and gates are deliberately in `config.json` so a reviewer can change them
and re-run. All scores are computed by this repository, not returned by CoinGecko.

---

## Quick start

Requirements: **Node.js ≥ 20** (uses the built-in `fetch`, no npm dependencies), a CoinGecko
Pro API key with Onchain access.

```bash
git clone https://github.com/Megumiiiiii/execution-quality-auditor.git && cd execution-quality-auditor
cp .env.example .env          # then set COINGECKO_API_KEY
node server.js                # http://127.0.0.1:4180
```

The page loads the last saved audit/screening if present. Paste any Solana wallet and press
**Audit wallet**.

### CLI

```bash
# audit one wallet now (writes one decision entry)
node audit.js --once --wallet JD25qVdtd65FoiXNmR89JjmoJdYk9sjYQeSTZAALFiMy

# audit the demo wallet from config.json
node audit.js --once

# one pool-screening pass (writes one decision entry per pool)
node audit.js --screen

# both in one shot
node audit.js --all --wallet <ADDRESS>

# screen every 15 minutes, appending to decisions.jsonl
node audit.js --loop --interval 15m
```

Optional Telegram alerts fire only when `TELEGRAM_BOT_TOKEN` **and** `TELEGRAM_CHAT_ID` are
present in the environment. Nothing else requires them.

---

## How CoinGecko API is used

Base URL `https://pro-api.coingecko.com/api/v3`, header `x-cg-pro-api-key`.
Client: `lib/cg.js` (disk cache, 150 ms spacing, retry/backoff on 429/5xx, call log).

| Endpoint | Used for | Where |
|---|---|---|
| `GET /onchain/wallets/{address}/balances?networks=solana` | Portfolio value, held SPL tokens, per-token top-pool reserve | `lib/audit.js` |
| `GET /onchain/networks/solana/wallets/{address}/trades` | The fill history being audited (last 100) | `lib/audit.js` |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute?aggregate=1&currency=usd` | 1-minute reference price per fill (paginated backwards up to 4 pages) | `lib/audit.js` |
| `GET /onchain/networks/solana/tokens/{address}/info` | GT score, mint authority, freeze authority, holder distribution | `lib/audit.js`, `lib/screen.js` |
| `GET /onchain/networks/solana/tokens/{address}/top_holders` | Top-10 concentration, summed from the holder list | `lib/audit.js`, `lib/screen.js` |
| `GET /onchain/networks/solana/tokens/{address}?include=top_pools` | Token-wide reserve across top pools, 24h volume | `lib/screen.js` |
| `GET /onchain/pools/megafilter?networks=solana&reserve_in_usd_min=50000&h24_volume_usd_min=100000&pool_created_hour_min=24&tx_count_min=500&checks=good_gt_score&sort=h6_trending&include=base_token` | Pool universe for the risk screen | `lib/screen.js` |

Every request path (without the key) is appended to `logs/api-calls.jsonl`, and responses are
cached on disk under `data/cache/` with endpoint-specific TTLs, so a demo re-run is cheap and
the numbers are reproducible.

## How Solana is used

This is a **read-only Solana analytics** integration: the app never asks for a private key,
never signs, and never sends a transaction.

- Wallet input is a base58 Solana address (validated server-side, 32–44 chars).
- Fills and holdings are Solana mainnet activity: SPL token balances, pool addresses on
  Raydium / Orca / Meteora / PumpSwap / pump-fun, and SPL mint/freeze authority flags.
- Token-level risk uses Solana-specific supply controls (`mint_authority`, `freeze_authority`)
  and holder concentration from the token's Solana holder list.
- Each fill links to its Solana transaction on Solscan (`https://solscan.io/tx/<hash>`), so any
  number in the report can be checked against the chain.
- Stablecoins and wrapped native assets are explicitly exempted from the authority gate
  (`config.json → wallet.safety_exempt`), because their mint/freeze keys are protocol-controlled;
  treating USDC as a rug would be a false positive.

## Methodology — execution gap and hidden cost

For each fill of token `T` in pool `P`:

1. `P_ref` is the **close of the last 1-minute USD candle that ended before the fill** in pool
   `P`. Candles older than 300 seconds are rejected (`audit.max_ref_age_seconds`), so a stale
   price cannot become a fake cost.
2. For a **buy** (`to_token == pool base token`): `gap_bps = (P_fill / P_ref − 1) × 10,000`.
   For a **sell** (`from_token == pool base token`): `gap_bps = (1 − P_fill / P_ref) × 10,000`.
   Positive = the fill was worse than the reference.
3. `cost_usd = (gap_bps / 10,000) × volume_usd`, where `volume_in_usd` is the USD value of the
   trade reported by the trades endpoint.
4. `weighted_bps = Σ cost_usd / Σ volume_usd × 10,000`.

The gap is an **all-in execution gap**: it contains the pool fee, the spread and the price
impact of that fill (and, unavoidably, whatever the price did between the reference candle and
the fill). It is not a realized PnL number and no fee is subtracted twice.

**Worked example (real fill from `TESTS.md`):**

```
buy PYTH on Orca, volume $735.41
P_fill = 0.0412603 USD, P_ref = 0.0409084 USD
gap_bps = (0.0412603 / 0.0409084 - 1) × 10,000 = 86.03 bps
cost_usd = 0.008603 × 735.41 = $6.33
```

**Reference sensitivity.** A single 1-minute close is a noisy benchmark, so each fill is also
priced against a 5-minute reference. Both aggregates are reported; a large divergence is a
signal that the market moved, not that the wallet was overcharged. The demo wallet reports
`+10.2 bps` on 1m references (96 fills) and `+22.0 bps` on 5m references (93 fills).

**Coverage.** Skipped fills are counted and shown: dust under $1, fills where neither leg is
the pool base token, fills with no candle within 300 s, and CoinGecko-flagged `is_anomalous`
trades.

**Weighted vs per-fill average.** The headline `bps` is dollar-weighted (`net cost / volume`),
which is the right number for the total bill but is dominated by the largest swap. Every audit
also reports the unweighted per-fill average and the largest fill's share of volume, with a
`Concentration warning` reason when one fill exceeds 30% of volume.

### Pool-level cost estimate (screening only)

The megafilter payload has no fee tier, so pool cost is an explicit estimate for a fixed
notional `N` (default $1,000) on reserve `R`:

```
impact_bps    = 4N / (R + 2N) × 10,000        # constant-product round trip
round_trip_bps = 2 × assumed_fee_bps + impact_bps
```

`reserve_in_usd` is two-sided TVL, so one side is `R/2`: the one-way impact of an `N` swap is
`2N / (R + 2N)`, and a round trip (out and back) is twice that, `4N / (R + 2N)`. Worked
example: `N = $1,000`, `R = $50,000` → impact `4,000 / 52,000 = 7.69% = 769 bps`, plus
`2 × 30 bps` fee = **829 bps** round trip.

`assumed_fee_bps = 30` per side is in `config.json` and shown in every reason string. This is
labelled **est.** everywhere; only the wallet audit measures real fills.

## Scoring and gates

`config.json` owns weights, thresholds and gates. Defaults:

| Part | Pool weight | Wallet weight | Formula (0–100) |
|---|---|---|---|
| Safety | 40 | 35 | `0.45 × GT + 0.35 × holder + 0.20 × authority`; holder = `100 − max(0, top10 − 20) × 1.5`; authority = 100 minus 60 for mint, 40 for freeze |
| Liquidity | 25 | 20 | `100 × log10(R / 50k) / log10(40)`, clamped — 0 at $50k, 100 at $2M |
| Momentum | 20 | 10 | `50 + 30·tanh(h6/25) + 12·tanh(h24/60) + 8·tanh(h1/10) + 8·clamp(buy/sell − 1, −1, 1)` — damped so a parabolic move cannot max the score |
| Cost | 15 | 35 | `100 × (1 − (bps − 25) / (300 − 25))`, clamped — measured bps for wallets, estimated for pools |

Decision: `score ≥ 70 → BUY`, `≥ 45 → WATCH`, otherwise `AVOID`.
Hard gates **force AVOID regardless of score**:

- top-10 holders > 60% of supply (LP/vault addresses excluded — both the raw and ex-LP shares are shown)
- mint authority or freeze authority enabled (stable/wrapped exempt)
- pool reserve < $50,000
- pool age < 24 h
- GT score < 45
- estimated round trip > 250 bps
- wallet: weighted cost > 120 bps, or > 20% of portfolio value in tokens failing a safety gate

A pool can therefore score 72.2 and still be **AVOID** (real example in `TESTS.md`: ACT/SOL,
top-10 = 80.5%). The gate is printed above the score and repeated in the decision log.

## Decision log

`decisions.jsonl`, one JSON object per line, append-only:

```json
{
  "at": "2026-12-11T16:03:54.075Z",
  "subject": "ACT",
  "kind": "pool",
  "pool": "B4PHSkL6CeZbxVqm1aUPQuVpc5ERFcaZj7u9dhtphmVX",
  "decision": "AVOID",
  "score": 72.2,
  "parts": { "safety": 62.2, "momentum": 67.3, "liquidity": 86.5, "cost": 81.3 },
  "rule": "score >= 70 BUY, >= 45 WATCH, else AVOID; forced AVOID when top10 > 60%, …",
  "gates": ["top-10 holders 80.5% > 60%"],
  "reasons": [
    "GT score 86.5 (min 45); token verified",
    "Top-10 holders 80.50% of supply (gate 60%)",
    "Pool reserve $1,216,589; token-wide reserve $727,990 across 3 top pools",
    "…"
  ]
}
```

`decisions.sample.jsonl` contains a few real entries from the verification run. The live file
is git-ignored.

`kind` is `pool` for screening and `wallet` for a wallet audit; `subject` is the token symbol
or the wallet address. Wallet entries use the same four parts (cost = measured execution gap,
safety = value-weighted holding risk, liquidity = share of value in tokens with a top pool
above $50k, momentum = value-weighted 24h change).

## Screens

| Fills | Pools | Mobile |
|---|---|---|
| ![Fills](docs/screenshot-fills.png) | ![Pools](docs/screenshot-pools.png) | ![Mobile](docs/screenshot-mobile.png) |

Design: monochrome surfaces, colour reserved for the verdict only, numbers right-aligned with
tabular figures, one expandable panel per row.

## Limitations (read before trusting a number)

- **Window.** `/wallets/{address}/trades` returns the most recent page (100 fills here). Older
  history exists behind a cursor but is not paged in v1; the UI states how many fills were
  fetched and priced.
- **Reference resolution.** 1-minute candles are the finest public OHLCV. The reference is
  therefore 0–60 s old and can be up to 300 s old in illiquid pools (or skipped). Fills are
  measured against a pool-level price, not an order-book mid, so per-fill gaps are noisy;
  the volume-weighted aggregate over many fills is the meaningful number.
- **OHLCV history.** Up to 4 pages × 1,000 minutes (~66 h) per pool, paginated backwards until
  the oldest fill is covered. Older fills are skipped and counted.
- **Pool cost is an estimate.** No fee tier is exposed by the megafilter payload; 30 bps per
  side is an assumption, not a quote.
- **Authority flags** come from CoinGecko token info; a token with no info record is scored
  with the neutral default and is marked `hasInfo: false` in the audit payload.
- **No PnL, no taxes, no IL.** This measures execution quality, not profitability.
- **Read-only.** No wallet connection, no signatures, no transactions.

## Demo script (≤ 3 minutes)

1. **0:00–0:20** — "Every swap pays a fee, a spread and an impact. Screeners show a score; nobody shows the bill." Open `http://127.0.0.1:4180`.
2. **0:20–0:50** — Paste the demo wallet, press **Audit wallet**. Point at the three headline numbers: `$67.45` net hidden cost, `10.2 bps` of $66.3k volume, `96/100` fills priced.
3. **0:50–1:20** — Expand the largest fill: execution price vs 1-minute reference, `+86 bps`, `$6.33`, Solscan link. Mention the 5-minute reference (`22.0 bps`) as the sensitivity check.
4. **1:20–1:50** — Show the verdict: score `80.5` but **AVOID**, because 43.2% of portfolio value sits in tokens that fail the authority/concentration gate. This is the "risk handled" part.
5. **1:50–2:30** — **Run screening**. ACT/SOL scores 72.2 and is still AVOID (top-10 = 80.5%); KMNO/USDC is BUY. Expand both to show the gate banner and numeric reasons.
6. **2:30–2:50** — Open **Decision log**: same numbers, same rule string, append-only. Change a weight in `config.json`, restart, and the log shows the new rule.
7. **2:50–3:00** — Attribution and disclaimer: CoinGecko + GeckoTerminal data, scores computed by this repo, not financial advice.

## Project layout

```
audit.js            CLI (--once / --screen / --all / --loop)
server.js           static server + JSON API (/api/audit, /api/screen, /api/decisions, /api/last)
config.json         weights, thresholds, gates, screening filters, assumptions
lib/cg.js           CoinGecko client: cache, rate limit, retries, call log
lib/audit.js        fill pricing, coverage accounting, portfolio risk, wallet verdict
lib/screen.js       megafilter → token info/holders/pools → gates → pool verdicts
lib/score.js        scoring formulas and decision rule
lib/log.js          decisions.jsonl + optional Telegram alert
public/             one-page UI (vanilla HTML/CSS/JS)
docs/               screenshots
TESTS.md            real verification run, pasted output
```

## Prior work

Built during the hackathon build window (11 December 2026). No pre-existing codebase or
prior product was reused; the repository starts at its first commit.

## Attribution & disclaimer

Data provided by [CoinGecko](https://www.coingecko.com/en/api). On-chain data provided by
[GeckoTerminal](https://www.geckoterminal.com/).

Reference build, **not financial advice**. BUY / WATCH / AVOID and all scores are computed by
this repository's own code from CoinGecko data — they are not CoinGecko fields or ratings.
Execution gaps include fees, spread and price impact measured against 1-minute pool candles;
they are not realized PnL. Use at your own risk.
