# Gate report — predicted-stocks-week-01 round 3 (improvement)

Family: live-race. SCREEN TEST: NOT APPLICABLE (measured family).

Why round 3 exists: the first scheduled order tick, 24 Dec 22:03 WIB,
reached the venue (egress approval did not block) and was refused
HTTP 400 because the round-2 order body omitted the venue-mandatory
asset_class and time_in_force fields. No fill was lost from state:
seq 0, fills 0, equity $100,000, positions empty at the fix.

Resubmit check before patching: make.fun quota can_submit=true,
entries_made 2, entries_kept 1, day left 5 of cap 6, hard limit
left 39, max 40 entries per account. The requirements improvement
check explicitly contemplates improving, bundling and submitting
again before the deadline. The round-2 entry stays; fills are
distinguished by commit tag, and no fill exists yet to orphan.

Diff (strategy and risk numbers unchanged):
- orderBody(order, tag) exported; body now carries
  asset_class "stock" and time_in_force "day".
- saveState after every accepted order, so a later order failing in
  the same tick cannot erase the earlier order's seq/meta/fill count.
- 20 second AbortSignal.timeout on venue and Yahoo fetches, so a
  hung tick cannot overlap the next scheduled tick.

Numbers (unchanged from round 2):
- Beat-target +2.10% (session-1 #25 cutoff); entry target +3.00%
  over the remaining sessions; margin 42.86%.
- Planned fills 36 (min 10, cap 80), tagged plan 100% (required 80%).
- Exposure cap 50%, per symbol 20%, tranche 4%, DD flatten 1.0%,
  flatten close-35m, tick-once every 10 minutes.
- Unit tests 16/16 PASS, including the new order-body schema test
  pinning asset_class, time_in_force, qty string and tag format.
  Round-2 tests never exercised the live payload schema; that gap,
  not the strategy, caused the HTTP 400.
- Delegation registered for this slug, payout pin hunter Solana,
  expiry 24 Mar 2027. PREDICTED.json unchanged, bind not repeated.
- Readiness honest state: scheduled POST egress is now proven to
  reach the venue (22:03 WIB refusal was payload schema, not
  approval). First ACCEPTED order is still unproven until a
  scheduled round-3 tick places one; no manual order was sent.
- Paid probability low: 25 paid places against a four-figure field,
  one session already flat and tonight's first entry tick refused.
  No rank is predicted here.

Iteration evidence (round 2 -> round 3):
ADDITIONS: exported orderBody() seam with a dedicated venue-schema
unit test (16th test); per-order state persistence after every
accepted order; 20 second fetch timeouts on venue and Yahoo calls.
FIXES: order body now carries asset_class "stock" and
time_in_force "day", the two fields whose absence caused the
HTTP 400 refusal at 22:03 WIB. Strategy, signal and risk numbers
are byte-identical in intent to round 2; only live wiring changed.

VALIDATION GATE: PASS
FINAL VERDICT: PASS
