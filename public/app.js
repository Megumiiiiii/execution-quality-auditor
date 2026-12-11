const $ = (sel, root = document) => root.querySelector(sel);
const walletInput = $('#wallet');
const auditBtn = $('#auditBtn');
const screenBtn = $('#screenBtn');

const state = { fillsExpanded: false, audit: null };

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function usd(v, d = 2) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(2)}M`;
  if (a >= 10_000) return `${sign}$${(a / 1_000).toFixed(1)}k`;
  if (a > 0 && a < 0.01) return `${sign}$${a.toFixed(6)}`;
  return `${sign}$${a.toFixed(d)}`;
}

function usdFull(v, d = 2) {
  if (!Number.isFinite(v)) return '—';
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

function bps(v, d = 1) {
  if (!Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${v.toFixed(d)} bps`;
}

function pct(v, d = 1) {
  if (!Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${v.toFixed(d)}%`;
}

function when(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  return new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(t));
}

function short(a, n = 5) {
  return a ? `${a.slice(0, n)}…${a.slice(-n)}` : '—';
}

function pill(decision) {
  return `<span class="pill ${esc(decision)}">${esc(decision)}</span>`;
}

function partsBlock(parts) {
  const rows = [
    ['Safety', parts.safety],
    ['Cost', parts.cost],
    ['Liquidity', parts.liquidity],
    ['Momentum', parts.momentum],
  ];
  return `<div class="parts">${rows
    .map(
      ([label, v]) => `
      <div>
        <div class="part-label"><span>${label}</span><span>${Number.isFinite(v) ? v.toFixed(0) : '—'}</span></div>
        <div class="bar"><span style="width:${Number.isFinite(v) ? Math.max(2, Math.min(100, v)) : 0}%"></span></div>
      </div>`,
    )
    .join('')}</div>`;
}

function verdictCard(entry, subtitle, weights) {
  const gate = (entry.gates || []).length
    ? `<p class="gate" style="margin:16px 0 0">Gate failed — ${esc(entry.gates.join('; '))}</p>`
    : '';
  const reasons = (entry.reasons || []).map((r) => `<li>${esc(r)}</li>`).join('');
  return `
    <div class="verdict-top">
      <span class="dot ${esc(entry.decision)}"></span>
      <span class="verdict-word ${esc(entry.decision)}">${esc(entry.decision)}</span>
      <span class="verdict-score">score ${entry.score ?? '—'} / 100</span>
      <span class="verdict-subject">${esc(subtitle)}</span>
    </div>
    ${gate}
    ${partsBlock(entry.parts)}
    ${weights ? `<p class="method">Score = ${Object.entries(weights).map(([k, v]) => `${v}% ${k}`).join(' · ')} · BUY ≥ 70, WATCH ≥ 45, gates can force AVOID.</p>` : ''}
    <ul class="reasons">${reasons}</ul>`;
}

function renderAudit(data) {
  state.audit = data;
  state.fillsExpanded = false;
  const section = $('#auditSection');
  section.classList.remove('hidden');
  $('#verdictCard').innerHTML = verdictCard(
    data.decision,
    `${short(data.wallet, 4)} · ${when(data.at)} · ${data.summary.fills} fills`,
    data.weights,
  );

  const s = data.summary;
  $('#statGrid').innerHTML = `
    <div class="stat"><span class="k">Net hidden cost</span><span class="v">${usdFull(s.hiddenCostUsd)}</span><span class="n">${bps(s.weightedBps)} of swapped volume</span></div>
    <div class="stat"><span class="k">Swapped volume</span><span class="v">${usd(data.trades.volumeUsd, 0)}</span><span class="n">${data.trades.fetched} fills fetched</span></div>
    <div class="stat"><span class="k">Fills priced</span><span class="v">${s.fills}</span><span class="n">${data.trades.coveragePct}% coverage</span></div>
    <div class="stat"><span class="k">Median |gap|</span><span class="v">${Number.isFinite(s.medianAbsBps) ? s.medianAbsBps.toFixed(0) : '—'}<span style="font-size:13px;font-weight:500"> bps</span></span><span class="n">${s.costlySharePct}% of fills above reference</span></div>`;

  $('#coveragePill').textContent = `${s.fills}/${data.trades.fetched} priced`;
  $('#fillsMeta').textContent = `${when(data.at)} · newest first · click a row for the reference price`;

  renderFills(data);

  const note = [
    `Gap = fill price vs the pool's 1-minute close before the fill. Positive means the fill paid above that reference; the gap already contains pool fee, spread and price impact.`,
    Number.isFinite(s.weightedBps5m)
      ? `Reference sensitivity: a 5-minute reference gives ${bps(s.weightedBps5m)} on ${s.fills5m} fills (vs ${bps(s.weightedBps)} on 1-minute).`
      : '',
    `Dust trades under $1 and fills without a candle within 5 minutes are excluded (${data.trades.skipped.dust} dust, ${data.trades.skipped.noReference} without reference).`,
  ]
    .filter(Boolean)
    .join(' ');
  $('#methodNote').textContent = note;

  const holdings = (data.balances.top || [])
    .map((h) => {
      const chips = [];
      if (Number.isFinite(h.top10Pct)) chips.push(`<span class="chip ${h.top10Pct > 60 ? 'risk' : ''}">top-10 ${h.top10Pct}%</span>`);
      chips.push(`<span class="chip ${String(h.mintAuthority) === 'yes' ? 'risk' : ''}">mint ${h.mintAuthority ?? 'n/a'}</span>`);
      chips.push(`<span class="chip ${String(h.freezeAuthority) === 'yes' ? 'risk' : ''}">freeze ${h.freezeAuthority ?? 'n/a'}</span>`);
      if (h.gtScore != null) chips.push(`<span class="chip">GT ${h.gtScore}</span>`);
      if (h.exempt) chips.push('<span class="chip ok">authority exempt</span>');
      return `
        <details class="row">
          <summary>
            <div class="row-main">
              <div class="row-line1"><span class="pair">${esc(h.symbol)}</span>${h.risky ? '<span class="pill AVOID">risk</span>' : ''}</div>
              <div class="row-line2">${esc(h.name || '')}</div>
              <div class="chips">${chips.join('')}</div>
            </div>
            <div class="row-nums">
              <div class="rn"><span class="k">Share</span><span class="v">${h.sharePct ?? '—'}%</span></div>
              <div class="rn"><span class="k">Value</span><span class="v">${usd(h.valueUsd)}</span></div>
              <span class="chev"></span>
            </div>
          </summary>
          <div class="detail">
            <div class="d"><span>Token address</span><span>${esc(h.address)}</span></div>
            <div class="d"><span>Top pool reserve</span><span>${usd(h.reserveUsd)}</span></div>
            <div class="d"><span>24h price change</span><span>${h.h24ChangePct == null ? '—' : pct(h.h24ChangePct)}</span></div>
            <div class="d"><span>Safety score</span><span>${h.safety ?? '—'} / 100</span></div>
          </div>
        </details>`;
    })
    .join('');
  $('#holdingsList').innerHTML = holdings || '<p class="sub">No priced holdings returned for this wallet.</p>';
}

