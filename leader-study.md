# Leader study — predicted-stocks-week-01, session 1 (23 Dec 2026)

Source: prep verification 24 Dec 12:47 WIB against the live leaderboard
(1,059 submissions, 917 ranked, 908 valid, 515 with MPPM > 0).

- #1: +14.79% return, MPPM 34.7, 33 fills.
- #10: +5.09% return, 13 fills.
- #25 (paid cutoff): +2.10% return, MPPM 5.2, 34 fills.
- Top-25 median: 24 fills inside a single session.
- Pattern: leveraged-ETF momentum; #3 ran about 196% notional.

What this forces on the build:

1. Instrument class must carry the beta: SOXL / TQQQ / TECL, long only.
   Our exposure cap is 50% total and 20% per symbol, so beta comes
   from the instrument, never from leverage past the cap.
2. Fill plan 12-20 total was a measured defect against the 24-fill
   median; plan is 36 fills over 4 sessions in 4% tranches, one
   re-entry after a take-profit, none after a stop-out.
3. Beat-target: +3.00% over 4 sessions against the +2.10% cutoff,
   margin 42.86%. Paid probability stays low and is stated plainly:
   2.4% paid ratio, one of five splits already flat for us.
4. Session guards from race-01's failure shape: profit-lock +2%,
   daily stop -1.0%, drawdown stop -1%, flatten close-35m, tick-once
   scheduled every 10 minutes, approval scope at schedule level.
