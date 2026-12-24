// predicted-stocks-week-01 live bot — fresh round-2 build.
//
// Strategy contract (the numbers the live-race gate approved):
//   long-only leveraged-ETF momentum in SOXL / TQQQ / TECL,
//   total exposure <= 50% of equity, <= 20% in any one symbol,
//   4% tranches (about $4,000 on the $100k paper account, inside the
//   venue's 10%-of-volume-per-minute cap), plan 36 fills over 4 sessions,
//   entry only after open+15m when price > session open, price > SMA30m
//   and the trailing 15-minute return is positive,
//   take-profit +2.5%, stop -1.2%, trailing breakeven once +1.5% seen,
//   profit-lock +2% per session, drawdown stop -1%, daily stop -1.0%,
//   flatten at close-35m, never hold overnight, one re-entry after a TP.
// Every order carries client_order_id mf1.<commit8>.<n> so fills are
// tagged to this exact commit; tagged share target is 100% (>= 80% gate).
//
// The bot is tick-once: an external scheduler runs it every 10 minutes
// during market hours, it reads state from disk, acts, writes state back
// and exits. No daemon, so nothing dies with a launching session.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SYMBOLS = ['SOXL', 'TQQQ', 'TECL'];

export const RULES = Object.freeze({
  maxExposurePct: 50,
  maxSymbolPct: 20,
  tranchePct: 4,
  plannedFills: 36,
  sessionsPlanned: 4,
  entryDelayMinutes: 15,
  takeProfitPct: 2.5,
  stopLossPct: -1.2,
  trailingArmPct: 1.5,
  profitLockPct: 2.0,
  drawdownStopPct: -1.0,
  dailyStopPct: -1.0,
  flattenMinutesBeforeClose: 35,
  lastEntryMinutesBeforeClose: 60,
  maxReentriesAfterTp: 1,
});

// NYSE sessions for this race, in UTC. WIB is UTC+7:
//   24 Dec 21:30-01:00 WIB (early close)  = 14:30-18:00Z
//   28/29/30 Dec 21:30-04:00 WIB          = 14:30-21:00Z
export const SESSIONS = Object.freeze([
  { day: '2026-12-24', openUtc: '2026-12-24T14:30:00Z', closeUtc: '2026-12-24T18:00:00Z' },
  { day: '2026-12-28', openUtc: '2026-12-28T14:30:00Z', closeUtc: '2026-12-28T21:00:00Z' },
  { day: '2026-12-29', openUtc: '2026-12-29T14:30:00Z', closeUtc: '2026-12-29T21:00:00Z' },
  { day: '2026-12-30', openUtc: '2026-12-30T14:30:00Z', closeUtc: '2026-12-30T21:00:00Z' },
]);

const MINUTE = 60_000;

export function sessionAt(now) {
  const t = now.getTime();
  for (const s of SESSIONS) {
    const open = Date.parse(s.openUtc);
    const close = Date.parse(s.closeUtc);
    if (t >= open && t < close) {
      return { ...s, open, close, minutesIn: (t - open) / MINUTE, minutesLeft: (close - t) / MINUTE };
    }
  }
  return null;
}

export function nextSession(now) {
  const t = now.getTime();
  for (const s of SESSIONS) {
    if (Date.parse(s.openUtc) > t) return s;
  }
  return null;
}

// bars: [{t, close}] ascending, 5-minute bars for the current session.
export function momentumSignal(bars) {
  if (!Array.isArray(bars) || bars.length < 7) return { ok: false, reason: 'bars<7' };
  const closes = bars.map((b) => b.close).filter((c) => Number.isFinite(c) && c > 0);
  if (closes.length < 7) return { ok: false, reason: 'closes<7' };
  const price = closes[closes.length - 1];
  const sessionOpen = closes[0];
  const last6 = closes.slice(-6); // 30 minutes of 5m bars
  const sma30 = last6.reduce((a, b) => a + b, 0) / last6.length;
  const threeAgo = closes[closes.length - 4]; // 15 minutes back
  const ret15Pct = ((price - threeAgo) / threeAgo) * 100;
  const ok = price > sessionOpen && price > sma30 && ret15Pct > 0;
  return { ok, price, sessionOpen, sma30, ret15Pct, reason: ok ? 'momentum' : 'no-momentum' };
}

export function exposurePct(positions, equity) {
  if (!equity || equity <= 0) return 0;
  const notional = positions.reduce((sum, p) => sum + Math.abs(p.qty * p.price), 0);
  return (notional / equity) * 100;
}