function renderFills(data) {
  const all = data.fills || [];
  const list = state.fillsExpanded ? all : all.slice(0, 20);
  const html = list
    .map(
      (f) => `
    <details class="row">
      <summary>
        <div class="row-main">
          <div class="row-line1">
            <span class="side ${esc(f.side)}">${esc(f.side.toUpperCase())}</span>
            <span class="pair">${esc(f.symbol)}</span>
            <span class="dex">${esc(f.dex || '')}</span>
          </div>
          <div class="row-line2">${when(f.at)} · ${usd(f.volumeUsd)} notional</div>
        </div>
        <div class="row-nums">
          <div class="rn hide-sm"><span class="k">Value</span><span class="v">${usd(f.volumeUsd)}</span></div>
          <div class="rn"><span class="k">Gap</span><span class="v">${bps(f.gapBps)}</span></div>
          <div class="rn"><span class="k">Cost</span><span class="v">${f.costUsd < 0 ? '-' : ''}${usd(Math.abs(f.costUsd))}</span></div>
          <span class="chev"></span>
        </div>
      </summary>
      <div class="detail">
        <div class="d"><span>Execution price</span><span>$${Number(f.execPriceUsd).toPrecision(6)}</span></div>
        <div class="d"><span>Reference close</span><span>$${Number(f.refPriceUsd).toPrecision(6)}</span></div>
        <div class="d"><span>Reference time</span><span>${when(f.refAt)}</span></div>
        <div class="d"><span>5m reference gap</span><span>${Number.isFinite(f.gap5mBps) ? bps(f.gap5mBps) : '—'}</span></div>
        <div class="d wide"><span>Pool</span><span>${esc(f.pool)}</span></div>
        <div class="d wide"><span>Transaction</span><span><a href="https://solscan.io/tx/${esc(f.txHash)}" target="_blank" rel="noopener">${short(f.txHash, 6)}</a></span></div>
      </div>
    </details>`,
    )
    .join('');
  $('#fillsList').innerHTML = html || '<p class="sub">No fills could be priced.</p>';
  let more = $('#moreFills');
  if (!more) {
    more = document.createElement('button');
    more.id = 'moreFills';
    more.type = 'button';
    more.className = 'ghost';
    more.style.marginTop = '14px';
    more.addEventListener('click', () => {
      state.fillsExpanded = !state.fillsExpanded;
      renderFills(state.audit);
    });
    $('#fillsList').after(more);
  }
  more.textContent = state.fillsExpanded ? 'Show fewer' : `Show all ${all.length} fills`;
  more.style.display = all.length > 20 ? '' : 'none';
}

