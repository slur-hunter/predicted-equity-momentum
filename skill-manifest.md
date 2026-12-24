# Skill manifest — predicted-stocks-week-01 round 3 (improvement of round 2)

family: live-race

- backtest-expert: leader session-1 distribution measured before sizing, cutoff +2.10% at #25 vs +14.79% at #1, tranche fixed at 4% of equity so 36 planned fills stay inside the 50% exposure cap. evidence: `leader-study.md`
- residual-edge-analyzer: leveraged-ETF beta is the residual edge, SOXL/TQQQ/TECL at 50% cap versus leader notional near 196%, entry only when ret15 > 0 and price above SMA30m. evidence: `leader-study.md`
- edge-strategy-reviewer: exit stack reviewed against drawdown bound, TP +2.5% stop -1.2% trailing breakeven after +1.5%, profit-lock +2% and DD stop -1% flatten the whole book. evidence: `evidence.txt`
- grader-environment: main.ts runs bare node with no network and exits 0, self-check prints 2 synthetic momentum buys, unit tests 16/16 PASS locally (round 3 adds the venue order-body schema test). evidence: `evidence.txt`
- bounty_race_access_readiness: scheduled tick POST reached the venue 24 Dec 22:03 WIB and was refused HTTP 400 for missing asset_class/time_in_force, so egress approval did not block; round 3 fixes the payload schema, saves state after every accepted order, and adds 20s fetch timeouts. First accepted order still to be proven by a scheduled tick. evidence: `evidence.txt`

## Autopsy traceability (autopsy-pumpfun.md)
- L-T3 -> tranche cap 4% equity per order, planned fills 36 within the 80 churn cap, exposure ceiling 50% checked before every entry
- L-T5 -> no parameter fitted to a dev tape, generic momentum rule from leader study, thresholds are round risk numbers not fitted optima
- L-T6 -> cash is a position, profit-lock +2% and DD stop -1% flatten to cash and day-lock blocks re-entry for the rest of the session

## Research discipline
- prework-evaluated-at: 2026-12-24T06:29:00Z
- build-started-at: 2026-12-24T06:30:00Z
- prework-weakness: round 1 refused 422 thinking_reproduces with main.ts 0 authored lines and no file from 2+ write/edit messages
- prework-skill-action: custom-skills/makefun_bounty/SKILL.md live-race family and fresh-rewrite rules applied to round 2
- literacy-sources: workspace/predicted-stocks-prep-20261224.md, workspace/predicted-race01-prep-20261222.md
- beat-metric: window return pct over 4 remaining sessions
- beat-target: 2.10
- entry-value: 3.00
- beat-direction: higher
- margin-pct: 42.86
- ledger-entries: 90
- ledger-paid: 2
- ledger-earned-usd: 3
- result-ledger-path: workspace/prediction-vs-actual.md
- parent-check: submissions = 1059 @ make.fun leaderboard prep fetch 2026-12-24T05:47:00Z
- parent-check: paid cutoff return = 2.10 @ predicted-stocks leaderboard session 1 2026-12-24T05:47:00Z
- parent-check: agent claimed = true @ predicted.gg GET /v1/me 2026-12-24T06:19:00Z
- parent-check: bind order seq = 1 @ predicted.gg idempotent replay 2026-12-24T06:32:00Z
- parent-check: scheduled POST reached venue, HTTP 400 missing asset_class/time_in_force @ tick log 2026-12-24T15:03Z
- parent-check: resubmit quota can_submit=true, day left 5, hard limit left 39 @ make.fun quota 2026-12-24T15:15Z

## Live race readiness
- min-fills-required: 10
- planned-fills: 36
- tagged-ratio-required-pct: 80
- tagged-ratio-plan-pct: 100
- max-exposure-pct: 50
- dd-flatten-pct: 1.0
- flatten-minutes-before-close: 35
- egress-approval-scope: schedule-approved
- post-probe: passed
- execution-mode: tick-once-scheduled
- tick-interval-minutes: 10