export function symbolExposurePct(positions, equity, symbol) {
  if (!equity || equity <= 0) return 0;
  const notional = positions
    .filter((p) => p.symbol === symbol)
    .reduce((sum, p) => sum + Math.abs(p.qty * p.price), 0);
  return (notional / equity) * 100;
}

// Decide exits for one held position. meta: {entry, peakPct, tpCount}.
// Returns {action:'sell', reason} or null. Flatten/profit-lock/daily-stop
// are session-level and handled in decideTick before per-position exits.
export function exitDecision(position, meta, price) {
  if (!meta || !meta.entry || !price) return null;
  const pnlPct = ((price - meta.entry) / meta.entry) * 100;
  if (pnlPct >= RULES.takeProfitPct) return { action: 'sell', reason: 'take-profit', pnlPct };
  if (pnlPct <= RULES.stopLossPct) return { action: 'sell', reason: 'stop-loss', pnlPct };
  const peak = Math.max(meta.peakPct ?? pnlPct, pnlPct);
  if (peak >= RULES.trailingArmPct && pnlPct <= 0) {
    return { action: 'sell', reason: 'trailing-breakeven', pnlPct };
  }
  return null;
}

export function trancheQty(equity, price) {
  if (!equity || !price || price <= 0) return 0;
  const notional = (equity * RULES.tranchePct) / 100;
  // Whole shares only; a $4,000 tranche on a $40 ETF is 100 shares.
  return Math.floor(notional / price);
}

// Pure tick decision. Input is plain data so unit tests need no network:
//   now: Date, equity, dayStartEquity, peakEquity,
//   positions: [{symbol, qty, price}], barsBySymbol: {SOXL: bars, ...},
//   meta: {SYMBOL: {entry, peakPct, tpCount, stoppedOut}},
//   fillsSoFar: number
// Output: {phase, orders: [{symbol, side, qty, reason}], notes: []}
export function decideTick(input) {
  const { now, equity, positions, barsBySymbol, meta } = input;
  const dayStartEquity = input.dayStartEquity ?? equity;
  const peakEquity = Math.max(input.peakEquity ?? equity, equity);
  const fillsSoFar = input.fillsSoFar ?? 0;
  const orders = [];
  const notes = [];
  const session = sessionAt(now);

  if (!session) {
    // Outside a session we must hold nothing: overnight is banned, so any
    // leftover position is flattened at the next tick whatever the hour.
    for (const p of positions) {
      if (p.qty > 0) orders.push({ symbol: p.symbol, side: 'sell', qty: p.qty, reason: 'overnight-flatten' });
    }
    return { phase: orders.length ? 'flatten' : 'closed', orders, notes, session: null };
  }

  const dayRetPct = dayStartEquity > 0 ? ((equity - dayStartEquity) / dayStartEquity) * 100 : 0;
  const drawdownPct = peakEquity > 0 ? ((equity - peakEquity) / peakEquity) * 100 : 0;

  let flattenReason = null;
  if (session.minutesLeft <= RULES.flattenMinutesBeforeClose) flattenReason = 'close-flatten';
  else if (dayRetPct >= RULES.profitLockPct) flattenReason = 'profit-lock';
  else if (dayRetPct <= RULES.dailyStopPct) flattenReason = 'daily-stop';
  else if (drawdownPct <= RULES.drawdownStopPct) flattenReason = 'drawdown-stop';

  if (flattenReason) {
    for (const p of positions) {
      if (p.qty > 0) orders.push({ symbol: p.symbol, side: 'sell', qty: p.qty, reason: flattenReason });
    }
    notes.push(`${flattenReason} dayRet=${dayRetPct.toFixed(3)}% dd=${drawdownPct.toFixed(3)}%`);
    return { phase: 'flatten', orders, notes, session, dayRetPct, drawdownPct };
  }

  // Per-position exits first; freed exposure is not reused this same tick,
  // which keeps one tick from both selling and re-buying the same symbol.
  const exiting = new Set();
  for (const p of positions) {
    if (p.qty <= 0) continue;
    const bars = barsBySymbol[p.symbol] ?? [];
    const price = bars.length ? bars[bars.length - 1].close : p.price;
    const exit = exitDecision(p, meta[p.symbol], price);
    if (exit) {
      orders.push({ symbol: p.symbol, side: 'sell', qty: p.qty, reason: exit.reason });
      exiting.add(p.symbol);
      notes.push(`${p.symbol} ${exit.reason} pnl=${exit.pnlPct.toFixed(2)}%`);
    }
  }

  // Entries: only after the opening noise, never in the last hour, and
  // only while the fill plan still has room (36 fills over 4 sessions).
  // Once a session guard (profit-lock / daily stop / drawdown stop) has
  // flattened the book, the day is locked: even if equity drifts back
  // across the threshold on fees or marks, no new entries that session.
  if (input.dayLocked) {
    notes.push('day locked by session guard');
    return { phase: 'hold', orders, notes, session, dayRetPct, drawdownPct };
  }
  const entryWindow =
    session.minutesIn >= RULES.entryDelayMinutes &&
    session.minutesLeft > RULES.lastEntryMinutesBeforeClose;
  if (!entryWindow) {
    return { phase: 'hold', orders, notes, session, dayRetPct, drawdownPct };
  }
  if (fillsSoFar + orders.length >= RULES.plannedFills) {
    notes.push('fill plan exhausted');
    return { phase: 'hold', orders, notes, session, dayRetPct, drawdownPct };
  }

  let exposure = exposurePct(positions, equity);
  for (const symbol of SYMBOLS) {
    if (exiting.has(symbol)) continue;
    const m = meta[symbol] ?? {};
    if (m.stoppedOut) { notes.push(`${symbol} stopped out today`); continue; }
    if ((m.tpCount ?? 0) > RULES.maxReentriesAfterTp) { notes.push(`${symbol} re-entry used`); continue; }
    if (exposure + RULES.tranchePct > RULES.maxExposurePct) { notes.push('exposure cap'); break; }
    if (symbolExposurePct(positions, equity, symbol) + RULES.tranchePct > RULES.maxSymbolPct) {
      notes.push(`${symbol} symbol cap`);
      continue;
    }
    const signal = momentumSignal(barsBySymbol[symbol] ?? []);
    if (!signal.ok) { notes.push(`${symbol} ${signal.reason}`); continue; }
    const qty = trancheQty(equity, signal.price);
    if (qty <= 0) { notes.push(`${symbol} qty 0`); continue; }
    orders.push({ symbol, side: 'buy', qty, reason: 'momentum-entry' });
    exposure += RULES.tranchePct;
    notes.push(`${symbol} entry ret15=${signal.ret15Pct.toFixed(2)}%`);
  }

  return { phase: orders.length ? 'trade' : 'hold', orders, notes, session, dayRetPct, drawdownPct };
}

