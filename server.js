#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Cg } from './lib/cg.js';
import { auditWallet } from './lib/audit.js';
import { screenPools } from './lib/screen.js';
import { readDecisions } from './lib/log.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const LOG = path.join(ROOT, 'decisions.jsonl');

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

loadDotEnv();
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const PORT = Number(process.env.PORT || cfg.server.port || 4173);
const apiKey = process.env.COINGECKO_API_KEY;

if (!apiKey) {
  console.error('Missing COINGECKO_API_KEY (set it in .env or the environment).');
  process.exit(2);
}

const cg = new Cg({
  baseUrl: cfg.api.base_url,
  apiKey,
  cacheDir: path.join(DATA, 'cache'),
  logDir: path.join(ROOT, 'logs'),
  minIntervalMs: cfg.api.min_interval_ms,
  timeoutMs: cfg.api.timeout_ms,
});

const cache = { audit: new Map(), screen: null };
const running = { audit: new Map(), screen: false };
const AUDIT_TTL = 10 * 60_000;
const SCREEN_TTL = 10 * 60_000;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
}

function readJsonFile(name) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA, name), 'utf8'));
  } catch {
    return null;
  }
}

function saveJsonFile(name, obj) {
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, name), JSON.stringify(obj, null, 2));
}

async function getAudit(wallet, refresh) {
  const key = wallet;
  const hit = cache.audit.get(key);
  if (!refresh && hit && Date.now() - hit.at < AUDIT_TTL) return hit.data;
  if (running.audit.get(key)) return running.audit.get(key);
  const p = auditWallet(cg, cfg, wallet, { write: true, logPath: LOG })
    .then((data) => {
      cache.audit.set(key, { at: Date.now(), data });
      saveJsonFile('last-audit.json', data);
      return data;
    })
    .finally(() => running.audit.delete(key));
  running.audit.set(key, p);
  return p;
}

async function getScreen(refresh) {
  if (!refresh && cache.screen && Date.now() - cache.screen.at < SCREEN_TTL) return cache.screen.data;
  if (running.screen) return running.screen;
  const p = screenPools(cg, cfg, { write: true, logPath: LOG })
    .then((data) => {
      cache.screen = { at: Date.now(), data };
      saveJsonFile('last-screen.json', data);
      return data;
    })
    .finally(() => {
      running.screen = false;
    });
  running.screen = p;
  return p;
}

function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.join(PUBLIC, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  fs.readFile(file, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method !== 'GET') {
      json(res, 405, { error: 'method_not_allowed' });
      return;
    }
    if (url.pathname === '/api/health') {
      json(res, 200, { ok: true, keyConfigured: Boolean(apiKey), upstream: cfg.api.base_url, network: cfg.api.network });
      return;
    }
    if (url.pathname === '/api/last') {
      json(res, 200, {
        audit: readJsonFile('last-audit.json'),
        screen: readJsonFile('last-screen.json'),
        decisions: readDecisions(LOG, 40),
        demoWallet: cfg.demo_wallet,
      });
      return;
    }
    if (url.pathname === '/api/decisions') {
      const limit = Math.min(200, Number(url.searchParams.get('limit')) || 50);
      json(res, 200, { decisions: readDecisions(LOG, limit) });
      return;
    }
    if (url.pathname === '/api/audit') {
      const wallet = (url.searchParams.get('wallet') || cfg.demo_wallet || '').trim();
      if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) {
        json(res, 400, { error: 'invalid_wallet', message: 'Expected a base58 Solana address (32-44 chars).' });
        return;
      }
      const refresh = url.searchParams.get('refresh') === '1';
      const data = await getAudit(wallet, refresh);
      json(res, 200, data);
      return;
    }
    if (url.pathname === '/api/screen') {
      const refresh = url.searchParams.get('refresh') === '1';
      const data = await getScreen(refresh);
      json(res, 200, data);
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      json(res, 404, { error: 'not_found' });
      return;
    }
    serveStatic(req, res);
  } catch (err) {
    console.error(`[${new Date().toISOString()}] ${url.pathname} -> ${err.message}`);
    if (url.pathname.startsWith('/api/')) json(res, 502, { error: 'upstream_error', message: err.message });
    else res.writeHead(500).end('Server error');
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Execution Quality Auditor running at http://127.0.0.1:${PORT}`);
  console.log(`Demo wallet: ${cfg.demo_wallet}`);
});
