import { TTL } from './cg.js';
import { appendDecision } from './log.js';
import {
  scoreCost,
  scoreSafety,
  scoreMomentum,
  scoreLiquidity,
  weightedScore,
  decide,
  ruleString,
  partsOut,
} from './score.js';
import { ageHours, money, num, round } from './util.js';

const NET = '/onchain/networks/solana';

function megafilterPath(cfg) {
  const s = cfg.screening;
  return (
    `/onchain/pools/megafilter?networks=${cfg.api.network}` +
    `&reserve_in_usd_min=${s.reserve_in_usd_min}` +
    `&h24_volume_usd_min=${s.h24_volume_usd_min}` +
    `&pool_created_hour_min=${s.pool_created_hour_min}` +
    `&tx_count_min=${s.tx_count_min}` +
    `&checks=${encodeURIComponent(s.checks)}` +
    `&sort=${encodeURIComponent(s.sort)}` +
    `&include=${encodeURIComponent(s.include)}` +
    `&page=1`
  );
}

/**
 * Estimated round-trip execution cost for a fixed notional, in bps:
 *   2 × assumed DEX fee + constant-product round-trip price impact.
 * `reserve_in_usd` from CoinGecko is two-sided TVL (R = R_a + R_b), so one side
 * is R/2. One-way impact on x·y=k is (2N)/(R+2N); a round trip (out and back)
 * is twice that: (4N)/(R+2N). Using 2N/(R+N) would measure one-way only.
 * This is an estimate from pool reserve, not a measured fill — the wallet
 * audit is what measures real fills.
 */
export function estimateRoundTripBps(reserveUsd, cfg) {
  const notional = num(cfg.screening.notional_usd, 1000);
  const fee = num(cfg.screening.assumed_fee_bps_per_side, 30);
  if (!(reserveUsd > 0)) return null;
  const impact = (4 * notional) / (reserveUsd + 2 * notional);
  return 2 * fee + impact * 10_000;
}

