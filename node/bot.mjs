// SPDX-License-Identifier: MIT
// Live US-equities momentum bot for predicted-stocks-week-01 (Node 22+, stdlib only).
// Long-only leveraged-ETF momentum (SOXL/TQQQ/TECL, asset_class "stock" on
// predicted.gg), sized for MPPM(gamma=10): total exposure <= 50% of equity,
// <= 20% per symbol, tranche orders <= 4% of equity (venue volume cap is 10%
// of last-minute volume; market orders partially fill and cancel the rest).
// Every race order is tagged client_order_id = mf1.<commit8>.<n>, n persisted.
//
// Leader study (session 1, 23 Dec): #1 +14.79% fills 33, #10 +5.09% fills 13,
// #25 cutoff +2.10% MPPM 5.2 fills 34; top-25 median fills 24 in ONE session.
// Beat-target: >= +3.00% over the 4 remaining sessions, DD < 1%.
// Entry only after open+15m when price > session open, > SMA30m, 15m return
// > 0. TP +2.5%, stop -1.2%, trailing breakeven after +1.5%, daily stop
// -1.5%, profit-lock +2% per session, one re-entry after TP if trend holds.
// Hard flatten close-35m every session, never overnight.
//
// Prices: Yahoo Finance public chart API (predicted.gg serves no quotes).
// Positions/equity re-read from predicted.gg every tick; local state holds
// only the tag counter, session baselines and guard latches.
//
// Env: CT_API_KEY, RACE_COMMIT8 required. Optional: PREDICTED_API_URL
// (default https://api.predicted.gg), BOT_STATE_FILE, KILL_SWITCH_FILE,
// DRY_RUN=1 (log orders, no POST), ONCE=1 (single tick; tick-once scheduled
// execution is the supported mode, never a daemon child of a chat session).

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const SYMBOLS = ['SOXL', 'TQQQ', 'TECL'];
const MAX_TOTAL_EXPOSURE = 0.50;
const MAX_SYMBOL_EXPOSURE = 0.20;
const TRANCHE_CAP = 0.04;
const TP_PCT = 0.025;
const STOP_PCT = -0.012;
const TRAIL_ARM_PCT = 0.015;
const TRAIL_FLOOR_PCT = 0.003;
const DAILY_STOP_PCT = -0.010;
const PROFIT_LOCK_PCT = 0.02;
const DD_STOP_PCT = -0.01; // from window peak equity: flatten + stop race (gate bound <=1%)
const ENTRY_DELAY_MIN = 15;
const ENTRY_CUTOFF_MIN_BEFORE_CLOSE = 60;
const FLATTEN_MIN_BEFORE_CLOSE = 35;
const MIN_ORDER_USD = 500;
// NYSE sessions in UTC (WIB = UTC+7): 24 Dec early close, then 28/29/30 Dec.
export const SESSIONS = [
  ['2026-12-24T14:30:00Z', '2026-12-24T18:00:00Z'],
  ['2026-12-28T14:30:00Z', '2026-12-28T21:00:00Z'],
  ['2026-12-29T14:30:00Z', '2026-12-29T21:00:00Z'],
  ['2026-12-30T14:30:00Z', '2026-12-30T21:00:00Z'],
].map(([a, b]) => ({ open: Date.parse(a), close: Date.parse(b) }));

const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function sessionAt(now) {
  return SESSIONS.find((s) => now >= s.open - 30 * 60000 && now <= s.close + 30 * 60000) ?? null;
}
export function phaseAt(now) {
  const s = sessionAt(now);
  if (!s) return 'closed';
  if (now < s.open) return 'preopen';
  if (now >= s.close - FLATTEN_MIN_BEFORE_CLOSE * 60000) return 'flatten';
  if (now < s.open + ENTRY_DELAY_MIN * 60000) return 'opening';
  if (now >= s.close - ENTRY_CUTOFF_MIN_BEFORE_CLOSE * 60000) return 'hold-only';
  return 'entry';
}
/** Momentum verdict from 5m closes (oldest..newest) inside the session. */
export function momentum(closes) {
  const c = closes.filter((x) => Number.isFinite(x) && x > 0);
  if (c.length < 7) return { ok: false, reason: `bars ${c.length}<7` };
  const last = c[c.length - 1];
  const open = c[0];
  const sma30 = c.slice(-6).reduce((a, b) => a + b, 0) / 6;
  const ret15 = last / c[c.length - 4] - 1;
  const dayRet = last / open - 1;
  const ok = last > open && last > sma30 && ret15 > 0 && dayRet > 0.002;
  return { ok, last, open, sma30, ret15, dayRet, reason: ok ? 'trend' : 'no-trend' };
}
export function exitReason(pnlPct, peakPnlPct) {
  if (pnlPct >= TP_PCT) return 'take-profit';
  if (pnlPct <= STOP_PCT) return 'stop-loss';
  if (peakPnlPct >= TRAIL_ARM_PCT && pnlPct <= TRAIL_FLOOR_PCT) return 'trailing-stop';
  return null;
}

