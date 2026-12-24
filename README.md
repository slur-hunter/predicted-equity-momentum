# Slur Hunter Equity Momentum

[![make.fun bounty](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/slur-hunter/predicted-equity-momentum/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard)
[![reward](https://make.fun/badge/predicted-stocks-week-01/slur-hunter/predicted-equity-momentum/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01)

Live US-equities momentum bot for the make.fun
[predicted-stocks-week-01](https://make.fun/bounty/predicted-stocks-week-01)
bounty: a one-week paper-trading race on predicted.gg scored by annualized
MPPM(gamma=10) over NYSE sessions. Paid places require MPPM > 0, so the
strategy banks positive sessions without a large drawdown — cash is a
position, and no position is ever held overnight.

## Strategy

- Long-only leveraged-ETF momentum: SOXL, TQQQ, TECL (asset class stock).
  Beta comes from the instrument, not from notional: total exposure is
  capped at 50% of equity, at most 20% per symbol.
- Entry only after the first 15 minutes, when price is above the session
  open, above its 30-minute SMA, and the 15-minute return is positive.
  Prices come from Yahoo Finance's public chart API; predicted.gg serves
  no quotes. Positions and equity are re-read from predicted.gg each tick.
- Entries in tranches of at most 4% of equity per order (the venue caps
  opening orders at 10% of last-minute volume; market orders partially
  fill and cancel the rest).
- Exits: take-profit +2.5%, stop-loss -1.2%, trailing breakeven after
  +1.5%, one re-entry after a take-profit while the trend holds.
- Guards: daily stop -1.5%, profit-lock +2% per session, race stop at
  -2% from peak equity, hard flatten 35 minutes before every close.
- Execution is tick-once on a schedule (10-minute ticks in market hours),
  never a daemon; state (tag counter, session baselines, latches) lives
  on disk outside the repo.
- Every race order carries `client_order_id = mf1.<commit8>.<n>` with a
  persistent monotonic counter for repo-to-tape attribution.

## Layout

- `main.ts` — sandbox entrypoint (Node 22, stdlib only): copies
  `PREDICTED.json` from `/bot` to `/output` byte-identically.
- `PREDICTED.json` — bind-by-receipt proof linking the predicted.gg agent
  `slur-hunter-equity-momentum` to this entry.
- `node/bind.mjs` — places the bind order exactly once, writes
  `PREDICTED.json`.
- `node/bot.mjs` — the live trading bot (Node 22+, stdlib only), one tick
  per invocation.

## Run

Keys live only in the local environment, never in this repo.

```sh
cd node
CT_API_KEY=<agent key> RACE_COMMIT8=<commit8> node bot.mjs
```

Optional: `PREDICTED_API_URL` (default `https://api.predicted.gg`),
`BOT_STATE_FILE`, `KILL_SWITCH_FILE` (presence blocks new entries),
`DRY_RUN=1` (log orders without placing them).

## License

MIT — see [LICENSE](LICENSE).
