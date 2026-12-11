import { clamp, num, round } from './util.js';

/**
 * Cost score: 100 bps-equivalent when cost <= good, 0 when cost >= bad.
 * Input is a measured/estimated round-trip cost in basis points.
 */
export function scoreCost(costBps, scoring) {
  const good = num(scoring.cost_good_bps, 10);
  const bad = num(scoring.cost_bad_bps, 150);
  if (costBps <= good) return 100;
  if (costBps >= bad) return 0;
  return clamp(100 * (1 - (costBps - good) / (bad - good)));
}

/** Liquidity score: 0 at the screening floor, 100 at $2M reserve (log scale). */
export function scoreLiquidity(reserveUsd, scoring) {
  const floor = Math.max(1, num(scoring.liquidity_floor_usd, 50_000));
  const full = Math.max(floor * 2, num(scoring.liquidity_full_usd, 2_000_000));
  if (!Number.isFinite(reserveUsd) || reserveUsd <= 0) return 0;
  const v = (Math.log10(reserveUsd / floor) / Math.log10(full / floor)) * 100;
  return clamp(v);
}

/** Safety score from GT score, holder concentration and mint/freeze authorities. */
export function scoreSafety({ gtScore, top10Pct, mintAuthority, freezeAuthority }) {
  const gt = Number.isFinite(gtScore) ? clamp(gtScore) : 50;
  let holder = 100;
  if (Number.isFinite(top10Pct)) {
    holder = clamp(100 - Math.max(0, top10Pct - 20) * 1.5);
  }
  let authority = 100;
  if (String(mintAuthority).toLowerCase() === 'yes') authority -= 60;
  if (String(freezeAuthority).toLowerCase() === 'yes') authority -= 40;
  authority = clamp(authority);
  return clamp(0.45 * gt + 0.35 * holder + 0.2 * authority);
}

/** Momentum score from 1h/6h/24h price change and buy/sell pressure. 50 = flat.
 *  Changes are damped with tanh so a parabolic move cannot max the score by itself. */
export function scoreMomentum({ h1, h6, h24, buySellRatio }) {
  const damp6 = 30 * Math.tanh(num(h6) / 25);
  const damp24 = 12 * Math.tanh(num(h24) / 60);
  const damp1 = Number.isFinite(h1) ? 8 * Math.tanh(num(h1) / 10) : 0;
  const flow = Number.isFinite(buySellRatio) ? 8 * clamp(buySellRatio - 1, -1, 1) : 0;
  return clamp(50 + damp6 + damp24 + damp1 + flow);
}

export function weightedScore(parts, weights) {
  let total = 0;
  let weightSum = 0;
  for (const [k, w] of Object.entries(weights)) {
    const v = parts[k];
    if (Number.isFinite(v)) {
      total += v * w;
      weightSum += w;
    }
  }
  return weightSum > 0 ? total / weightSum : 0;
}

export function decide(score, cfg) {
  if (score >= num(cfg.scoring.buy_at, 70)) return 'BUY';
  if (score >= num(cfg.scoring.watch_at, 45)) return 'WATCH';
  return 'AVOID';
}

export function ruleString(cfg) {
  const g = cfg.gates;
  const s = cfg.scoring;
  return `score >= ${s.buy_at} BUY, >= ${s.watch_at} WATCH, else AVOID; forced AVOID when top10 > ${g.top10_max_pct}%, mint/freeze authority = yes, reserve < $${Number(g.min_reserve_usd).toLocaleString('en-US')}, pool age < ${g.min_pool_age_hours}h, GT score < ${g.min_gt_score}, or est. round trip > ${g.max_roundtrip_cost_bps} bps`;
}

export function partsOut(parts) {
  return {
    safety: round(parts.safety, 1),
    momentum: round(parts.momentum, 1),
    liquidity: round(parts.liquidity, 1),
    cost: round(parts.cost, 1),
  };
}