function requiredEnv(name) {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required environment variable: ${name}`);
  return v;
}
function loadState(path) {
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'));
    return { seq: 0, peakEquity: 0, stopped: false, sessionKey: '', sessionStartEquity: 0,
      peakPnl: {}, reentries: {}, lockedSessions: [], ...s };
  } catch {
    return { seq: 0, peakEquity: 0, stopped: false, sessionKey: '', sessionStartEquity: 0,
      peakPnl: {}, reentries: {}, lockedSessions: [] };
  }
}
const saveState = (path, s) => writeFileSync(path, `${JSON.stringify(s, null, 2)}\n`, 'utf8');

async function api(cfg, method, path, body) {
  let lastErr;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(`${cfg.baseUrl}${path}`, {
        method,
        headers: { accept: 'application/json', 'content-type': 'application/json',
          authorization: `Bearer ${cfg.apiKey}` },
        body: body ? JSON.stringify(body) : undefined,
      });
      const text = await res.text();
      if (res.ok) return JSON.parse(text);
      // 4xx (except 429) is a verdict, not a retry: surface it exactly.
      if (res.status !== 429 && res.status < 500) {
        throw new Error(`HTTP ${res.status} ${method} ${path}: ${text.slice(0, 300)}`);
      }
      lastErr = new Error(`HTTP ${res.status} ${method} ${path}: ${text.slice(0, 200)}`);
    } catch (err) {
      if (/^HTTP 4/.test(err.message) && !err.message.startsWith('HTTP 429')) throw err;
      lastErr = err;
    }
    await sleep(2000 * 2 ** attempt);
  }
  throw lastErr;
}

async function yahooCloses(symbol, session) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=5m&range=1d&includePrePost=false`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
  if (!res.ok) throw new Error(`yahoo ${symbol} HTTP ${res.status}`);
  const d = await res.json();
  const r = d?.chart?.result?.[0];
  const ts = r?.timestamp ?? [];
  const closes = r?.indicators?.quote?.[0]?.close ?? [];
  const out = [];
  for (let i = 0; i < ts.length; i++) {
    const t = ts[i] * 1000;
    if (t >= session.open - 5 * 60000 && t <= session.close && Number.isFinite(closes[i])) out.push(closes[i]);
  }
  return out;
}

async function placeOrder(cfg, state, order) {
  state.seq += 1;
  const clientOrderId = `mf1.${cfg.commit8}.${state.seq}`;
  const body = { client_order_id: clientOrderId, asset_class: 'stock', type: 'market',
    time_in_force: 'day', ...order };
  if (cfg.dryRun) { log(`DRY-RUN ${body.side} ${body.symbol} notional=${body.notional ?? '-'} qty=${body.qty ?? '-'} id=${clientOrderId}`); return null; }
  const accepted = await api(cfg, 'POST', '/v1/orders', body);
  const o = accepted.order ?? {};
  log(`${body.side} ${body.symbol} notional=${body.notional ?? '-'} qty=${body.qty ?? '-'} id=${clientOrderId} order=${o.id} status=${o.status} filled_qty=${o.filled_qty} fees=${o.fees}`);
  return accepted;
}

