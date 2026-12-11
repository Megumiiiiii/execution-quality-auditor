export function num(v, fallback = 0) {
  const n = typeof v === 'number' ? v : Number.parseFloat(v);
  return Number.isFinite(n) ? n : fallback;
}

export function clamp(v, lo = 0, hi = 100) {
  return Math.min(hi, Math.max(lo, v));
}

export function round(v, d = 2) {
  if (!Number.isFinite(v)) return null;
  const f = 10 ** d;
  return Math.round(v * f) / f;
}

export function usd(v, d = 2) {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  const sign = v < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(d)}M`;
  if (abs >= 10_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
  if (abs < 0.01 && abs > 0) return `${sign}$${abs.toFixed(6)}`;
  return `${sign}$${abs.toFixed(d)}`;
}

export function usdExact(v, d = 2) {
  if (!Number.isFinite(v)) return '—';
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

export function money(v, d = 2) {
  if (!Number.isFinite(v)) return '—';
  return `${v < 0 ? '-' : ''}$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d })}`;
}

export function pct(v, d = 1) {
  if (!Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${v.toFixed(d)}%`;
}

export function bps(v, d = 1) {
  if (!Number.isFinite(v)) return '—';
  return `${v > 0 ? '+' : ''}${v.toFixed(d)} bps`;
}

export function shortAddr(a, n = 4) {
  if (!a) return '—';
  return `${a.slice(0, n)}…${a.slice(-n)}`;
}

export function ageHours(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  return (Date.now() - t) / 3_600_000;
}

/**
 * Last element with ts <= target in an array sorted ascending by ts.
 * Returns null when every element is newer than target.
 */
export function lastAtOrBefore(sorted, target) {
  let lo = 0;
  let hi = sorted.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].ts <= target) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans >= 0 ? sorted[ans] : null;
}
