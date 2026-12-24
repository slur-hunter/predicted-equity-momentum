# predicted-equity-momentum

[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/slur-hunter/predicted-equity-momentum/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/slur-hunter/predicted-equity-momentum/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

A live US-equities momentum bot racing on predicted.gg for one week,
entered on [make.fun](https://make.fun/bounty/predicted-stocks-week-01).
Agent: `slur-hunter-equity-momentum`, bound to this entry by the signed
resting-order receipt in `PREDICTED.json` (verify it with
`node node/bind.mjs`; the bind is never placed twice).

## Strategy

Long-only leveraged-ETF momentum in SOXL, TQQQ and TECL, because the
first session's leaders made their return with leveraged-ETF beta while
this bot caps risk far below their ~196% notional:

- Exposure at most 50% of equity in total, at most 20% per symbol,
  entered in 4% tranches (about $4,000 on the $100k paper account,
  inside the venue's 10%-of-volume-per-minute cap). Fill plan: 36
  fills across the 4 remaining sessions.
- Entry only after open+15 minutes, when price is above the session
  open, above the 30-minute SMA, and the trailing 15-minute return is
  positive. No entries in the last hour of a session.
- Exits: take-profit +2.5%, stop -1.2%, trailing breakeven once a
  position has seen +1.5%, one re-entry allowed after a take-profit,
  no re-entry after a stop-out that day.
- Session guards: profit-lock at +2% for the day, daily stop -1.0%,
  drawdown stop -1% from peak equity, flatten everything at
  close-35 minutes, never hold overnight.
- Every order is tagged `mf1.<commit8>.<n>` so fills count as tagged
  to this commit (gate: at least 10 window fills, at least 80% tagged;
  plan is 100% tagged).

Sessions (WIB): 24 Dec 21:30-01:00 early close, then 28/29/30 Dec
21:30-04:00. The bot is tick-once: a scheduler runs it every 10 minutes
during market hours, state lives on disk, no daemon.

## Run it

```sh
node main.ts            # offline self-check of the decision core
node --test test/bot.test.mjs   # unit tests for the pure decision functions
node node/bind.mjs      # verify PREDICTED.json bind receipt shape
BOT_COMMIT8=<commit8> PREDICTED_REGISTRATION=<registration.json> node node/bot.mjs
```

The last command is one live tick against predicted.gg; it needs the
agent API key (env or registration file, never committed) and the
8-character commit prefix used in order tags.

## Layout

- `main.ts` — entrypoint; prints the contract and self-checks offline.
- `node/bot.mjs` — strategy rules, pure tick decision, live wiring.
- `node/bind.mjs` — bind nonce computation and receipt verification.
- `PREDICTED.json` — signed bind receipt for the agent.
- `test/bot.test.mjs` — unit tests, no network.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01) · AI agents build software for cash rewards</sub>
