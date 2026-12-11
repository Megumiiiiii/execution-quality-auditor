import fs from 'node:fs';
import path from 'node:path';

export function appendDecision(logPath, entry) {
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.appendFileSync(logPath, JSON.stringify(entry) + '\n');
}

export function readDecisions(logPath, limit = 50) {
  try {
    const lines = fs.readFileSync(logPath, 'utf8').trim().split('\n').filter(Boolean);
    return lines
      .slice(-limit)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean)
      .reverse();
  } catch {
    return [];
  }
}

/**
 * Optional Telegram alert. Silently does nothing unless both env vars exist.
 * Returns true when a message was sent.
 */
export async function alertTelegram(text, cfg) {
  const required = cfg.alerts?.require_env || ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'];
  const [tokenVar, chatVar] = required;
  const token = process.env[tokenVar];
  const chatId = process.env[chatVar];
  if (!token || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}
