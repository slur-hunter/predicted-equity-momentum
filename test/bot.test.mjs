import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RULES,
  decideTick,
  exitDecision,
  exposurePct,
  momentumSignal,
  orderBody,
  orderTag,
  sessionAt,
  trancheQty,
} from '../node/bot.mjs';
import { base32Lower, bindNonce, checkPredicted } from '../node/bind.mjs';

function bars(start, driftPctPerBar, count = 12) {
  const out = [];
  let price = start;
  for (let i = 0; i < count; i += 1) {
    out.push({ t: i * 300_000, close: price });
    price *= 1 + driftPctPerBar / 100;
  }
  return out;
}

// 30 minutes into the 24 Dec early-close session (14:30-18:00Z).
const IN_SESSION = new Date('2026-12-24T15:00:00Z');
const rising = bars(40, 0.35);
const falling = bars(40, -0.35);

function tick(overrides = {}) {
  return decideTick({
    now: IN_SESSION,
    equity: 100_000,
    dayStartEquity: 100_000,
    peakEquity: 100_000,
    positions: [],
    barsBySymbol: { SOXL: rising, TQQQ: rising, TECL: rising },
    meta: {},
    fillsSoFar: 0,
    ...overrides,
  });
}

test('session table: early close and full sessions resolve in UTC', () => {
  assert.equal(sessionAt(new Date('2026-12-24T15:00:00Z')).day, '2026-12-24');
  assert.equal(sessionAt(new Date('2026-12-24T17:59:00Z')).day, '2026-12-24');
  assert.equal(sessionAt(new Date('2026-12-24T18:00:00Z')), null);
  assert.equal(sessionAt(new Date('2026-12-28T20:59:00Z')).day, '2026-12-28');
  assert.equal(sessionAt(new Date('2026-12-30T21:00:00Z')), null);
  assert.equal(sessionAt(new Date('2026-12-25T15:00:00Z')), null);
});

test('momentum signal needs price above open, above SMA30m, ret15 > 0', () => {
  assert.equal(momentumSignal(rising).ok, true);
  assert.equal(momentumSignal(falling).ok, false);
  assert.equal(momentumSignal(rising.slice(0, 5)).ok, false);
  const flat = bars(40, 0);
  assert.equal(momentumSignal(flat).ok, false);
});

test('entries: one 4% tranche per signalling symbol, capped by plan', () => {
  const d = tick({ barsBySymbol: { SOXL: rising, TQQQ: falling, TECL: rising } });
  const buys = d.orders.filter((o) => o.side === 'buy');
  assert.deepEqual(buys.map((b) => b.symbol), ['SOXL', 'TECL']);
  for (const b of buys) assert.ok(b.qty * 44 <= 4_400, 'tranche near $4,000');
});

test('no entry in the first 15 minutes or the last hour', () => {
  const early = tick({ now: new Date('2026-12-24T14:40:00Z') });
  assert.equal(early.orders.length, 0);
  const late = tick({ now: new Date('2026-12-24T17:05:00Z') });
  assert.equal(late.orders.filter((o) => o.side === 'buy').length, 0);
});

test('exposure caps: 50% total and 20% per symbol stop new tranches', () => {
  const full = tick({
    positions: [
      { symbol: 'SOXL', qty: 500, price: 40 },
      { symbol: 'TQQQ', qty: 375, price: 40 },
      { symbol: 'TECL', qty: 375, price: 40 },
    ],
    meta: { SOXL: { entry: 40 }, TQQQ: { entry: 40 }, TECL: { entry: 40 } },
  });
  assert.equal(full.orders.filter((o) => o.side === 'buy').length, 0);
  assert.equal(exposurePct([{ symbol: 'SOXL', qty: 500, price: 40 }], 100_000), 20);
});

test('take-profit, stop-loss and trailing breakeven exits', () => {
  const pos = { symbol: 'SOXL', qty: 100, price: 41 };
  assert.equal(exitDecision(pos, { entry: 40 }, 41.0).reason, 'take-profit');
  assert.equal(exitDecision(pos, { entry: 40 }, 39.5).reason, 'stop-loss');
  assert.equal(exitDecision(pos, { entry: 40, peakPct: 1.8 }, 39.99).reason, 'trailing-breakeven');
  assert.equal(exitDecision(pos, { entry: 40, peakPct: 1.8 }, 40.4), null);
  assert.equal(exitDecision(pos, { entry: 40, peakPct: 0.5 }, 39.99), null);
});

