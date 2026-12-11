import { TTL } from './cg.js';
import { appendDecision } from './log.js';
import {
  scoreCost,
  scoreSafety,
  scoreMomentum,
  weightedScore,
  decide,
  ruleString,
  partsOut,
} from './score.js';
import { clamp, lastAtOrBefore, money, num, round } from './util.js';

const NET = '/onchain/networks/solana';

function minuteStart(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000 / 60) * 60;
}

/**
 * Fetch 1-minute USD candles for a pool, paginating backwards until the oldest
 * trade timestamp is covered (max pages from config).
 */
export async function fetchCandles(cg, cfg, pool, oldestTs) {
  const { ohlcv_limit: limit, max_ohlcv_pages: maxPages } = cfg.audit;
  const byTs = new Map();
  let before = null;
  let meta = null;
  for (let page = 0; page < maxPages; page += 1) {
    const q = `?aggregate=1&limit=${limit}&currency=usd${before ? `&before_timestamp=${before}` : ''}`;
    const body = await cg.get(`${NET}/pools/${pool}/ohlcv/minute${q}`, { ttlMs: TTL.ohlcv, allow404: true });
    if (!body) break;
    const attrs = body?.data?.attributes || {};
    if (!meta && body?.meta) meta = body.meta;
    const list = attrs.ohlcv_list || [];
    if (!list.length) break;
    for (const row of list) {
      const [ts, o, h, l, c, v] = row;
      byTs.set(ts, { ts, o: num(o), h: num(h), l: num(l), c: num(c), v: num(v) });
    }
    const oldest = Math.min(...list.map((r) => r[0]));
    if (oldest <= oldestTs) break;
    before = oldest;
  }
  return { candles: [...byTs.values()].sort((a, b) => a.ts - b.ts), meta };
}

/**
 * Measure the execution gap of every wallet fill against the pool's own
 * 1-minute reference price. Positive gap = paid above the reference (a cost).
 */