export async function screenPools(cg, cfg, { write = true, logPath } = {}) {
  const startedAt = new Date().toISOString();
  const body = await cg.get(megafilterPath(cfg), { ttlMs: TTL.megafilter });
  const pools = (body?.data || []).slice(0, cfg.screening.pool_limit);
  const includedById = new Map((body?.included || []).map((x) => [x.id, x.attributes]));

  const rows = [];
  for (const p of pools) {
    const a = p.attributes;
    const baseId = p.relationships?.base_token?.data?.id;
    const base = baseId ? includedById.get(baseId) : null;
    const baseAddress = base?.address || (baseId ? baseId.replace(/^solana_/, '') : null);
    const dex = p.relationships?.dex?.data?.id || null;

    const infoBody = baseAddress
      ? await cg.get(`${NET}/tokens/${baseAddress}/info`, { ttlMs: TTL.tokenInfo, allow404: true })
      : null;
    const info = infoBody?.data?.attributes || null;

    const holdersBody = baseAddress
      ? await cg.get(`${NET}/tokens/${baseAddress}/top_holders`, { ttlMs: TTL.topHolders, allow404: true })
      : null;
    const holderRows = holdersBody?.data?.attributes?.holders || [];
    const top10Rows = holderRows.slice(0, 10);
    // LP/vault addresses are not "holders" in the concentration sense: locked
    // liquidity sits in them by construction. Split them out so the top-10 gate
    // does not false-positive on a token whose liquidity is locked.
    const holderLabel = (r) => String(r?.label ?? r?.attributes?.label ?? '').toUpperCase();
    const lpRows = top10Rows.filter((r) => holderLabel(r) === 'LP');
    const top10FromHolders = top10Rows.reduce((s, r) => s + num(r.percentage), 0);
    const top10FromHoldersExLp = top10Rows
      .filter((r) => holderLabel(r) !== 'LP')
      .reduce((s, r) => s + num(r.percentage), 0);
    const top10FromInfo = num(info?.holders?.distribution_percentage?.top_10, NaN);
    const top10Pct = top10FromHolders > 0 ? top10FromHolders : top10FromInfo;
    const top10ExLpPct = top10FromHolders > 0 ? top10FromHoldersExLp : top10FromInfo;

    const tokenBody = baseAddress
      ? await cg.get(`${NET}/tokens/${baseAddress}?include=top_pools`, { ttlMs: TTL.tokenPools, allow404: true })
      : null;
    const tokenAttrs = tokenBody?.data?.attributes || null;
    const topPools = tokenBody?.data?.relationships?.top_pools?.data || [];

    const reserveUsd = num(a.reserve_in_usd);
    const vol24 = num(a.volume_usd?.h24);
    const tx24 = a.transactions?.h24 || {};
    const buySellRatio = num(tx24.sells) > 0 ? num(tx24.buys) / num(tx24.sells) : null;
    const age = ageHours(a.pool_created_at);
    const gtScore = Number.isFinite(num(info?.gt_score, NaN)) ? num(info.gt_score) : null;
    const estCostBps = estimateRoundTripBps(reserveUsd, cfg);

    const safety = scoreSafety({
      gtScore: gtScore ?? NaN,
      top10Pct: top10ExLpPct,
      mintAuthority: info?.mint_authority,
      freezeAuthority: info?.freeze_authority,
    });
    const liquidity = scoreLiquidity(reserveUsd, cfg.scoring);
    const momentum = scoreMomentum({
      h1: num(a.price_change_percentage?.h1),
      h6: num(a.price_change_percentage?.h6),
      h24: num(a.price_change_percentage?.h24),
      buySellRatio,
    });
    const cost = estCostBps == null ? 0 : scoreCost(estCostBps, cfg.scoring);
    const parts = { safety, momentum, liquidity, cost };
    const score = weightedScore(parts, cfg.scoring.weights.pool);
    let decision = decide(score, cfg);

    const gates = [];
    if (Number.isFinite(top10ExLpPct) && top10ExLpPct > cfg.gates.top10_max_pct) {
      gates.push(`top-10 holders ${top10ExLpPct.toFixed(1)}%${lpRows.length ? ' (ex-LP)' : ''} > ${cfg.gates.top10_max_pct}%`);
    }
    if (String(info?.mint_authority).toLowerCase() === 'yes') gates.push('mint authority enabled');
    if (String(info?.freeze_authority).toLowerCase() === 'yes') gates.push('freeze authority enabled');
    if (reserveUsd < cfg.gates.min_reserve_usd) gates.push(`reserve $${reserveUsd.toFixed(0)} < $${cfg.gates.min_reserve_usd}`);
    if (Number.isFinite(age) && age < cfg.gates.min_pool_age_hours) gates.push(`pool age ${age.toFixed(1)}h < ${cfg.gates.min_pool_age_hours}h`);
    if (gtScore != null && gtScore < cfg.gates.min_gt_score) gates.push(`GT score ${gtScore.toFixed(1)} < ${cfg.gates.min_gt_score}`);
    if (estCostBps != null && estCostBps > cfg.gates.max_roundtrip_cost_bps) gates.push(`est. round trip ${estCostBps.toFixed(0)} bps > ${cfg.gates.max_roundtrip_cost_bps} bps`);
    if (gates.length) decision = 'AVOID';

    const reasons = [];
    reasons.push(
      `GT score ${gtScore == null ? 'n/a' : gtScore.toFixed(1)} (min ${cfg.gates.min_gt_score})${info?.gt_verified ? '; token verified' : ''}`,
    );
    reasons.push(
      Number.isFinite(top10Pct)
        ? `Top-10 holders ${top10Pct.toFixed(2)}% of supply${lpRows.length ? `; ${top10ExLpPct.toFixed(2)}% excluding ${lpRows.length} LP/vault address${lpRows.length > 1 ? 'es' : ''}` : ''} (gate ${cfg.gates.top10_max_pct}%)`
        : 'Top-10 holder concentration unavailable',
    );
    reasons.push(
      `Mint authority ${info?.mint_authority ?? 'unknown'}, freeze authority ${info?.freeze_authority ?? 'unknown'}`,
    );
    reasons.push(
      `Pool reserve ${money(reserveUsd, 0)}; token-wide reserve ${money(num(tokenAttrs?.total_reserve_in_usd), 0)} across ${Math.max(1, topPools.length)} top pools`,
    );
    reasons.push(
      `24h volume ${money(vol24, 0)}; ${num(tx24.buys).toLocaleString('en-US')} buys vs ${num(tx24.sells).toLocaleString('en-US')} sells in 24h`,
    );
    const ageLabel = !Number.isFinite(age) ? '?' : age >= 48 ? `${(age / 24).toFixed(1)} days` : `${age.toFixed(1)}h`;
    reasons.push(`Pool age ${ageLabel}; created ${a.pool_created_at}`);
    if (estCostBps != null) {
      reasons.push(
        `Est. round-trip cost on ${money(cfg.screening.notional_usd, 0)}: ${estCostBps.toFixed(0)} bps (2 × ${cfg.screening.assumed_fee_bps_per_side} bps assumed fee + ${((estCostBps - 2 * cfg.screening.assumed_fee_bps_per_side)).toFixed(0)} bps price impact)`,
      );
    }
    reasons.push(
      `6h ${num(a.price_change_percentage?.h6) >= 0 ? '+' : ''}${num(a.price_change_percentage?.h6).toFixed(1)}%, 24h ${num(a.price_change_percentage?.h24) >= 0 ? '+' : ''}${num(a.price_change_percentage?.h24).toFixed(1)}%`,
    );

    const entry = {
      at: new Date().toISOString(),
      subject: base?.symbol || a.name,
      kind: 'pool',
      pool: a.address,
      decision,
      score: round(score, 1),
      parts: partsOut(parts),
      rule: ruleString(cfg),
      gates,
      reasons,
    };
    if (write && logPath) appendDecision(logPath, entry);

    rows.push({
      ...entry,
      name: a.name,
      dex,
      baseToken: baseAddress,
      baseSymbol: base?.symbol || null,
      baseName: base?.name || null,
      priceUsd: num(a.base_token_price_usd),
      reserveUsd: round(reserveUsd, 2),
      volume24hUsd: round(vol24, 2),
      volume6hUsd: round(num(a.volume_usd?.h6), 2),
      change6h: round(num(a.price_change_percentage?.h6), 2),
      change24h: round(num(a.price_change_percentage?.h24), 2),
      buys24h: num(tx24.buys),
      sells24h: num(tx24.sells),
      poolAgeHours: Number.isFinite(age) ? round(age, 1) : null,
      createdAt: a.pool_created_at,
      gtScore: gtScore == null ? null : round(gtScore, 1),
      top10Pct: Number.isFinite(top10Pct) ? round(top10Pct, 2) : null,
      top10ExLpPct: Number.isFinite(top10ExLpPct) ? round(top10ExLpPct, 2) : null,
      top10LpPct: Number.isFinite(top10Pct) && Number.isFinite(top10ExLpPct) ? round(top10Pct - top10ExLpPct, 2) : null,
      mintAuthority: info?.mint_authority ?? null,
      freezeAuthority: info?.freeze_authority ?? null,
      tokenReserveUsd: round(num(tokenAttrs?.total_reserve_in_usd), 2),
      estimatedRoundTripBps: estCostBps == null ? null : round(estCostBps, 1),
      gates,
      estimate: true,
    });
  }

  // Verdict tier first (BUY < WATCH < AVOID), then score descending, so an
  // AVOID can never sit above a BUY just because its raw score is higher.
  const RANK = { BUY: 0, WATCH: 1, AVOID: 2 };
  rows.sort((a, b) => (RANK[a.decision] - RANK[b.decision]) || (b.score - a.score));
  return {
    at: startedAt,
    durationMs: Date.now() - Date.parse(startedAt),
    filters: cfg.screening,
    weights: cfg.scoring.weights.pool,
    count: rows.length,
    rows,
    apiStats: { ...cg.stats },
  };
}