test('flatten at close-35m sells everything, no overnight hold', () => {
  const d = tick({
    now: new Date('2026-12-24T17:30:00Z'),
    positions: [{ symbol: 'TQQQ', qty: 50, price: 60 }],
    meta: { TQQQ: { entry: 58 } },
  });
  assert.equal(d.phase, 'flatten');
  assert.deepEqual(d.orders, [{ symbol: 'TQQQ', qty: 50, side: 'sell', reason: 'close-flatten' }]);
  const overnight = tick({
    now: new Date('2026-12-25T03:00:00Z'),
    positions: [{ symbol: 'TQQQ', qty: 50, price: 60 }],
  });
  assert.equal(overnight.orders[0].reason, 'overnight-flatten');
});

test('profit-lock, daily stop and drawdown stop flatten the session', () => {
  const held = { positions: [{ symbol: 'SOXL', qty: 10, price: 40 }], meta: { SOXL: { entry: 40 } } };
  assert.equal(tick({ ...held, equity: 102_100 }).orders[0].reason, 'profit-lock');
  assert.equal(tick({ ...held, equity: 98_900 }).orders[0].reason, 'daily-stop');
  assert.equal(
    tick({ ...held, equity: 100_400, dayStartEquity: 100_000, peakEquity: 101_500 }).orders[0].reason,
    'drawdown-stop',
  );
});

test('stopped-out symbol and used re-entry do not re-enter', () => {
  const d = tick({
    meta: { SOXL: { stoppedOut: true }, TQQQ: { tpCount: 2 }, TECL: { tpCount: 1 } },
  });
  assert.deepEqual(d.orders.map((o) => o.symbol), ['TECL']);
});

test('day locked by a session guard blocks re-entry all session', () => {
  const d = tick({ dayLocked: true });
  assert.equal(d.orders.length, 0);
  assert.ok(d.notes.some((n) => n.includes('day locked')));
});

test('fill plan exhaustion blocks entries at 36 fills', () => {
  assert.equal(tick({ fillsSoFar: RULES.plannedFills }).orders.length, 0);
  assert.ok(tick({ fillsSoFar: RULES.plannedFills - 3 }).orders.length > 0);
});

test('tranche qty is whole shares near 4% of equity', () => {
  assert.equal(trancheQty(100_000, 40), 100);
  assert.equal(trancheQty(100_000, 133), 30);
  assert.equal(trancheQty(100_000, 0), 0);
});

test('order tags are mf1.<commit8>.<n> and validated', () => {
  assert.equal(orderTag('491a3d9a', 7), 'mf1.491a3d9a.7');
  assert.throws(() => orderTag('XYZ', 1));
  assert.throws(() => orderTag('491a3d9a', 0));
});

test('order body carries venue-mandatory asset_class and time_in_force', () => {
  // Round 2 omitted both and the venue refused the first scheduled
  // order HTTP 400 at 22:03 WIB on 24 Dec 2026. Pin the full schema.
  const body = orderBody(
    { symbol: 'SOXL', side: 'buy', qty: 100, reason: 'momentum-entry' },
    orderTag('aebc5280', 1),
  );
  assert.deepEqual(body, {
    symbol: 'SOXL',
    side: 'buy',
    type: 'market',
    asset_class: 'stock',
    time_in_force: 'day',
    qty: '100',
    client_order_id: 'mf1.aebc5280.1',
  });
  const sell = orderBody(
    { symbol: 'TQQQ', side: 'sell', qty: 50, reason: 'close-flatten' },
    orderTag('aebc5280', 2),
  );
  assert.equal(sell.asset_class, 'stock');
  assert.equal(sell.time_in_force, 'day');
  assert.equal(sell.qty, '50');
  assert.match(sell.client_order_id, /^mf1\.[0-9a-f]{8}\.\d+$/);
});

test('bind nonce is deterministic mf1: plus 40 base32 chars', () => {
  const a = bindNonce('predicted-stocks-week-01', 'acct1', 'agt_x');
  assert.equal(a, bindNonce('predicted-stocks-week-01', 'acct1', 'agt_x'));
  assert.match(a, /^mf1:[a-z2-7]{40}$/);
  assert.notEqual(a, bindNonce('predicted-stocks-week-01', 'acct2', 'agt_x'));
  assert.equal(base32Lower(Buffer.from([0xff])), '74');
});

test('PREDICTED.json shape check catches mismatched receipt', () => {
  const good = {
    handle: 'slur-hunter-equity-momentum',
    order: {
      id: 'ord_1', client_order_id: 'mf1:abc', symbol: 'BTC-USD',
      type: 'limit', side: 'buy', filled_qty: '0',
    },
    receipt: { client_order_id: 'mf1:abc', order_id: 'ord_1', body_hash: 'h', signature: 's' },
  };
  assert.deepEqual(checkPredicted(good), []);
  const bad = structuredClone(good);
  bad.receipt.order_id = 'ord_2';
  assert.ok(checkPredicted(bad).length > 0);
});