export async function auditWallet(cg, cfg, wallet, { write = true, logPath } = {}) {
  const startedAt = new Date().toISOString();
  const balancesBody = await cg.get(`/onchain/wallets/${wallet}/balances?networks=solana`, {
    ttlMs: TTL.balances,
    allow404: true,
  });
  const balAttrs = balancesBody?.data?.attributes || null;
  const balances = Array.isArray(balAttrs?.balances) ? balAttrs.balances : [];

  const tradesBody = await cg.get(`${NET}/wallets/${wallet}/trades`, {
    ttlMs: TTL.walletTrades,
    allow404: true,
  });
  const rawTrades = Array.isArray(tradesBody?.data) ? tradesBody.data : [];
  const trades = rawTrades.slice(0, cfg.audit.max_trades);
  const nextCursor = tradesBody?.meta?.next_cursor || null;

  const byPool = new Map();
  for (const t of trades) {
    const a = t.attributes;
    if (!a?.pool_address) continue;
    if (!byPool.has(a.pool_address)) byPool.set(a.pool_address, []);
    byPool.get(a.pool_address).push(a);
  }

  const poolData = new Map();
  for (const [pool, list] of byPool) {
    const oldest = Math.min(...list.map((a) => minuteStart(a.block_timestamp) || Infinity));
    if (!Number.isFinite(oldest)) continue;
    const { candles, meta } = await fetchCandles(cg, cfg, pool, oldest);
    poolData.set(pool, {
      candles,
      base: meta?.base ? { address: meta.base.address, symbol: meta.base.symbol } : null,
      quote: meta?.quote ? { address: meta.quote.address, symbol: meta.quote.symbol } : null,
    });
  }

  const minTradeUsd = num(cfg.audit.min_trade_usd, 1);
  const maxRefAge = num(cfg.audit.max_ref_age_seconds, 300);
  const fills = [];
  const skips = { anomalous: 0, dust: 0, noReference: 0, otherLeg: 0, noPool: 0 };

  for (const t of trades) {
    const a = t.attributes;
    if (!a) continue;
    const pd = poolData.get(a.pool_address);
    if (!pd) {
      skips.noPool += 1;
      continue;
    }
    if (a.is_anomalous) {
      skips.anomalous += 1;
      continue;
    }
    const volumeUsd = num(a.volume_in_usd);
    if (!(volumeUsd >= minTradeUsd)) {
      skips.dust += 1;
      continue;
    }
    const base = pd.base;
    if (!base) {
      skips.noReference += 1;
      continue;
    }

    let side;
    let execPrice;
    let amount;
    if (a.to_token_address === base.address) {
      side = 'buy';
      execPrice = num(a.price_to_in_usd);
      amount = num(a.to_token_amount);
    } else if (a.from_token_address === base.address) {
      side = 'sell';
      execPrice = num(a.price_from_in_usd);
      amount = num(a.from_token_amount);
    } else {
      skips.otherLeg += 1;
      continue;
    }

    const ts = minuteStart(a.block_timestamp);
    const prev = ts == null ? null : lastAtOrBefore(pd.candles, ts - 60);
    const prev5 = ts == null ? null : lastAtOrBefore(pd.candles, ts - 300);
    if (!prev || ts - prev.ts > maxRefAge || !(execPrice > 0) || !(amount > 0)) {
      skips.noReference += 1;
      continue;
    }
    const refPrice = prev.c;
    const gap = side === 'buy' ? execPrice / refPrice - 1 : 1 - execPrice / refPrice;
    const costUsd = gap * volumeUsd;
    const ref5 = prev5 && prev5.c > 0 && ts - prev5.ts <= 900 ? prev5.c : null;
    const gap5 = ref5 ? (side === 'buy' ? execPrice / ref5 - 1 : 1 - execPrice / ref5) : null;

    fills.push({
      at: a.block_timestamp,
      pool: a.pool_address,
      dex: a.pool_dex,
      side,
      symbol: base.symbol,
      tokenAddress: base.address,
      amount: round(amount, 6),
      volumeUsd: round(volumeUsd, 2),
      execPriceUsd: execPrice,
      refPriceUsd: refPrice,
      refAt: new Date(prev.ts * 1000).toISOString(),
      gapBps: round(gap * 10_000, 2),
      costUsd: round(costUsd, 4),
      gap5mBps: gap5 == null ? null : round(gap5 * 10_000, 2),
      txHash: a.tx_hash,
    });
  }

  const audited = fills.length;
  const volumeUsd = fills.reduce((s, f) => s + f.volumeUsd, 0);
  const hiddenCostUsd = fills.reduce((s, f) => s + f.costUsd, 0);
  const absoluteDeviationUsd = fills.reduce((s, f) => s + Math.abs(f.costUsd), 0);
  const weightedBps = volumeUsd > 0 ? (hiddenCostUsd / volumeUsd) * 10_000 : 0;
  // A single huge fill can dominate the dollar-weighted headline. Report the
  // unweighted per-fill average and the largest fill's share of volume so the
  // two views can never disagree silently.
  const simpleAvgBps = audited > 0 ? fills.reduce((s, f) => s + f.gapBps, 0) / audited : 0;
  const maxFill = fills.reduce((m, f) => (!m || f.volumeUsd > m.volumeUsd ? f : m), null);
  const maxFillSharePct = maxFill && volumeUsd > 0 ? (maxFill.volumeUsd / volumeUsd) * 100 : 0;
  const absBps = fills.map((f) => Math.abs(f.gapBps)).sort((a, b) => a - b);
  const medianAbsBps = absBps.length ? absBps[Math.floor(absBps.length / 2)] : 0;
  const costlyFills = fills.filter((f) => f.gapBps > 0).length;
  const altFills = fills.filter((f) => Number.isFinite(f.gap5mBps));
  const altVolume = altFills.reduce((s, f) => s + f.volumeUsd, 0);
  const altCost = altFills.reduce((s, f) => s + (f.gap5mBps / 10_000) * f.volumeUsd, 0);
  const weightedBpsAlt = altVolume > 0 ? (altCost / altVolume) * 10_000 : null;

  const poolMap = new Map();
  for (const f of fills) {
    const p = poolMap.get(f.pool) || { pool: f.pool, dex: f.dex, symbol: f.symbol, fills: 0, volumeUsd: 0, costUsd: 0 };
    p.fills += 1;
    p.volumeUsd += f.volumeUsd;
    p.costUsd += f.costUsd;
    poolMap.set(f.pool, p);
  }
  const poolStats = [...poolMap.values()]
    .map((p) => ({
      ...p,
      volumeUsd: round(p.volumeUsd, 2),
      costUsd: round(p.costUsd, 4),
      bps: p.volumeUsd > 0 ? round((p.costUsd / p.volumeUsd) * 10_000, 2) : 0,
    }))
    .sort((a, b) => b.costUsd - a.costUsd);

  // ---- portfolio risk on held tokens -------------------------------------
  const holdingsSorted = balances
    .filter((b) => num(b.value_usd) > 0)
    .sort((a, b) => num(b.value_usd) - num(a.value_usd));
  const topHoldings = holdingsSorted.slice(0, cfg.audit.max_holdings);
  const totalValueUsd = num(balAttrs?.total_value_usd) || holdingsSorted.reduce((s, b) => s + num(b.value_usd), 0);

  const holdingRisks = [];
  for (const h of topHoldings) {
    const addr = h.address;
    const infoBody = addr ? await cg.get(`${NET}/tokens/${addr}/info`, { ttlMs: TTL.tokenInfo, allow404: true }) : null;
    const info = infoBody?.data?.attributes || null;
    const holdersBody = addr
      ? await cg.get(`${NET}/tokens/${addr}/top_holders`, { ttlMs: TTL.topHolders, allow404: true })
      : null;
    const holderRows = holdersBody?.data?.attributes?.holders || [];
    const top10FromHolders = holderRows.slice(0, 10).reduce((s, r) => s + num(r.percentage), 0);
    const top10FromInfo = num(info?.holders?.distribution_percentage?.top_10, NaN);
    const top10Pct = Number.isFinite(top10FromHolders) && top10FromHolders > 0 ? top10FromHolders : top10FromInfo;
    const reserveUsd = num(h.total_reserve_in_usd, 0);
    const exemptCfg = cfg.wallet.safety_exempt || {};
    const exempt =
      (Array.isArray(exemptCfg.coingecko_coin_ids) && exemptCfg.coingecko_coin_ids.includes(h.coingecko_coin_id)) ||
      (Array.isArray(exemptCfg.symbols) && exemptCfg.symbols.includes(String(h.symbol).toUpperCase()));
    const safety = exempt
      ? 100
      : scoreSafety({
          gtScore: num(info?.gt_score, NaN),
          top10Pct,
          mintAuthority: info?.mint_authority,
          freezeAuthority: info?.freeze_authority,
        });
    const risky = exempt
      ? false
      : String(info?.mint_authority).toLowerCase() === 'yes' ||
        String(info?.freeze_authority).toLowerCase() === 'yes' ||
        (Number.isFinite(top10Pct) && top10Pct > cfg.gates.top10_max_pct);
    holdingRisks.push({
      address: addr,
      symbol: h.symbol,
      name: h.name,
      valueUsd: round(num(h.value_usd), 2),
      sharePct: totalValueUsd > 0 ? round((num(h.value_usd) / totalValueUsd) * 100, 2) : null,
      gtScore: Number.isFinite(num(info?.gt_score, NaN)) ? round(num(info.gt_score), 1) : null,
      top10Pct: Number.isFinite(top10Pct) ? round(top10Pct, 2) : null,
      mintAuthority: info?.mint_authority ?? null,
      freezeAuthority: info?.freeze_authority ?? null,
      reserveUsd: round(reserveUsd, 2),
      h24ChangePct: h.h24_price_change_percentage == null ? null : round(num(h.h24_price_change_percentage), 2),
      safety: round(safety, 1),
      risky,
      exempt,
      hasInfo: Boolean(info),
    });
  }

  const riskyValueUsd = holdingRisks.filter((h) => h.risky).reduce((s, h) => s + h.valueUsd, 0);
  const riskyShare = totalValueUsd > 0 ? riskyValueUsd / totalValueUsd : 0;
  const illiquidValueUsd = holdingRisks
    .filter((h) => !(h.reserveUsd >= cfg.gates.min_reserve_usd))
    .reduce((s, h) => s + h.valueUsd, 0);
  const illiquidShare = totalValueUsd > 0 ? illiquidValueUsd / totalValueUsd : 0;

  const safetyParts = holdingRisks.length
    ? holdingRisks.reduce((s, h) => s + h.safety * (h.valueUsd || 0), 0) / Math.max(1, holdingRisks.reduce((s, h) => s + h.valueUsd, 0))
    : 50;
  const momentumVals = holdingRisks.filter((h) => Number.isFinite(h.h24ChangePct));
  const weightedH24 = momentumVals.length
    ? momentumVals.reduce((s, h) => s + h.h24ChangePct * (h.valueUsd || 0), 0) /
      Math.max(1, momentumVals.reduce((s, h) => s + h.valueUsd, 0))
    : 0;

  const parts = {
    safety: clamp(Number.isFinite(safetyParts) ? safetyParts : 50),
    cost: audited > 0 ? scoreCost(Math.max(0, weightedBps), cfg.scoring) : 50,
    liquidity: clamp(100 * (1 - illiquidShare)),
    momentum: scoreMomentum({ h6: 0, h24: weightedH24 }),
  };
  const score = weightedScore(parts, cfg.scoring.weights.wallet);
  let decision = decide(score, cfg);

  const reasons = [];
  if (audited > 0) {
    reasons.push(
      `${audited} of ${trades.length} recent fills measured against their pool's 1-minute reference; ${money(volumeUsd)} of swapped volume`,
    );
    reasons.push(
      `Net execution gap ${hiddenCostUsd >= 0 ? '+' : ''}${money(hiddenCostUsd)} (${weightedBps.toFixed(1)} bps of volume); ${((costlyFills / audited) * 100).toFixed(0)}% of fills paid above reference, median |gap| ${medianAbsBps.toFixed(1)} bps`,
    );
    reasons.push(
      `Per-fill simple average ${simpleAvgBps.toFixed(2)} bps vs ${weightedBps.toFixed(1)} bps volume-weighted; largest fill ${maxFillSharePct.toFixed(1)}% of volume`,
    );
    if (maxFillSharePct > 30 && maxFill) {
      reasons.push(
        `Concentration warning: one ${maxFill.side} ${maxFill.symbol} fill of ${money(maxFill.volumeUsd)} is ${maxFillSharePct.toFixed(1)}% of volume (${maxFill.gapBps.toFixed(2)} bps) — the weighted headline is dominated by it, read the simple average alongside`,
      );
    }
    const worst = fills.slice().sort((a, b) => b.costUsd - a.costUsd)[0];
    if (worst && worst.costUsd > 0) {
      reasons.push(
        `Largest single cost: ${worst.side} ${worst.symbol} on ${worst.dex} at $${worst.execPriceUsd.toPrecision(6)} vs reference $${worst.refPriceUsd.toPrecision(6)} (${worst.gapBps.toFixed(1)} bps, ${money(worst.costUsd)} on ${money(worst.volumeUsd)})`,
      );
    }
    if (poolStats.length > 1) {
      const p = poolStats[0];
      reasons.push(`Costliest venue: ${p.dex} ${p.symbol} pool — ${p.fills} fills, ${money(p.costUsd)} gap (${p.bps.toFixed(1)} bps)`);
    }
  } else {
    reasons.push('No trade in the last 100 wallet fills could be priced against a pool reference (window, dust filter, or missing candles)');
  }
  const gates = [];
  if (Number.isFinite(weightedBps) && audited > 0 && weightedBps > cfg.wallet.avoid_cost_bps) {
    decision = 'AVOID';
    gates.push(`weighted cost ${weightedBps.toFixed(1)} bps > ${cfg.wallet.avoid_cost_bps} bps avoid line`);
    reasons.push(`Weighted cost ${weightedBps.toFixed(1)} bps is above the ${cfg.wallet.avoid_cost_bps} bps avoid line`);
  }
  if (holdingRisks.length) {
    const top = holdingRisks[0];
    const conc = Number.isFinite(top.top10Pct) ? `top-10 holders ${top.top10Pct}%` : 'top-10 holder data unavailable';
    reasons.push(
      `Largest holding ${top.symbol} is ${top.sharePct}% of portfolio value (${money(top.valueUsd)}); ${conc}`,
    );
  }
  const exemptHeld = holdingRisks.filter((x) => x.exempt);
  if (exemptHeld.length) {
    reasons.push(
      `Authority gate exempted for ${exemptHeld.map((x) => x.symbol).join(', ')} (stablecoin/wrapped asset with protocol-controlled keys)`,
    );
  }
  for (const h of holdingRisks.filter((x) => x.risky).slice(0, 3)) {
    const bits = [];
    if (String(h.mintAuthority).toLowerCase() === 'yes') bits.push('mint authority enabled');
    if (String(h.freezeAuthority).toLowerCase() === 'yes') bits.push('freeze authority enabled');
    if (Number.isFinite(h.top10Pct) && h.top10Pct > cfg.gates.top10_max_pct) bits.push(`top-10 ${h.top10Pct}% > ${cfg.gates.top10_max_pct}%`);
    reasons.push(`${h.symbol} (${h.sharePct}% of value): ${bits.join(', ')}`);
  }
  if (riskyShare > cfg.wallet.avoid_risky_value_share) {
    decision = 'AVOID';
    gates.push(`${(riskyShare * 100).toFixed(1)}% of value in tokens failing a safety gate > ${(cfg.wallet.avoid_risky_value_share * 100).toFixed(0)}% limit`);
    reasons.push(`${(riskyShare * 100).toFixed(1)}% of portfolio value sits in tokens that fail a safety gate (limit ${(cfg.wallet.avoid_risky_value_share * 100).toFixed(0)}%)`);
  }
  if (illiquidShare > 0) {
    reasons.push(`${(illiquidShare * 100).toFixed(1)}% of portfolio value is in tokens whose top pool reserve is below $${Number(cfg.gates.min_reserve_usd).toLocaleString('en-US')}`);
  }

  const decisionEntry = {
    at: new Date().toISOString(),
    subject: wallet,
    kind: 'wallet',
    pool: null,
    decision,
    score: round(score, 1),
    parts: partsOut(parts),
    rule: ruleString(cfg),
    gates,
    reasons,
  };
  if (write && logPath) appendDecision(logPath, decisionEntry);

  return {
    wallet,
    at: startedAt,
    weights: cfg.scoring.weights.wallet,
    durationMs: Date.now() - Date.parse(startedAt),
    balances: {
      totalValueUsd: round(totalValueUsd, 2),
      holdings: num(balAttrs?.total_holdings, balances.length),
      top: holdingRisks,
      riskyValueUsd: round(riskyValueUsd, 2),
      riskySharePct: round(riskyShare * 100, 2),
    },
    trades: {
      fetched: trades.length,
      audited,
      volumeUsd: round(volumeUsd, 2),
      nextCursor: Boolean(nextCursor),
      skipped: skips,
      coveragePct: trades.length ? round((audited / trades.length) * 100, 1) : 0,
    },
    summary: {
      hiddenCostUsd: round(hiddenCostUsd, 2),
      absoluteDeviationUsd: round(absoluteDeviationUsd, 2),
      weightedBps: round(weightedBps, 1),
      simpleAvgBps: round(simpleAvgBps, 2),
      maxFillSharePct: round(maxFillSharePct, 1),
      maxFillVolumeUsd: maxFill ? round(maxFill.volumeUsd, 2) : null,
      weightedBps5m: weightedBpsAlt == null ? null : round(weightedBpsAlt, 1),
      fills5m: altFills.length,
      medianAbsBps: round(medianAbsBps, 1),
      costlySharePct: audited ? round((costlyFills / audited) * 100, 1) : 0,
      fills: audited,
    },
    fills: fills.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    pools: poolStats,
    decision: decisionEntry,
    apiStats: { ...cg.stats },
  };
}