function renderPools(data) {
  $('#screenSub').textContent = `${data.count} pools · reserve ≥ ${usd(data.filters.reserve_in_usd_min, 0)} · 24h volume ≥ ${usd(data.filters.h24_volume_usd_min, 0)} · age ≥ ${data.filters.pool_created_hour_min}h · checks: ${data.filters.checks}`;
  const html = data.rows
    .map((p) => {
      const chips = [
        `<span class="chip">reserve ${usd(p.reserveUsd)}</span>`,
        `<span class="chip">24h vol ${usd(p.volume24hUsd)}</span>`,
        `<span class="chip">6h ${pct(p.change6h)}</span>`,
        `<span class="chip">GT ${p.gtScore ?? '—'}</span>`,
        p.top10Pct != null ? `<span class="chip ${p.top10Pct > 60 ? 'risk' : ''}">top-10 ${p.top10Pct}%</span>` : '',
        p.top10ExLpPct != null && p.top10ExLpPct !== p.top10Pct
          ? `<span class="chip ${p.top10ExLpPct > 60 ? 'risk' : ''}">top-10 ex-LP ${p.top10ExLpPct}%</span>`
          : '',
        `<span class="chip">est. round trip ${p.estimatedRoundTripBps ?? '—'} bps</span>`,
        `<span class="chip">age ${p.poolAgeHours != null ? Math.round(p.poolAgeHours / 24) + 'd' : '—'}</span>`,
      ].join('');
      return `
      <details class="pool">
        <summary>
          <span class="dot ${esc(p.decision)}"></span>
          <div class="pool-title">
            <div class="name">${esc(p.name)} ${pill(p.decision)}</div>
            <div class="meta">${esc(p.dex || '')} · ${esc(p.baseSymbol || '')} · ${short(p.pool, 4)}</div>
            <div class="chips">${chips}</div>
          </div>
          <div class="pool-score"><div class="v">${p.score}</div><div class="k">score</div></div>
          <span class="chev"></span>
        </summary>
        ${p.gates.length ? `<p class="gate">Gate failed — ${esc(p.gates.join('; '))}</p>` : ''}
        ${partsBlock(p.parts)}
        <ul class="reasons">${p.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
        <p class="method" style="padding-bottom:16px">Pool: <a href="https://www.geckoterminal.com/solana/pools/${esc(p.pool)}" target="_blank" rel="noopener">${esc(p.pool)}</a></p>
      </details>`;
    })
    .join('');
  $('#poolsList').innerHTML = html || '<div class="notice">No pool passed the screening filters right now.</div>';
}

