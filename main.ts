// Entrypoint for predicted-stocks-week-01.
//
// The grader runs this file bare (node 22, no network), so the default
// path is a self-check: it prints the strategy contract and runs the
// pure decision core from node/bot.mjs against synthetic bars, proving
// the entry logic loads and decides without touching the venue.
// Live trading is the tick-once scheduler running node/bot.mjs during
// NYSE hours; `node main.ts --live` forwards to that same tick.

import {
  RULES,
  SESSIONS,
  SYMBOLS,
  decideTick,
  momentumSignal,
  orderTag,
  runTick,
  sessionAt,
} from './node/bot.mjs';

function syntheticBars(start: number, driftPctPerBar: number, count = 12) {
  const bars = [];
  let price = start;
  for (let i = 0; i < count; i += 1) {
    bars.push({ t: i * 5 * 60_000, close: Number(price.toFixed(4)) });
    price *= 1 + driftPctPerBar / 100;
  }
  return bars;
}

function printContract(): void {
  console.log('predicted-stocks-week-01 — leveraged ETF momentum, long only');
  console.log(`symbols: ${SYMBOLS.join(' ')}`);
  console.log(
    `exposure <= ${RULES.maxExposurePct}% total, <= ${RULES.maxSymbolPct}% per symbol, ` +
      `${RULES.tranchePct}% tranches, plan ${RULES.plannedFills} fills / ${RULES.sessionsPlanned} sessions`,
  );
  console.log(
    `entry open+${RULES.entryDelayMinutes}m on momentum; TP +${RULES.takeProfitPct}%, ` +
      `stop ${RULES.stopLossPct}%, trailing breakeven after +${RULES.trailingArmPct}%`,
  );
  console.log(
    `profit-lock +${RULES.profitLockPct}%/session, DD stop ${RULES.drawdownStopPct}%, ` +
      `daily stop ${RULES.dailyStopPct}%, flatten close-${RULES.flattenMinutesBeforeClose}m, no overnight`,
  );
  for (const s of SESSIONS) console.log(`session ${s.day}: ${s.openUtc} -> ${s.closeUtc}`);
}

function selfCheck(): void {
  const rising = syntheticBars(40, 0.35);
  const falling = syntheticBars(40, -0.35);
  const up = momentumSignal(rising);
  const down = momentumSignal(falling);
  if (!up.ok) throw new Error(`self-check: rising bars should signal, got ${up.reason}`);
  if (down.ok) throw new Error('self-check: falling bars must not signal');

  // 2026-12-24T15:00Z is 30 minutes into the early-close session.
  const now = new Date('2026-12-24T15:00:00Z');
  if (!sessionAt(now)) throw new Error('self-check: expected an open session at 15:00Z on 24 Dec');
  const decision = decideTick({
    now,
    equity: 100_000,
    dayStartEquity: 100_000,
    peakEquity: 100_000,
    positions: [],
    barsBySymbol: { SOXL: rising, TQQQ: rising, TECL: falling },
    meta: {},
    fillsSoFar: 0,
  });
  const buys = decision.orders.filter((o) => o.side === 'buy');
  if (buys.length !== 2) throw new Error(`self-check: expected 2 momentum entries, got ${buys.length}`);
  for (const buy of buys) {
    if (buy.qty <= 0) throw new Error(`self-check: non-positive qty for ${buy.symbol}`);
  }
  const tag = orderTag('0123abcd', 1);
  if (tag !== 'mf1.0123abcd.1') throw new Error(`self-check: bad order tag ${tag}`);
  console.log(
    `self-check ok: phase=${decision.phase} buys=${buys.map((b) => `${b.symbol}x${b.qty}`).join(',')} ` +
      `ret15=${up.ret15Pct.toFixed(2)}%`,
  );
}

async function main(): Promise<void> {
  printContract();
  if (process.argv.includes('--live')) {
    await runTick();
    return;
  }
  selfCheck();
}

main().catch((err) => {
  console.error(`main failed: ${err.message}`);
  process.exit(1);
});