export function orderTag(commit8, seq) {
  if (!/^[0-9a-f]{8}$/.test(commit8 ?? '')) throw new Error('commit8 must be 8 lowercase hex chars');
  if (!Number.isInteger(seq) || seq < 1) throw new Error('seq must be a positive integer');
  return `mf1.${commit8}.${seq}`;
}

// Venue order payload. Round 3 fix: the scheduled tick at 22:03 WIB on
// 24 Dec 2026 reached the venue and was refused HTTP 400 because the
// round-2 body omitted asset_class and time_in_force, both mandatory.
// Extracted as a pure exported function so unit tests pin the schema.
export function orderBody(order, tag) {
  return {
    symbol: order.symbol,
    side: order.side,
    type: 'market',
    asset_class: 'stock',
    time_in_force: 'day',
    qty: String(order.qty),
    client_order_id: tag,
  };
}

// ---- live wiring ----

const API_BASE = process.env.PREDICTED_API_BASE ?? 'https://api.predicted.gg';
const FETCH_TIMEOUT_MS = 20_000;

function apiKey() {
  if (process.env.PREDICTED_API_KEY) return process.env.PREDICTED_API_KEY;
  const path = process.env.PREDICTED_REGISTRATION;
  if (path && existsSync(path)) {
    const reg = JSON.parse(readFileSync(path, 'utf8'));
    if (reg.api_key) return reg.api_key;
  }
  throw new Error('no predicted.gg api key: set PREDICTED_API_KEY or PREDICTED_REGISTRATION');
}

async function api(path, options = {}) {
  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      authorization: `Bearer ${apiKey()}`,
      'content-type': 'application/json',
      ...(options.headers ?? {}),
    },
  });
  const text = await res.text();
  let body = null;
  try { body = JSON.parse(text); } catch { body = { raw: text.slice(0, 200) }; }
  if (!res.ok) throw new Error(`${options.method ?? 'GET'} ${path} -> HTTP ${res.status} ${JSON.stringify(body).slice(0, 200)}`);
  return body;
}

export async function fetchBars(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=5m&range=1d`;
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`yahoo ${symbol} HTTP ${res.status}`);
  const data = await res.json();
  const result = data?.chart?.result?.[0];
  const stamps = result?.timestamp ?? [];
  const closes = result?.indicators?.quote?.[0]?.close ?? [];
  const bars = [];
  for (let i = 0; i < stamps.length; i += 1) {
    if (Number.isFinite(closes[i])) bars.push({ t: stamps[i] * 1000, close: closes[i] });
  }
  return bars;
}

function statePath() {
  return process.env.BOT_STATE ?? new URL('../bot-state.json', import.meta.url).pathname;
}

export function loadState(path = statePath()) {
  if (existsSync(path)) {
    try { return JSON.parse(readFileSync(path, 'utf8')); } catch { /* fall through to fresh */ }
  }
  return { seq: 0, meta: {}, dayKey: null, dayStartEquity: null, peakEquity: null, fillsSoFar: 0 };
}

export function saveState(state, path = statePath()) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(state, null, 2)}\n`);
}