function renderLog(entries) {
  $('#logCount').textContent = `${entries.length} entries`;
  $('#logList').innerHTML = (entries || [])
    .map(
      (e) => `
    <details class="log-entry">
      <summary>
        <span class="dot ${esc(e.decision)}"></span>
        <div class="log-main">
          <div class="log-subject">${esc(e.subject)} ${e.kind === 'pool' ? '<span class="dex">pool</span>' : '<span class="dex">wallet</span>'}</div>
          <div class="log-meta">${when(e.at)} · safety ${e.parts?.safety ?? '—'} · cost ${e.parts?.cost ?? '—'} · liquidity ${e.parts?.liquidity ?? '—'} · momentum ${e.parts?.momentum ?? '—'}</div>
        </div>
        <span class="log-score">${e.score ?? '—'}</span>
        ${pill(e.decision)}
        <span class="chev"></span>
      </summary>
      <ul class="reasons" style="margin-bottom:14px">${(e.reasons || []).map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
      <p class="method" style="padding-bottom:14px">Rule: ${esc(e.rule || '')}${e.pool ? ` · pool ${esc(e.pool)}` : ''}</p>
    </details>`,
    )
    .join('') || '<div class="notice">No decisions yet. Audit a wallet or run the screening.</div>';
}

async function fetchJson(url) {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || body.error || `Request failed (${res.status})`);
  return body;
}

async function runAudit() {
  const wallet = walletInput.value.trim();
  if (!wallet) {
    walletInput.focus();
    return;
  }
  auditBtn.disabled = true;
  auditBtn.innerHTML = '<span class="spinner"></span>Pricing fills';
  try {
    const data = await fetchJson(`/api/audit?wallet=${encodeURIComponent(wallet)}&refresh=1`);
    renderAudit(data);
    const log = await fetchJson('/api/decisions?limit=40');
    renderLog(log.decisions);
    $('#auditSection').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    const hint = $('#walletHint');
    hint.textContent = err.message;
    hint.style.color = '#b42318';
  } finally {
    auditBtn.disabled = false;
    auditBtn.textContent = 'Audit wallet';
  }
}

async function runScreen() {
  screenBtn.disabled = true;
  screenBtn.innerHTML = '<span class="spinner" style="border-top-color:#111"></span>Scanning';
  try {
    const data = await fetchJson('/api/screen?refresh=1');
    renderPools(data);
    const log = await fetchJson('/api/decisions?limit=40');
    renderLog(log.decisions);
  } catch (err) {
    const note = $('#screenNote');
    note.classList.remove('hidden');
    note.textContent = err.message;
  } finally {
    screenBtn.disabled = false;
    screenBtn.textContent = 'Run screening';
  }
}

async function boot() {
  try {
    const last = await fetchJson('/api/last');
    walletInput.value = last.demoWallet || '';
    if (last.audit) renderAudit(last.audit);
    if (last.screen) renderPools(last.screen);
    renderLog(last.decisions);
  } catch {
    /* first run without data files */
  }
}

auditBtn.addEventListener('click', runAudit);
screenBtn.addEventListener('click', runScreen);
walletInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') runAudit();
});

boot();
