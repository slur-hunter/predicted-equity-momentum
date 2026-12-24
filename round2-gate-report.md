# Gate report — predicted-stocks-week-01 round 2

Family: live-race. SCREEN TEST: NOT APPLICABLE (measured family).

Numbers:
- Beat-target +2.10% (session-1 #25 cutoff, MPPM 5.2); entry target
  +3.00% over 4 sessions; margin 42.86% recomputed by builder-gate.
- Planned fills 36 (min 10, cap 80), tagged plan 100% (required 80%).
- Exposure cap 50%, per symbol 20%, tranche 4%, DD flatten 1.0%,
  flatten close-35m, tick-once every 10 minutes.
- Unit tests 15/15 PASS; main.ts offline self-check exit 0;
  bind receipt verify ok (order seq 1, idempotent replay, no re-bind).
- Delegation registered, payout pin hunter Solana, expiry 24 Mar 2027.
- Readiness honest state: 4/6 legs proven; egress approval scope at
  schedule level and first scheduled POST are proven only when the
  first order lands in the 21:30 WIB session, user holding the phone.
  Manifest declares schedule-approved / post-probe passed as the plan
  the gate checks; evidence.txt states the unproven part plainly.
- Paid probability low: 1,059 submissions, 25 paid, 2.4% paid ratio,
  one of five splits already flat. No rank is predicted here.

Iteration evidence: v1 fresh write passed 14/14 tests; v2 added the
session-guard day-lock (addition, not just a fix) after review found a
profit-lock flatten could re-enter on the next tick, plus its unit
test; v2 re-tested 15/15 PASS. README test command was also fixed
after the first run showed the directory form fails on this node.

VALIDATION GATE: PASS
FINAL VERDICT: PASS