export async function tick(cfg, state, now = Date.now()) {
  const phase = phaseAt(now);
  const session = sessionAt(now);
  const account = await api(cfg, 'GET', '/v1/account');
  const equity = Number(account.equity);
  const positions = (await api(cfg, 'GET', '/v1/positions')).items ?? [];
  const held = new Map(positions.filter((p) => Number(p.qty) !== 0).map((p) => [p.symbol, p]));
  state.peakEquity = Math.max(state.peakEquity, equity);
  const sessionKey = session ? new Date(session.open).toISOString() : '';
  if (session && state.sessionKey !== sessionKey) {
    state.sessionKey = sessionKey;
    state.sessionStartEquity = equity;
    state.peakPnl = {}; state.reentries = {};
    log(`session start ${sessionKey} equity=${equity.toFixed(2)}`);
  }
  const dayRet = state.sessionStartEquity > 0 ? equity / state.sessionStartEquity - 1 : 0;
  log(`tick phase=${phase} equity=${equity.toFixed(2)} dayRet=${(dayRet * 100).toFixed(3)}% positions=${[...held.keys()].join(',') || 'none'} seq=${state.seq}`);
  if (!session || phase === 'closed' || phase === 'preopen') return { phase, equity };

  const kill = cfg.killFile && existsSync(cfg.killFile);
  const ddStop = state.peakEquity > 0 && equity / state.peakEquity - 1 <= DD_STOP_PCT;
  if (ddStop && !state.stopped) { state.stopped = true; log('DD STOP: equity -2% from peak, flatten and stop race'); }
  const dayLocked = state.lockedSessions.includes(sessionKey);
  const mustFlatten = phase === 'flatten' || state.stopped || dayRet <= DAILY_STOP_PCT || dayRet >= PROFIT_LOCK_PCT;
  if (mustFlatten && held.size > 0) {
    if (dayRet >= PROFIT_LOCK_PCT && !dayLocked) state.lockedSessions.push(sessionKey);
    for (const [symbol, p] of held) {
      await placeOrder(cfg, state, { symbol, side: 'sell', qty: String(Math.abs(Number(p.qty))), position_effect: 'close' });
    }
    return { phase, equity, flattened: true };
  }
  if (phase !== 'entry' && phase !== 'hold-only') return { phase, equity };
  if (kill || state.stopped || dayLocked) { log(`entries blocked kill=${kill} stopped=${state.stopped} locked=${dayLocked}`); return { phase, equity }; }

  // Exits first, entries second.
  const prices = {};
  for (const symbol of SYMBOLS) {
    try {
      const closes = await yahooCloses(symbol, session);
      prices[symbol] = momentum(closes);
    } catch (err) { log(`price ${symbol} failed: ${err.message}`); prices[symbol] = { ok: false, reason: 'price-failed' }; }
  }
  for (const [symbol, p] of held) {
    const mark = Number(p.mark_price ?? prices[symbol]?.last ?? 0);
    const avg = Number(p.avg_cost ?? 0);
    if (!(mark > 0 && avg > 0)) continue;
    const pnlPct = mark / avg - 1;
    state.peakPnl[symbol] = Math.max(state.peakPnl[symbol] ?? 0, pnlPct);
    const reason = exitReason(pnlPct, state.peakPnl[symbol]);
    log(`hold ${symbol} qty=${p.qty} avg=${avg} mark=${mark} pnl=${(pnlPct * 100).toFixed(3)}% peak=${(state.peakPnl[symbol] * 100).toFixed(3)}%${reason ? ` EXIT ${reason}` : ''}`);
    if (reason) {
      await placeOrder(cfg, state, { symbol, side: 'sell', qty: String(Math.abs(Number(p.qty))), position_effect: 'close' });
      held.delete(symbol);
      if (reason === 'take-profit') state.reentries[symbol] = (state.reentries[symbol] ?? 0) + 1;
      delete state.peakPnl[symbol];
    }
  }
  if (phase !== 'entry') return { phase, equity };

  let exposure = 0;
  for (const [, p] of held) exposure += Math.abs(Number(p.market_value ?? p.cost_basis ?? 0));
  for (const symbol of SYMBOLS) {
    const m = prices[symbol];
    log(`signal ${symbol} ok=${m.ok} ${m.reason} last=${m.last ?? '-'} dayRet=${m.dayRet !== undefined ? (m.dayRet * 100).toFixed(3) + '%' : '-'} ret15=${m.ret15 !== undefined ? (m.ret15 * 100).toFixed(3) + '%' : '-'}`);
    if (!m.ok) continue;
    if ((state.reentries[symbol] ?? 0) > 1) continue;
    const heldValue = held.has(symbol) ? Math.abs(Number(held.get(symbol).market_value ?? held.get(symbol).cost_basis ?? 0)) : 0;
    const symbolRoom = MAX_SYMBOL_EXPOSURE * equity - heldValue;
    const totalRoom = MAX_TOTAL_EXPOSURE * equity - exposure;
    const notional = Math.min(TRANCHE_CAP * equity, symbolRoom, totalRoom);
    if (notional < MIN_ORDER_USD) continue;
    await placeOrder(cfg, state, { symbol, side: 'buy', notional: notional.toFixed(2), position_effect: 'open' });
    exposure += notional;
  }
  return { phase, equity };
}

async function main() {
  const cfg = {
    apiKey: requiredEnv('CT_API_KEY'),
    commit8: requiredEnv('RACE_COMMIT8').toLowerCase(),
    baseUrl: (process.env.PREDICTED_API_URL?.trim() || 'https://api.predicted.gg').replace(/\/+$/, ''),
    dryRun: process.env.DRY_RUN === '1',
    killFile: process.env.KILL_SWITCH_FILE?.trim() || join(homedir(), '.predicted-stocks-kill'),
  };
  if (!/^[0-9a-f]{8}$/.test(cfg.commit8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');
  const statePath = process.env.BOT_STATE_FILE?.trim() || join(homedir(), '.predicted-stocks-state.json');
  const state = loadState(statePath);
  try { await tick(cfg, state); } finally { saveState(statePath, state); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => { console.error(`[${new Date().toISOString()}] ERROR ${err.message}`); process.exit(1); });
}