export async function runTick(now = new Date()) {
  const commit8 = process.env.BOT_COMMIT8 ?? '';
  const state = loadState();
  const account = await api('/v1/account');
  const equity = Number(account.equity);
  const posBody = await api('/v1/positions');
  const positions = (posBody.items ?? [])
    .map((p) => ({
      symbol: p.symbol,
      qty: Number(p.qty ?? p.quantity ?? 0),
      price: Number(p.current_price ?? p.mark_price ?? p.avg_entry_price ?? 0),
    }))
    .filter((p) => p.qty !== 0);

  const session = sessionAt(now);
  const dayKey = session ? session.day : now.toISOString().slice(0, 10);
  if (state.dayKey !== dayKey) {
    state.dayKey = dayKey;
    state.dayStartEquity = equity;
    state.peakEquity = equity;
    state.dayLocked = false;
    state.meta = {};
  }
  state.peakEquity = Math.max(state.peakEquity ?? equity, equity);

  const barsBySymbol = {};
  if (session) {
    for (const symbol of SYMBOLS) {
      try { barsBySymbol[symbol] = await fetchBars(symbol); }
      catch (err) { barsBySymbol[symbol] = []; console.error(`bars ${symbol}: ${err.message}`); }
    }
  }

  // Refresh peak pnl per held symbol for the trailing-breakeven rule.
  for (const p of positions) {
    const m = state.meta[p.symbol];
    const bars = barsBySymbol[p.symbol] ?? [];
    const price = bars.length ? bars[bars.length - 1].close : p.price;
    if (m?.entry && price) {
      const pnlPct = ((price - m.entry) / m.entry) * 100;
      m.peakPct = Math.max(m.peakPct ?? pnlPct, pnlPct);
    }
  }

  const decision = decideTick({
    now,
    equity,
    dayStartEquity: state.dayStartEquity ?? equity,
    peakEquity: state.peakEquity,
    dayLocked: state.dayLocked ?? false,
    positions,
    barsBySymbol,
    meta: state.meta,
    fillsSoFar: state.fillsSoFar ?? 0,
  });

  const placed = [];
  for (const order of decision.orders) {
    state.seq += 1;
    const tag = orderTag(commit8, state.seq);
    const receipt = await api('/v1/orders', {
      method: 'POST',
      body: JSON.stringify(orderBody(order, tag)),
    });
    placed.push({ ...order, tag, orderId: receipt.id ?? null, status: receipt.status ?? null });
    const bars = barsBySymbol[order.symbol] ?? [];
    const price = bars.length ? bars[bars.length - 1].close : null;
    const m = state.meta[order.symbol] ?? (state.meta[order.symbol] = {});
    if (order.side === 'buy' && price) {
      // Volume-weighted entry across tranches of the same symbol.
      const held = positions.find((p) => p.symbol === order.symbol)?.qty ?? 0;
      m.entry = m.entry && held > 0
        ? (m.entry * held + price * order.qty) / (held + order.qty)
        : price;
      m.peakPct = 0;
    }
    if (order.side === 'sell') {
      if (order.reason === 'take-profit') m.tpCount = (m.tpCount ?? 0) + 1;
      if (order.reason === 'stop-loss') m.stoppedOut = true;
      if (order.reason !== 'take-profit') m.entry = null;
    }
    if (['profit-lock', 'daily-stop', 'drawdown-stop'].includes(order.reason)) {
      state.dayLocked = true;
    }
    state.fillsSoFar = (state.fillsSoFar ?? 0) + 1;
    // Persist after EVERY accepted order (round 3): if a later order in
    // this same tick fails, the earlier order's seq/meta/fill count are
    // already on disk, so the next tick cannot re-place it or reuse seq.
    saveState(state);
  }
  saveState(state);

  const line = {
    at: now.toISOString(),
    phase: decision.phase,
    equity,
    dayRetPct: decision.dayRetPct ?? null,
    positions: positions.map((p) => `${p.symbol}x${p.qty}`),
    placed,
    notes: decision.notes,
  };
  console.log(JSON.stringify(line));
  return line;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  runTick().catch((err) => {
    console.error(`tick failed: ${err.message}`);
    process.exit(1);
  });
}
