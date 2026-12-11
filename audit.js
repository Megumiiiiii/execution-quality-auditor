#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cg } from './lib/cg.js';
import { auditWallet } from './lib/audit.js';
import { screenPools } from './lib/screen.js';
import { alertTelegram } from './lib/log.js';
import { bps, pct, usd, usdExact } from './lib/util.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

function loadDotEnv() {
  const f = path.join(ROOT, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    if (process.env[m[1]] != null) continue;
    process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

function parseArgs(argv) {
  const args = { mode: null, wallet: null, interval: '15m' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--once') args.mode = args.mode === 'screen' ? 'all' : 'once';
    else if (a === '--screen') args.mode = args.mode === 'once' ? 'all' : 'screen';
    else if (a === '--all') args.mode = 'all';
    else if (a === '--loop') args.mode = 'loop';
    else if (a === '--wallet') args.wallet = argv[++i];
    else if (a === '--interval') args.interval = argv[++i];
    else if (a === '--help' || a === '-h') args.mode = 'help';
  }
  return args;
}

export function parseInterval(s) {
  const m = String(s).trim().match(/^(\d+)(s|m|h)?$/i);
  if (!m) throw new Error(`Invalid interval "${s}" (use 30s, 15m, 1h)`);
  const n = Number(m[1]);
  const unit = (m[2] || 'm').toLowerCase();
  return n * (unit === 's' ? 1000 : unit === 'h' ? 3_600_000 : 60_000);
}

function makeCg(cfg) {
  const apiKey = process.env.COINGECKO_API_KEY;
  if (!apiKey) {
    console.error('Missing COINGECKO_API_KEY. Copy .env.example to .env and set it, or run: node --env-file=.env audit.js ...');
    process.exit(2);
  }
  return new Cg({
    baseUrl: cfg.api.base_url,
    apiKey,
    cacheDir: path.join(ROOT, 'data', 'cache'),
    logDir: path.join(ROOT, 'logs'),
    minIntervalMs: cfg.api.min_interval_ms,
    timeoutMs: cfg.api.timeout_ms,
  });
}

function saveJson(name, obj) {
  const f = path.join(ROOT, 'data', name);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(obj, null, 2));
  return f;
}

function printAudit(r) {
  const d = r.decision;
  console.log('');
  console.log(`EXECUTION QUALITY AUDIT — ${r.wallet}`);
  console.log('─'.repeat(72));
  console.log(`Portfolio value      ${usdExact(r.balances.totalValueUsd)} across ${r.balances.holdings} tokens`);
  console.log(`Fills measured       ${r.summary.fills} of ${r.trades.fetched} (${r.trades.coveragePct}% coverage)`);
  console.log(`Swapped volume       ${usdExact(r.trades.volumeUsd)}`);
  console.log(`Net hidden cost      ${usdExact(r.summary.hiddenCostUsd)}  (${bps(r.summary.weightedBps)} of volume)`);
  console.log(
    `Per-fill average     ${bps(r.summary.simpleAvgBps)} simple vs ${bps(r.summary.weightedBps)} weighted; largest fill ${r.summary.maxFillSharePct}% of volume${r.summary.maxFillSharePct > 30 ? '  ⚠ concentration' : ''}`,
  );
  console.log(`Abs. deviation       ${usdExact(r.summary.absoluteDeviationUsd)}`);
  console.log(`Fills above ref      ${r.summary.costlySharePct}%   median |gap| ${bps(r.summary.medianAbsBps)}`);
  console.log('');
  console.log(`VERDICT  ${d.decision}  ·  score ${d.score}`);
  console.log(`parts    safety ${d.parts.safety} · cost ${d.parts.cost} · liquidity ${d.parts.liquidity} · momentum ${d.parts.momentum}`);
  for (const reason of d.reasons) console.log(`  • ${reason}`);
  console.log('');
  console.log('Fills (newest first)');
  for (const f of r.fills.slice(0, 12)) {
    console.log(
      `  ${f.at}  ${f.side.toUpperCase().padEnd(4)} ${String(f.symbol).padEnd(8)} ${usd(f.volumeUsd).padStart(9)}  gap ${bps(f.gapBps).padStart(10)}  cost ${usd(f.costUsd).padStart(10)}  ${f.dex}`,
    );
  }
  if (r.fills.length > 12) console.log(`  … ${r.fills.length - 12} more fills in data/last-audit.json`);
  console.log('');
}

function printScreen(s) {
  console.log('');
  console.log(`POOL SCREENING — ${s.count} pools · filters: reserve ≥ $${s.filters.reserve_in_usd_min}, 24h vol ≥ $${s.filters.h24_volume_usd_min}, age ≥ ${s.filters.pool_created_hour_min}h, tx ≥ ${s.filters.tx_count_min}, ${s.filters.checks}`);
  console.log('─'.repeat(96));
  console.log(`  ${'DECISION'.padEnd(9)} ${'SCORE'.padStart(5)}  ${'PAIR'.padEnd(24)} ${'RESERVE'.padStart(10)} ${'24H VOL'.padStart(10)} ${'6H'.padStart(8)} ${'GT'.padStart(5)} ${'TOP10'.padStart(7)} ${'EX-LP'.padStart(7)} ${'COST'.padStart(7)}`);
  for (const r of s.rows) {
    console.log(
      `  ${r.decision.padEnd(9)} ${String(r.score).padStart(5)}  ${String(r.name).slice(0, 24).padEnd(24)} ${usd(r.reserveUsd).padStart(10)} ${usd(r.volume24hUsd).padStart(10)} ${pct(r.change6h).padStart(8)} ${String(r.gtScore ?? '—').padStart(5)} ${(r.top10Pct == null ? '—' : `${r.top10Pct}%`).padStart(7)} ${(r.top10ExLpPct == null ? '—' : `${r.top10ExLpPct}%`).padStart(7)} ${(r.estimatedRoundTripBps == null ? '—' : `${r.estimatedRoundTripBps.toFixed(0)}bp`).padStart(7)}`,
    );
  }
  console.log('');
  console.log(`Decision log: ${path.join(ROOT, 'decisions.jsonl')}`);
  console.log('');
}

async function runScreen(cg, cfg) {
  const logPath = path.join(ROOT, 'decisions.jsonl');
  const result = await screenPools(cg, cfg, { write: true, logPath });
  saveJson('last-screen.json', result);
  printScreen(result);
  const buys = result.rows.filter((r) => r.decision === 'BUY');
  for (const b of buys) {
    const sent = await alertTelegram(
      `<b>BUY ${b.subject}</b> score ${b.score}\n${b.name} · reserve ${usd(b.reserveUsd)} · 24h vol ${usd(b.volume24hUsd)}\n${b.reasons.slice(-2).join('\n')}`,
      cfg,
    );
    if (sent) console.log(`Telegram alert sent for ${b.subject}`);
  }
  return result;
}

async function main() {
  loadDotEnv();
  const args = parseArgs(process.argv.slice(2));
  const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));

  if (!args.mode || args.mode === 'help') {
    console.log(`Execution Quality Auditor

Usage:
  node audit.js --once --wallet <SOLANA_ADDRESS>   audit one wallet now
  node audit.js --screen                           run one pool screening pass
  node audit.js --all --wallet <ADDRESS>           both, one pass
  node audit.js --loop --interval 15m              screen pools repeatedly
  node audit.js --once                             audit config.demo_wallet

Env:
  COINGECKO_API_KEY (required)
  TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID (optional alerts)`);
    return;
  }

  const cg = makeCg(cfg);
  const logPath = path.join(ROOT, 'decisions.jsonl');

  if (args.mode === 'once' || args.mode === 'all') {
    const wallet = args.wallet || cfg.demo_wallet;
    const result = await auditWallet(cg, cfg, wallet, { write: true, logPath });
    const f = saveJson('last-audit.json', result);
    printAudit(result);
    console.log(`Saved ${f}`);
    console.log(`API calls ${result.apiStats.calls} · cache hits ${result.apiStats.cacheHits}`);
    if (result.decision.decision === 'AVOID') {
      await alertTelegram(`<b>AVOID ${wallet}</b> score ${result.decision.score}\n${result.decision.reasons[1] || ''}`, cfg);
    }
  }

  if (args.mode === 'screen' || args.mode === 'all') {
    const result = await runScreen(cg, cfg);
    console.log(`API calls ${result.apiStats.calls} · cache hits ${result.apiStats.cacheHits}`);
  }

  if (args.mode === 'loop') {
    const every = parseInterval(args.interval);
    console.log(`Loop mode: screening every ${args.interval} (${every} ms). Ctrl+C to stop.`);
    let stop = false;
    let sleepTimer = null;
    let sleepResolve = null;
    const onSignal = () => {
      if (stop) return;
      stop = true;
      console.log('\nStopping after current pass…');
      if (sleepTimer) {
        clearTimeout(sleepTimer);
        sleepTimer = null;
      }
      if (sleepResolve) {
        const resolve = sleepResolve;
        sleepResolve = null;
        resolve();
      }
    };
    process.on('SIGINT', onSignal);
    process.on('SIGTERM', onSignal);
    while (!stop) {
      const started = Date.now();
      try {
        await runScreen(cg, cfg);
      } catch (err) {
        console.error(`Pass failed: ${err.message}`);
      }
      if (stop) break;
      const wait = Math.max(1000, every - (Date.now() - started));
      console.log(`Next pass in ${Math.round(wait / 1000)}s`);
      // Interruptible sleep: SIGINT clears the timer and resolves immediately.
      await new Promise((resolve) => {
        sleepResolve = resolve;
        sleepTimer = setTimeout(() => {
          sleepTimer = null;
          sleepResolve = null;
          resolve();
        }, wait);
      });
    }
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
}

main().catch((err) => {
  console.error(`Fatal: ${err.message}`);
  process.exitCode = 1;
});
