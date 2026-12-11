import fs from 'node:fs';
import path from 'node:path';

/**
 * Minimal CoinGecko Pro API client.
 * - Polite rate limiting (one request at a time, min interval between calls)
 * - On-disk JSON cache with per-endpoint TTLs so re-runs are cheap and reproducible
 * - Retry with backoff on 429/5xx
 * - Every call is appended to logs/api-calls.jsonl (path only, never the API key)
 */
export class Cg {
  constructor({ baseUrl, apiKey, cacheDir, logDir, minIntervalMs = 150, timeoutMs = 25000 }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.apiKey = apiKey;
    this.cacheDir = cacheDir;
    this.logDir = logDir;
    this.minIntervalMs = minIntervalMs;
    this.timeoutMs = timeoutMs;
    this.lastCallAt = 0;
    this.stats = { calls: 0, cacheHits: 0, errors: 0 };
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.mkdirSync(logDir, { recursive: true });
    this.logFile = path.join(logDir, 'api-calls.jsonl');
  }

  cachePath(p) {
    const safe = p.replace(/[^a-z0-9]+/gi, '_').slice(0, 180);
    return path.join(this.cacheDir, `${safe}.json`);
  }

  readCache(p, ttlMs) {
    try {
      const f = this.cachePath(p);
      const stat = fs.statSync(f);
      if (Date.now() - stat.mtimeMs > ttlMs) return null;
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      return null;
    }
  }

  writeCache(p, body) {
    try {
      fs.writeFileSync(this.cachePath(p), JSON.stringify(body));
    } catch {
      /* cache is best-effort */
    }
  }

  log(entry) {
    try {
      fs.appendFileSync(this.logFile, JSON.stringify(entry) + '\n');
    } catch {
      /* logging is best-effort */
    }
  }

  async throttle() {
    const wait = this.minIntervalMs - (Date.now() - this.lastCallAt);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastCallAt = Date.now();
  }

  /**
   * @param {string} p path including query string, e.g. /onchain/networks/solana/pools/x/ohlcv/minute?...
   * @param {{ttlMs?: number, retries?: number, allow404?: boolean}} opts
   */
  async get(p, { ttlMs = 60_000, retries = 2, allow404 = false } = {}) {
    const cached = this.readCache(p, ttlMs);
    if (cached) {
      this.stats.cacheHits += 1;
      return cached;
    }

    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      await this.throttle();
      const started = Date.now();
      try {
        const res = await fetch(this.baseUrl + p, {
          headers: { 'x-cg-pro-api-key': this.apiKey, accept: 'application/json' },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const ms = Date.now() - started;
        const text = await res.text();
        let body;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = { raw: text };
        }
        this.stats.calls += 1;
        this.log({ at: new Date().toISOString(), path: p, status: res.status, ms, ok: res.ok });

        if (res.status === 404 && allow404) return null;
        if (res.status === 429 || res.status >= 500) {
          lastErr = new Error(`CoinGecko ${res.status} on ${p}`);
          const retryAfter = Number(res.headers.get('retry-after'));
          const backoff = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 1500 * (attempt + 1);
          if (attempt < retries) await new Promise((r) => setTimeout(r, backoff));
          continue;
        }
        if (!res.ok) {
          const err = new Error(`CoinGecko ${res.status} on ${p}: ${text.slice(0, 220)}`);
          err.status = res.status;
          err.body = body;
          throw err;
        }
        this.writeCache(p, body);
        return body;
      } catch (err) {
        lastErr = err;
        this.stats.errors += 1;
        this.log({ at: new Date().toISOString(), path: p, status: 0, ms: Date.now() - started, ok: false, error: String(err.message || err).slice(0, 200) });
        if (err.status === 404 && allow404) return null;
        if (attempt < retries) await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      }
    }
    throw lastErr || new Error(`CoinGecko request failed: ${p}`);
  }
}

export const TTL = {
  balances: 2 * 60_000,
  walletTrades: 2 * 60_000,
  ohlcv: 6 * 60 * 60_000,
  tokenInfo: 60 * 60_000,
  topHolders: 60 * 60_000,
  tokenPools: 60 * 60_000,
  megafilter: 5 * 60_000,
};
