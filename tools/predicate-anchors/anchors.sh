#!/usr/bin/env bash
# A5's attribution anchors, checked in isolation and without compiling anything.
#
# WHY THIS IS A SEPARATE, FAST TARGET (WI-B4, closing WI-B2a's ask).
#
# The anchors are LINE NUMBERS recorded in `src/core/dst_attribution_table.ail`,
# and any edit that adds or removes a line above one of them moves it. The only
# thing that noticed was `make attribution_table`, which sits deep inside
# `make dst` — and for the whole of Milestone B `make dst` exited 2 before
# reaching it. Nine of the ten anchors were stale at HEAD and nothing said so;
# absent read identically to unchanged, one level above where WI-B1 and WI-B3
# found the same shape.
#
# WI-B2a's repair tool carried a line-count assertion for exactly this reason —
# it refused a `session.ail` rewrite that would have gone 2962 -> 2961 and
# silently moved two anchors — but it lived in a scratchpad script that died
# with its session. This is that guard's durable home, and it is stronger than a
# line COUNT: a count only catches edits that change the total, while this reads
# the anchored lines themselves, so a one-line insertion balanced by a one-line
# deletion above an anchor is caught too.
#
# Run it after any mechanical edit to session.ail, tool_phase.ail, stub_step.ail
# or ext/runtime.ail. It compiles nothing and takes milliseconds, which is the
# point: a guard you can afford to run every round is a guard that runs.
#
# `make attribution_table` sources the same list, so there is exactly one copy.
set -uo pipefail
cd "$(dirname "$0")/../.."

fail=0
check() {
  if sed -n "$2p" "$1" | grep -q -- "$3"; then
    echo "  ✓ $1:$2 still $4"
  else
    echo "  ✗ $1:$2 no longer $4 — the attribution table describes a site that moved"
    echo "      expected to find: $3"
    echo "      actual line:      $(sed -n "$2p" "$1")"
    fail=1
  fi
}

echo "attribution anchors:"
# PLAN-003 P1 PART 4 RE-BASELINED ALL EIGHT STALE ANCHORS AT ONCE, AND IT IS THE
# FIRST RE-BASELINE IN THIS FILE'S HISTORY THAT DISPOSES OF A BACKLOG RATHER THAN
# OF ITS OWN DRIFT. PLAN-003 §0.2 chose the one-re-issue path deliberately: P1
# moves anchors in three of its six commits (Parts 2, 3 and 4), and re-baselining
# each would have re-issued the three profiles four times over a fortnight for a
# set of sites that never changed. Parts 2 and 3 therefore RECORDED their drift
# in their commit messages and did not re-baseline; this is where the bill comes
# due, and the eight pins move together:
#
#   src/core/session.ail    1164 -> 1205, 1423 -> 1464, 1529 -> 1576  (+41, +41, +47)
#                           3016 -> 3352, 3126 -> 3466                (+336, +340)
#   src/core/tool_phase.ail  317 -> 388,   318 -> 389,   413 -> 484   (all +71)
#
# The two session offsets differ because the drift is cumulative and not uniform:
# +41 above the first three is P1's imports and type comments; the last two sit
# below `c2_final_state`, `c2_continuation` and `c2_suspend`, which Part 4 adds.
# THE `3016`/`3126` PINS WERE ALREADY 93 LINES STALE at PLAN-003's grounding
# revision `97827bf` (the sites were at :3109 and :3219 there), so their move is
# not this part's alone.
#
# THE tool_phase.ail ANCHORS ARE NOT PLAN-003'S AT ALL. Nothing in P1 edits that
# file. `8980ba6` (PLAN-001 live-run fix 1) moved them by inserting the truncated-
# argument branch above the scratchpad guard, and §0.1 recorded them as red at
# `97827bf` without an owner. They are disposed of here because a partial
# re-baseline is what the +2 note above already had to learn not to do.
#
# THE D4 JUDGEMENT — "which site is 'the' attributed one" — WAS MADE, AND IT HAS
# THE SAME ANSWER IT HAD BEFORE. Evidence, not assertion:
#
#   * `grep -o 'clock_now.*' src/core/session.ail` over `git show 8c999f2:` (the
#     last re-baseline) and over the working tree is IDENTICAL — thirteen hits,
#     same text, same order. No clock site was added, removed, re-argued or
#     re-routed. `c2_suspend` reads no clock; it finalises through `c2_finalize`,
#     whose read is the `:1529 -> :1576` anchor and is unchanged.
#   * All five session.ail anchored expressions were compared line-for-line at
#     their new offsets against `8c999f2` and are BYTE-IDENTICAL.
#   * `tool_phase.ail:318 -> :389` (`exec_scratchpad_cell_ws`) and `:413 -> :484`
#     (`ports.clock_now(handle_world)`) are byte-identical too.
#   * `tool_phase.ail:317 -> :388` IS THE ONE LINE THAT CHANGED, and it is
#     recorded as a change rather than as drift, exactly as WI-D20 recorded the
#     `handle_world` argument. It read
#         if is_scratchpad_tool_name(envelope.tool) && scratchpad_extension_active(rt) then {
#     and now reads `else if …` with the identical condition: `8980ba6` inserted
#     a branch AHEAD of it in the same chain. Same predicate, same call, same
#     hook, same attribution — what changed is what is tried first. The row's
#     necessity argument (D4's stated interprocedural gap, its named reviewer) is
#     untouched.
#
# WIDTH: TEN FILES, derived by the widened grep at the item rather than read off
# the edited file, per the rule above. `tool_phase.ail:318` is an anchor the four
# discovered-site fixtures pin, so this is the wide form and not the six-file one:
#
#   1.  this file                                (the check itself)
#   2.  src/core/dst_attribution_table.ail       (row 2 + 6 core sites + 2 test literals)
#   3.  scripts/dst/attribution_table_dst.ail    (omitted_site, head_inventory)
#   4.  src/core/dst_driver_only.ail             (v26 -> v27 + content hash)
#   5.  src/core/dst_driver_plus_no_ops.ail      (v15 -> v16 + content hash)
#   6.  src/core/dst_driver_plus_compose.ail     (v7  -> v8  + content hash)
#   7.  scripts/dst/driver_only_dst.ail          (discovered-site fixture)
#   8.  scripts/dst/driver_plus_no_ops_dst.ail   (discovered-site fixture)
#   9.  scripts/dst/driver_plus_compose_dst.ail  (discovered-site fixture)
#   10. scripts/dst/profile_definition_dst.ail   (discovered-site fixture)
#
# `src/core/session.ail` is the cause rather than a pin, in the sense the older
# notes mean it.

check src/core/ext/runtime.ail 199 'now()' "the ambient clock read attributed to test_dummy"
# 034 PLAN-001 W1.4 (2026-10-18) RE-BASELINED THESE TWO AND :484 BELOW,
# 388/389/484 -> 403/404/499, all +15 -- see the W1.4 note at the foot.
# #325 (2026-11-15) DID NOT MOVE THEM. It added one import above them, for
# `dispatch_tool_envelope`, which :404 now passes to `exec_scratchpad_cell_ws`
# so the scratchpad package imports nothing from src/. The edit is
# line-neutral, as PLAN-002 W2's was: `ToolPlanEntry, ToolPending` share a line
# in the phase_vocab import. :404 gains that one argument and calls the same
# function under the same guard, so no site is added, removed or re-routed.
check src/core/tool_phase.ail 403 'is_scratchpad_tool_name' "the mixed guard"
check src/core/tool_phase.ail 404 'exec_scratchpad_cell_ws' "the call attributed to scratchpad"
# WI-D16 RE-BASELINED the five session.ail anchors 881/1126/1232/2677/2787 ->
# 911/1160/1266/2711/2821, WI-D17 RE-BASELINED THEM AGAIN to
# 931/1185/1291/2736/2846, and WI-D18 A THIRD TIME to 965/1224/1330/2775/2885 —
# its three new ExtPorts.path_stat/dir_list/dir_make bridges added 34 lines
# inside `ext_ports_of` plus one on the import line. Each is the MECHANICAL drift this header describes
# and not the D4 judgement the failure message warns about: D16's widening of
# ExtPorts.tool_handle and its new ExtPorts.file_read seam added 30 and then 4
# lines inside `ext_ports_of`, and D17's ExtPorts.file_write/file_remove seams
# added 20 more plus 5 in the record literal — all above all five anchors. Each
# anchored expression was compared to `git show HEAD:` before and after and is
# character-identical, so no site changed identity, routing or attribution —
# only its offset. The table identity hash and driver_only_attribution_ref move
# with it.
#
# THREE ITEMS IN A ROW MAKES IT A LAW RATHER THAN A PATTERN: every seam added to
# ExtPorts lands inside `ext_ports_of`, which sits above all five anchors, so
# every Route B surface item re-baselines this list and re-issues both profiles.
# That is not a defect in the anchors — a line-number anchor is what makes the
# drift visible at all — but an item that plans for Route B should price it, and
# from WI-D17 onward the handoffs do.
#
# WI-D20 RE-BASELINED THE THREE tool_phase.ail ANCHORS, 313/314/373 ->
# 317/318/413, AND IT IS THE FIRST RE-BASELINE THAT IS NOT A ROUTE B SURFACE
# ITEM — so it is the exception the law above did not predict rather than another
# instance of it. WI-D19 showed a routing item can touch a driver file and NOT
# cascade, by making every edit line-count-neutral. This item could not: the
# `on_tool_handle` successor fix needs `src/core/ext_world`'s codec inside
# `tool_phase.ail`, and an IMPORT can only go above the anchors. Holding them
# would have meant compressing an unrelated import block to buy back four lines,
# which is the cosmetic edit `ext/runtime.ail:24` already had to make once; twice
# is a habit, and the anchors are an instrument while the dropped successor is a
# defect. Re-baselined deliberately, with the reason here.
#
# TWO OF THE THREE ARE PURE OFFSET DRIFT and were compared to `git show HEAD:`
# character by character: `is_scratchpad_tool_name` (313->317) and
# `exec_scratchpad_cell_ws` (314->318) are byte-identical, so no site changed
# identity, routing or attribution.
#
# THE THIRD CHANGED, AND IT IS RECORDED AS A CHANGE RATHER THAN AS DRIFT.
# `tool_phase.ail:373` read `ports.clock_now(world)`; :413 reads
# `ports.clock_now(handle_world)`. It is the same site, the same effect and the
# same routing — what moved is WHICH world it starts from, because a delegating
# `on_tool_handle` may now have advanced it. The anchor still checks `clock_now`
# and the attribution row's note says so.
#
# AND THE RE-BASELINE HAS NINE CONSUMER SITES, NOT SIX. WI-D20 updated six,
# believed it was done, and `make dst` found the other three — the "discovered
# site" fixtures in `scripts/dst/driver_only_dst.ail:75`,
# `driver_plus_no_ops_dst.ail:110` and `profile_definition_dst.ail:111`, which
# each carry their own literal copy of the attributed Process site so that the
# unaccounted-site rule has something to reject. They are invisible to a grep of
# `src/core/` and to a grep of the attribution table, which is how they were
# missed. The full set a moved anchor touches:
#
#   1. this file                                   (the check itself)
#   2. src/core/dst_attribution_table.ail          (the row + 3 test literals)
#   3. scripts/dst/attribution_table_dst.ail       (2 literals)
#   4. src/core/dst_driver_only.ail                (version + content hash)
#   5. src/core/dst_driver_plus_no_ops.ail         (version + content hash)
#   6-9. the three *_dst.ail discovered-site fixtures above
#
# The grep that finds all of them is
#   grep -rn 'tool_phase.ail", line: [0-9]' --include=*.ail .
# and it is written here because the cost of missing one is a full sweep.
#
# WI-D21 RE-BASELINED THE FIVE session.ail ANCHORS A FOURTH TIME,
# 965/1224/1330/2775/2885 -> 1061/1320/1426/2871/2981, ALL +96 — AND IT IS THE
# CHEAPEST EDIT THAT CAN CAUSE THIS. WI-D18's law was "every Route B SURFACE item
# re-baselines". WI-D20 found the first exception: a non-surface item does too if
# it needs a driver-side codec. THIS ITEM ADDED NO SEAM, NO IMPORT AND NO CODE AT
# ALL — it wrote a comment block inside `ext_ports_of`'s `tool_handle` closure,
# which sits above all five anchors, and that moved every one of them.
#
# So the law's real form is not about surfaces or codecs: ANY EDIT TO
# `ext_ports_of`, INCLUDING PROSE, RE-BASELINES THIS LIST AND RE-ISSUES BOTH
# PROFILES. An item whose whole deliverable is documentation must price the
# cascade exactly as a routing item does, and this one is the proof.
#
# All five were compared to `git show HEAD:` character by character and are
# byte-identical, so no site changed identity, routing or attribution — only its
# offset. The three `*_dst.ail` discovered-site fixtures are NOT touched by this
# one: they carry `tool_phase.ail:318`, which did not move. The nine-file set
# below is the cost of a tool_phase move; a session.ail-only move touches six.
#
# WI-D23 RE-BASELINED THE FIVE session.ail ANCHORS A FIFTH TIME,
# 1061/1320/1426/2871/2981 -> 1096/1355/1461/2906/3016, ALL +35 — the law above
# firing exactly as priced. The item put the typed exit code through the bridge:
# `tool_outcome_exit_code` (a new projection beside `tool_outcome_text`), the
# S15 re-tensing of the seam comment's expired scope clause, and the `tool_handle`
# closure's second output field all land at or above `ext_ports_of`, which sits
# above all five anchors. All five were compared to `git show HEAD:` character
# by character and are byte-identical — pure offset drift, no site changed
# identity, routing or attribution. The three `*_dst.ail` discovered-site
# fixtures carry `tool_phase.ail:318`, which did not move, so this is the
# six-file session.ail-only form, not the nine-file tool_phase form.
#
# WI-D24 RE-BASELINED SIX ANCHORS, NOT FIVE, AND THAT MAKES THE SIX-VERSUS-NINE
# RULE ABOVE WRONG AS STATED. The five session.ail anchors moved +15
# (1096/1355/1461/2906/3016 -> 1111/1370/1476/2921/3031) for the usual reason —
# the item edited `ext_ports_of`. But `src/core/ext/runtime.ail:190` ALSO moved,
# to 199, because the item added an import and its rationale to that file's
# header, and the fold is where the extension's identity is stamped.
#
# THE THREE DISCOVERED-SITE FIXTURES CARRY THE `ext/runtime.ail` ANCHOR TOO.
# WI-D21 recorded the nine-file form as "the price of a `tool_phase` move"; the
# real rule is that it is the price of moving ANY anchor those fixtures carry,
# and they carry two — `tool_phase.ail:318` AND `ext/runtime.ail:190`. So this
# item paid nine files with `tool_phase.ail` untouched, which the recorded law
# said could not happen. The grep that finds them all is the one below, widened:
#   grep -rn '\(session\|tool_phase\|ext/runtime\).ail", line: [0-9]' --include=*.ail .
#
# The anchored expressions were compared to `git show HEAD:` character by
# character — all six byte-identical, pure offset drift.
#
# WI-D25 MOVED TWO ANCHORS AND PAID FIVE FILES, WHICH NARROWS THE SIX-FILE FORM
# THE SAME WAY WI-D24 NARROWED THE NINE. `session.ail:2921 -> :2942` and
# `:3031 -> :3052`, both +21, from a comment re-tense and two `c2_finalize`
# argument swaps inside `c2_loop`'s `CallModel` arm. `ext_ports_of` was NOT
# edited, so `:1111`, `:1370` and `:1476` did not move — the first re-issue in
# this file's history where the five session anchors moved as a PROPER SUBSET.
#
# AND `scripts/dst/attribution_table_dst.ail` NEEDED NO EDIT, which is the part
# worth recording. Its only session anchor is `:1476` (in `omitted_site`), and
# its HEAD inventory is DERIVED — `head_inventory()` calls
# `unconditional_core_sites()` rather than copying it. So the six-file form is
# the price of moving an anchor that fixture PINS, not the price of moving a
# `session.ail` anchor at all. Moving only the two `provider.ports.clock_now`
# sites costs five: this file, `src/core/dst_attribution_table.ail`, both
# profiles (version + `content_hash`), and `src/core/session.ail` itself.
#
# THE RULE, STATED ONCE FOR ALL THREE MEASUREMENTS: the cascade's width is the
# set of files that PIN the anchors that moved, and it is derived by the widened
# grep above rather than by which source file was edited. D21 read it off the
# edited file and was wrong twice — nine when `tool_phase` was untouched (D24),
# six when `attribution_table_dst` was untouched (here).
#
# Both anchored expressions were compared to `git show HEAD:` character by
# character and are byte-identical: pure offset drift.
#
# WI-D27 MOVED NO ANCHOR AND WIDENED THE CASCADE ANYWAY, which is a shape none
# of the three measurements above covers. It added a THIRD profile
# (`driver_plus_compose`, S18's prediction: *"a third profile extends the list
# again with nothing naming it in advance"*), so every future re-baseline costs
# TWO more files than it did yesterday and no anchor had to move for that to
# become true. The list below is DERIVED, by the widened grep, and re-derived at
# the item — it is not appended to by hand:
#
#   $ grep -rn '\(session\|tool_phase\|ext/runtime\).ail", line: [0-9]' --include=*.ail .
#     scripts/dst/attribution_table_dst.ail        8
#     scripts/dst/driver_only_dst.ail              2
#     scripts/dst/driver_plus_compose_dst.ail      2   <- NEW at WI-D27
#     scripts/dst/driver_plus_no_ops_dst.ail       2
#     scripts/dst/profile_definition_dst.ail       2
#     src/core/dst_attribution_table.ail          12
#
# THE GREP FINDS THE NEW FILE, and that was VERIFIED rather than assumed: a new
# fixture that spelled its pins differently would be missed silently, which is
# D16's pin lesson and the reason this check is written down. The new script's
# `head_inventory()` carries `ext/runtime.ail:199` and `tool_phase.ail:318` in
# the same literal shape as its two predecessors', so it is inside the derivation
# rather than beside it.
#
# BOTH GREPS WERE RUN, because the record-form one above cannot see a STRING-form
# reference (`"src/core/ext/runtime.ail:199"` inside a `classify_site` call). The
# wider form is
#   grep -rn '\(session\|tool_phase\|ext/runtime\).ail[":][, ]*\(line: \)\?[0-9]'
# and it reports 5 hits in `driver_plus_compose_dst.ail` against the record
# form's 2. THE OTHER THREE ARE NOT ANCHORS: they are prose citations of
# `session.ail:1417`, `session.ail:939` and `tool_phase.ail:343` — the env-read
# sites the scenario's witness is derived from, the same class of citation
# `discovery_dst.ail` carries. They cost a comment re-tense when those sites
# move, not a profile re-issue, and they are named here so the next item does not
# have to re-decide which of the five are load-bearing.
#
# THE FULL SET A MOVED ANCHOR NOW TOUCHES IS ELEVEN FILES, not nine:
#
#   1.  this file                                   (the check itself)
#   2.  src/core/dst_attribution_table.ail          (the row + 3 test literals)
#   3.  scripts/dst/attribution_table_dst.ail       (2 literals)
#   4.  src/core/dst_driver_only.ail                (version + content hash)
#   5.  src/core/dst_driver_plus_no_ops.ail         (version + content hash)
#   6.  src/core/dst_driver_plus_compose.ail        (version + content hash)  NEW
#   7.  scripts/dst/driver_only_dst.ail             (discovered-site fixture)
#   8.  scripts/dst/driver_plus_no_ops_dst.ail      (discovered-site fixture)
#   9.  scripts/dst/driver_plus_compose_dst.ail     (discovered-site fixture)  NEW
#   10. scripts/dst/profile_definition_dst.ail      (discovered-site fixture)
#   11. src/core/session.ail (or whichever anchored source moved)
#
# The RULE stated above is unchanged and this item is its cheapest confirmation:
# the width is the set of files that PIN the anchors, so adding a pinning file
# widens the cascade with no anchor moving at all. An item whose deliverable is a
# profile must price this exactly as a routing item does.
#
# #160 RE-BASELINED THE FIVE session.ail ANCHORS A SIXTH TIME, and it is the
# first re-issue in this file's history caused by a COMMENT, not by a routing
# change. `1111 -> 1148`, `1370 -> 1407`, `1476 -> 1513` (all +37) and
# `2942 -> 2996`, `3052 -> 3106` (both +54). The two offsets are the two
# insertions the #160 fix made above them: ~37 lines of comment at
# `runtime_status_counts`, then ~17 more at `runtime_builtin` inside `c2_loop`'s
# RunTools arm, which sits between `:1513` and the two
# `provider.ports.clock_now` sites.
#
# THE D4 JUDGEMENT THE HEADER DEMANDS WAS MADE AND IS TRIVIAL HERE, which is
# stated rather than assumed because the header is right that it usually is not:
# the set of routed clock sites did not change. `grep -o 'clock_now(.*'` over
# `git show ce9b599:src/core/session.ail` and over HEAD is IDENTICAL, six sites
# and six, so no site was added, removed, re-argued or re-routed. All five
# anchored expressions were compared character-for-character and are byte-
# identical: pure offset drift, and "which site is 'the' attributed one" has the
# same answer it had before.
#
# ALL FIVE MOVED, so this is the ELEVEN-file form and not WI-D25's five: `:1513`
# is the anchor `attribution_table_dst.ail` pins, and the rule above says the
# width is the set of files that PIN the anchors that moved. Derived by the
# widened grep at the item, not read off the edited file.
#
# THE CAUSE IS WORTH RECORDING BECAUSE IT IS CHEAP TO REPEAT: a fix whose
# functional diff is four hunks re-issued three profiles, because thirty lines
# of comment above an anchor cost exactly what thirty lines of code do. That is
# not an argument against the comments — they carry the measurement the fix
# rests on — but an item that budgets "one function" should budget this too.

# MOT-130 RE-BASELINED THE FIVE session.ail ANCHORS A SEVENTH TIME, ALL +14 —
# `1148/1407/1513/2996/3106 -> 1162/1421/1527/3010/3120` — and it is the first
# re-issue in this file's history caused by a Z3 CONTRACT. #160 was the first
# caused by a comment; this one is eight lines of comment and six of `ensures` on
# `trace_sensitive_key` (session.ail:236), the trace redaction guard, which sits
# above all five.
#
# THE D4 JUDGEMENT WAS MADE: the routed clock set is unchanged. `grep -o
# 'clock_now(.*'` over `git show HEAD:src/core/session.ail` and over the working
# tree is IDENTICAL, six sites and six, and all five anchored expressions were
# compared character-for-character at their new offsets and are byte-identical.
# Pure offset drift; no site changed identity, routing or attribution.
#
# THE WIDTH WAS DERIVED, NOT READ OFF THE EDITED FILE, per the rule above. Both
# greps were run. The four discovered-site fixtures carry only
# `ext/runtime.ail:199` and `tool_phase.ail:318`, NEITHER of which moved, so they
# needed no edit — this is WI-D25's narrow form widened by WI-D27's third
# profile. The files that PIN the moved anchors are seven:
#
#   1. this file                                (the check itself)
#   2. src/core/dst_attribution_table.ail       (5 rows + 1 test literal)
#   3. scripts/dst/attribution_table_dst.ail    (1 literal, `:1513` in omitted_site)
#   4. src/core/dst_driver_only.ail             (v23 -> v24 + content hash)
#   5. src/core/dst_driver_plus_no_ops.ail      (v11 -> v12 + content hash)
#   6. src/core/dst_driver_plus_compose.ail     (v3  -> v4  + content hash)
#   7. src/core/session.ail                     (the contract itself)
#
# AND IT IS THE FIRST CAUSE THAT PLACEMENT CANNOT DODGE, which is the part worth
# recording. WI-D19 avoided the cascade by making every edit line-count-neutral,
# and WI-D20 rejected buying lines back as "a habit". A contract can do neither:
# it cannot be line-count-neutral, and every function in `session.ail` the SMT
# fragment can decide sits between :195 (`provider_api_model`) and :1772
# (`step_cost_millicents`) — above at least two anchors, so there is no free
# placement either. `session.ail` is therefore contract-frozen unless the item
# prices this, and contract adoption joins `ext_ports_of` edits as a class of
# item that must. Measured with `make verify_survey`.

# WI-C5 RETIRED the session.ail:878 anchor. `ext_unrouted_clock` no longer
# exists: widening ExtPorts.clock_now to thread the world token let
# ext_ports_of route that seam, so the site is not un-routed, it is GONE. Its
# replacement is :881 below, and it is checked as ROUTED rather than as ambient.
# ABI 7.0 RE-BASELINED THE FIVE session.ail ANCHORS AN EIGHTH TIME, ALL +2 --
# `1162/1421/1527/3010/3120 -> 1164/1423/1529/3012/3122` -- and the cause is the
# cheapest one yet: TWO IMPORT LINES. The exit-intent seam needs
# `src/core/ext/exit_manifest` and `src/core/ext/ctx_defaults` in `session.ail`,
# both at the top, above everything.
#
# THE FIFTH ANCHOR IS WHY THIS NOTE IS LONGER THAN THE CAUSE. Four of the five
# failed the check; `:1162` PASSED, and it was wrong. At +2 that line stopped
# being `let reading = p.clock_now(w0);` and became `let clock_now = func(w:
# ExtWorld) -> ExtClockReading ! {Clock} {` two lines above it -- a different
# expression that still contains the substring `clock_now`, so the grep matched
# and the anchor silently re-pointed. A green anchor that names the wrong line is
# the exact failure this file exists to prevent, and a partial re-baseline (the
# four that shouted) would have frozen it in place. Every anchor whose file moved
# was re-derived, not only the ones that complained.
#
# THE D4 JUDGEMENT WAS MADE: the routed clock set is unchanged. `grep -n
# 'clock_now'` over `git show cec2e25~1:src/core/session.ail` and over the
# working tree yields the same six sites, and all five anchored expressions are
# byte-identical at their new offsets. Pure offset drift; no site changed
# identity, routing or attribution. The exit-manifest publish reads no clock.
#
# THE WIDTH WAS MIS-PRICED FIRST, AND THE GATE CORRECTED IT -- recorded because
# the mistake is the useful part. This note first claimed a THREE-file cascade,
# reasoning that no FIXTURE-carried anchor moved: the four discovered-site
# fixtures hold `ext/runtime.ail:199` and `tool_phase.ail:318`, and neither did.
# That is true and it is not the rule. `make driver_only` answered
#
#     the attribution table was corrected and driver_only was not re-issued (D4)
#
# because the three profiles pin the TABLE -- version plus `content_hash` -- and
# not the anchors the table happens to hold. Correcting a row re-issues all
# three whether or not any fixture moved. This is the SIX-file form:
#
#   1. this file                                (the check itself)
#   2. src/core/dst_attribution_table.ail       (5 rows + 1 test literal)
#   3. scripts/dst/attribution_table_dst.ail    (1 literal, `:1527` in omitted_site)
#   4. src/core/dst_driver_only.ail             (v24 -> v25 + content hash)
#   5. src/core/dst_driver_plus_no_ops.ail      (v12 -> v13 + content hash)
#   6. src/core/dst_driver_plus_compose.ail     (v4  -> v5  + content hash)
#
# `src/core/session.ail` itself is the seventh in the sense the older notes mean
# it -- the edited contract -- but it is the CAUSE rather than a pin.
#
# The width claim is now DERIVED rather than argued: `make driver_only`,
# `make driver_plus_no_ops`, `make driver_plus_compose`, `make profile_definition`
# and `make attribution_table` were all run after the re-issue.
#
# AND THE PLACEMENT DODGE IS AVAILABLE HERE AND WAS DECLINED. Two imports could
# be squeezed onto existing lines to keep the file line-count-neutral, which is
# what WI-D19 did and WI-D20 called "a habit" rather than a technique. Paying the
# re-baseline once is cheaper than a `session.ail` whose import block is written
# for the anchor checker.

# THE 7.0 REVIEW MOVED TWO OF THE FIVE, +4 -- `3012/3122 -> 3016/3126`. The
# publish-before-`done` fix (review finding 4) added four lines inside
# `c2_loop`'s success arm, which sits between `:1529` and the two
# `provider.ports.clock_now` sites; the first three anchors did not move.
#
# ALL FIVE WERE RE-DERIVED ANYWAY, on the rule the +2 re-baseline above had to
# learn: an anchor that still matches is not an anchor that is still right.
# `grep -n 'clock_now'` was run over the working tree and each of the five
# expressions compared to its recorded text. Three were byte-identical at
# unchanged offsets; two moved by four and are byte-identical at the new ones.
#
# THE D4 JUDGEMENT: the routed clock set is unchanged, six sites and six. The
# exit-manifest publish reads no clock; it is ordered before a ledger emit and
# performs FS and Process work only.
#
# WIDTH: the six-file form again, for the reason the note above records -- the
# three profiles pin the TABLE, so correcting a row re-issues them whether or
# not a fixture-carried anchor moved. driver_only v25 -> v26, no_ops v13 -> v14,
# compose v5 -> v6.

# PLAN-003 P3 PART 3 RE-BASELINED THE FIVE session.ail ANCHORS A NINTH TIME, and
# it is the FIRST that disposes of two items' drift at once --
# `1206/1465/1577 -> 1422/1681/1793` (+216, +216, +216) and
# `3380/3494 -> 3884/4096` (+504, +602).
#
# THE LAST TWO WERE ALREADY STALE AT HEAD, and that is why their offsets are
# neither each other's nor the first three's. P1 Part 5 (`253438b`, D5/D6's loop
# identity and in-process resume) moved them to `3504`/`3686` and DID NOT
# re-baseline: PLAN-003 §0.2 prices P3's single re-issue at Part 3, where the
# emits and the `history_digest` field land, and Parts 1 and 2 of P3 each
# recorded the two as red-at-HEAD rather than paying for a second re-issue. So
# `3380 -> 3504` is P1 Part 5's and `3504 -> 3884` is this part's; the recorded
# +504 is the sum, and it is stated as a sum rather than presented as one move.
#
# THE +216 ABOVE THE FIRST THREE is this part's journal-class machinery in
# `session.ail`: the chain-digest type and its four helpers, the event builders
# (`c2_journal`, `c2_history_appended`, `c2_state_delta_event` and their two
# accumulators), the `history_digest` field on `C2LoopState`, and the comments
# that carry ADR-003 D1's chain decisions at the sites that implement them. All
# of it sits above `ext_ports_of`, because the loop state's type is declared at
# the top of the file and a field cannot be declared below the record that has
# it. THE PLACEMENT DODGE IS NOT AVAILABLE HERE at any price worth paying, which
# is the one new thing this note has to say: WI-D19 bought line-count neutrality
# by pairing edits onto existing lines and WI-D20 called that "a habit"; a
# record FIELD plus a type declaration plus nine emit sites cannot be made
# line-count-neutral by pairing, and P3 Part 1 already spent WI-D19's move once
# (on `mk_run_summary`) and said at the site that this part is where the bill
# comes due.
#
# THE D4 JUDGEMENT WAS MADE, and here is the evidence rather than the assertion:
#
#   1. `grep -o 'clock_now.*' src/core/session.ail` over `git show HEAD:` and
#      over the working tree is IDENTICAL -- thirteen hits, same text, same
#      order. No clock site was added, removed, re-argued or re-routed by this
#      commit or by `253438b` before it.
#   2. All five anchored expressions were compared line-for-line at their new
#      offsets and are BYTE-IDENTICAL:
#        `let reading = p.clock_now(w0);`
#        `let reading = ports.clock_now(env_id.next_state);`
#        `let reading = ports.clock_now(world);`
#        `let started = provider.ports.clock_now(derived.next_state);`  (x2)
#   3. The journal-class emits READ NO CLOCK. Every function this part adds is
#      `pure` except `c2_journal`, whose row is `! {IO, Trace}` -- it emits and
#      appends and does nothing else. `journal.chain_digest_after` and
#      `phase_vocab.canonical_message_frame` are pure. The twin's `at_ms` is the
#      seq precisely because a pure function has no clock.
#   4. `tool_phase.ail`, `stub_step.ail` and `ext/runtime.ail` are UNTOUCHED by
#      this commit, so their four anchors did not move and were re-derived
#      anyway, on the rule the +2 re-baseline had to learn: a green anchor is not
#      necessarily a right one.
#
# WIDTH: the SIX-file form, for the reason the WI-D27 note above records -- the
# three profiles pin the TABLE (version + `content_hash`), so correcting a row
# re-issues all three whether or not a fixture-carried anchor moved. The four
# discovered-site fixtures carry only `ext/runtime.ail:199` and
# `tool_phase.ail:318`, neither of which moved.
#
#   1. this file                                (the check itself)
#   2. src/core/dst_attribution_table.ail       (5 rows + 1 test literal)
#   3. scripts/dst/attribution_table_dst.ail    (1 literal, in `omitted_site`)
#   4. src/core/dst_driver_only.ail             (version + content hash)
#   5. src/core/dst_driver_plus_no_ops.ail      (version + content hash)
#   6. src/core/dst_driver_plus_compose.ail     (version + content hash)
#
# `src/core/session.ail` itself is the CAUSE rather than a pin.
#
# THERE IS A FOURTH PROFILE PINNING THE TABLE AND THIS FOOTER HAS NEVER SAID SO,
# which is drift found while paying this bill and recorded rather than quietly
# fixed. `src/core/dst_driver_plus_herdr.ail:129` holds a `herdr_attribution_ref`
# with `content_hash: sha256:eba3f47b...` — the value P1 Part 4 issued, TWO
# revisions ago (`f60c93e7` at the 013/021 merge, `c835675c` after it), so the
# profile has carried `the attribution table was corrected and this profile was
# not re-issued (D4)` since before this commit and carries it after. It was NOT
# re-issued here for the reason PLAN-003's standing rules give: `driver_plus_herdr`
# and `herdr_graded` are red at HEAD on the `motoko-ext-herdr` package's own seam
# (nine scripted calls reach the recorder, one arrives; three discovery findings;
# two profile-record rejections), measured byte-identical in a throwaway worktree
# at `d9a5694`, and re-issuing the ref would repair ONE of four red rows in a
# profile this part does not own. The count in the shouting block below still
# says THREE because three is what this commit re-issued; whoever repairs the
# herdr profile owns the fourth, and the width for a re-baseline taken while it
# is green is SEVEN files, not six.

# PLAN-003 P3 PART 4 MOVED NO ANCHOR, AND THAT IS WORTH RECORDING BECAUSE THE
# NOTE ABOVE SAYS THE DODGE WAS UNAVAILABLE TO PART 3. It was available here, and
# the difference is the shape of the edit rather than anyone's diligence: Part 3
# added a record FIELD, a type and nine emit sites, which cannot be made
# line-count-neutral by pairing; Part 4 adds ONE payload field and two imports.
# So `digests:` was paired onto the `digest:` line at the seed emit, the two
# `chain_digests_*` names onto the existing `chain_digest_after,` import line, and
# both rationales onto comment lines that were already there and already about the
# chain. In `src/core/ext/runtime.ail` the same budget was met the other way: the
# new `ext_set_digest` and its four helpers sit BELOW the attributed `now()` (they
# read no clock and have no reason to be above one), and the `std/crypto` import
# they need — the one line that had to go above it — was paid for by collapsing
# `loaded_extension_names` to the one-line `=` form. Net zero above line 199.
#
# WHY IT WAS WORTH THE TROUBLE: `ext/runtime.ail:199` is carried by SEVEN
# discovered-site fixtures, so moving it is the nine-file form, and PLAN-003 §0.2
# priced ONE P3 re-baseline, which Part 3 spent. A second re-issue of three
# profiles for a payload field would have been drift the plan never priced.

# PLAN-001 P1C RE-BASELINED THE FIVE session.ail ANCHORS A TENTH TIME --
# `1422/1681/1793/3884/4096 -> 1431/1690/1802/3893/4114` (+9, +9, +9, +9, +18).
# The drift is PLAN-001 P1B's (`ad558d0`): `runtime_status_json`'s
# `context_limit_source` field and its step-3 comment above the first anchor,
# the `ContextLimitResolved` emit at `run_v2_traced_from_seed` above the fourth,
# and the same record at the untraced entry above the fifth (hence +18). P1B
# recorded the move and left the gate to P1C on purpose, so the re-issue is paid
# ONCE for P1's session.ail edits rather than once per part.
#
# THE D4 JUDGEMENT, with the evidence: `grep -o 'clock_now.*'` over
# `git show ad558d0~1:src/core/session.ail` and over the tree is IDENTICAL
# (thirteen hits, same text, same order), and all five anchored expressions are
# byte-identical at their new offsets. No site was added, removed or re-routed.
#
# WIDTH: the six-file form. This file, `dst_attribution_table.ail` (5 rows + 1
# test literal), `attribution_table_dst.ail` (1 literal in `omitted_site`; its
# synthetic `:4242` "discovered by nobody" site is not an anchor and still names
# no live site), and the three profiles: driver_only v29 -> v30, no_ops v18 ->
# v19, compose v10 -> v11. `driver_plus_herdr` is NOT re-issued, for the reason
# the PLAN-003 P3 Part 3 note gives; it stays in DST_KNOWN_RED.

# PLAN-002 W2 RE-BASELINED THE FIVE session.ail ANCHORS AN ELEVENTH TIME --
# `1431/1690/1802/3893/4114 -> 1447/1706/1818/4012/4233` (+16, +16, +16, +119,
# +119). The drift is W2's own (ADR-002 D2/D3): `C2LoopState.open_waits` and its
# comment and the `StepState`/`WaitDescriptor` import line above the first three;
# above the last two, additionally the `c2_after_dp7` split into
# `c2_dp7_rejected_state`/`c2_dp7_approved_state`, `CandidateClass` and
# `classify_candidate`, and the `open_waits` field in every loop literal. The
# tool_phase.ail anchors (:388/:389/:484) did NOT move: W2's edits in that file
# above :484 were written line-neutral (joined onto existing lines), because
# :389 is also carried by four profile DST scripts.
#
# THE D4 JUDGEMENT, with the evidence: `grep -o 'clock_now.*'` over
# `git show 957c91e:src/core/session.ail` and over the tree is IDENTICAL
# (thirteen hits, same text, same order), and all five anchored expressions are
# byte-identical at their new offsets. No site was added, removed or re-routed.
#
# WIDTH: the six-file form again -- this file, `dst_attribution_table.ail` (5
# rows + 1 test literal), `attribution_table_dst.ail` (1 literal in
# `omitted_site`), and the three profiles: driver_only v30 -> v31, no_ops v19 ->
# v20, compose v11 -> v12. `driver_plus_herdr` is NOT re-issued (DST_KNOWN_RED).

check src/core/test/stub_step.ail 203 'now()' "the one ambient clock READ (declared UNROUTED core)"
# PLAN-002 W4 RE-BASELINED THE FIVE session.ail ANCHORS A TWELFTH TIME --
# `1447/1706/1818/4012/4233 -> 1471/1730/1842/4302/4523` (+24, +24, +24, +290,
# +290). The drift is W4's own (ADR-002 D2): `C2LoopState.park_ordinal`/
# `park_attempt` with their comment and `initial_park_ordinal` above the first
# three; above the last two, additionally `C2ResumeReset`'s cleared wait state,
# the park's pure helpers (`park_request_id`, `wake_matches`, `apply_wake`,
# `wake_message`, `both_open_msgs`), `CandidateAwaitWake` and
# `c2_await_wake_state`, the `Park` arm, and the two park fields in every loop
# literal. The tool_phase.ail anchors did NOT move (W4 does not edit that file).
#
# THE D4 JUDGEMENT, with the evidence: `grep -o 'clock_now.*'` over
# `git show 9430873:src/core/session.ail` and over the tree is IDENTICAL
# (thirteen hits, same text, same order), and all five anchored expressions are
# byte-identical at their new offsets. No site was added, removed or re-routed.
#
# WIDTH: the six-file form again -- this file, `dst_attribution_table.ail`,
# `attribution_table_dst.ail`, and the three profiles: driver_only v31 -> v32,
# no_ops v20 -> v21, compose v12 -> v13. `driver_plus_herdr` is NOT re-issued
# (DST_KNOWN_RED).

# 005 W1 RE-BASELINED THE FIVE session.ail ANCHORS A THIRTEENTH TIME --
# `1471/1730/1842/4302/4523 -> 1469/1728/1840/4142/4363` (-2, -2, -2, -160,
# -160) -- AND IT IS THE FIRST TIME THEY MOVED UP. The drift is the DP7
# verifier leaving core (005 ADR-001 Amendment 1, PLAN-finalize-policy-migration
# W1). WI-1 (`87e71186`) took `classify_candidate`'s two verification stages and
# `CandidateRejected`: 27 lines net, between `:1842` and the last two. WI-2
# (`7f7106db`) took two import lines from above all five, and the verifier and
# `c2_dp7_rejected_state` from between the third and the fourth: 131 lines net.
# WI-3 renamed in place and moved nothing. The plan priced ONE re-issue for W1,
# here at WI-9, so the anchors were red from WI-1 to this commit on purpose. All
# five failed the check; none re-pointed silently, which is the trap the ABI 7.0
# note records. The tool_phase.ail, ext/runtime.ail and stub_step.ail anchors
# did not move: W1 does not edit those files.
#
# THE D4 JUDGEMENT, with the evidence: `grep -o 'clock_now.*'` over
# `git show 86f2b817:src/core/session.ail` (the commit W1 is cut from) and over
# the tree is IDENTICAL (thirteen hits, same text, same order), and all five
# anchored expressions are byte-identical at their new offsets. No site was
# added, removed or re-routed. The verifier read no clock: no line W1 deleted
# from session.ail names one, and it reached the process through a direct
# `exec`, not through a port.
#
# WIDTH: EIGHT FILES, AND THE PLAN PRICED SIX. It read the six-file form off the
# PLAN-002 W4 note above, which leaves `driver_plus_herdr` out as
# DST_KNOWN_RED. That reason expired the day it was written: PINDH (`eba309c8`)
# re-issued the profile against the live table, and DST_KNOWN_RED is empty. So
# the fourth profile of the PLAN-003 P3 Part 3 footer has had an owner since
# then, and that footer's "SEVEN files, not six" is one short, because the
# herdr acceptance script spells the profile's version as a literal:
#
#   1. this file                                (the check itself)
#   2. src/core/dst_attribution_table.ail       (5 rows + 1 test literal)
#   3. scripts/dst/attribution_table_dst.ail    (1 literal, in `omitted_site`)
#   4. src/core/dst_driver_only.ail             (v34 -> v35 + content hash)
#   5. src/core/dst_driver_plus_no_ops.ail      (v23 -> v24 + content hash)
#   6. src/core/dst_driver_plus_compose.ail     (v15 -> v16 + content hash)
#   7. src/core/dst_driver_plus_herdr.ail       (v4  -> v5  + content hash)
#   8. scripts/dst/herdr_graded_dst.ail         (`driver_plus_herdr/4` -> `/5`, twice)
#
# MEASURED, NOT ARGUED. All four profile targets were green before the
# re-baseline. With files 1 to 6 done and 7 and 8 not, the first three were
# green and `make driver_plus_herdr` and `make herdr_graded` both exited 2 on
#
#     [attribution-identity-stale] ... D4 re-issues every referring profile
#
# With all eight, all four are green, and so are `profile_definition` and
# `attribution_table`. The grep that finds every profile that pins the table is
#   grep -n 'content_hash: "sha256:' src/core/dst_driver_*.ail
# and it has four hits. The message at the foot of this file says FOUR from
# this commit on.

# 005 W2 RE-BASELINED THE FIVE session.ail ANCHORS A FOURTEENTH TIME --
# `1469/1728/1840/4142/4363 -> 1465/1724/1836/4020/4203` (-4, -4, -4, -122,
# -160) -- UP AGAIN, AND THE LAST TWO BY DIFFERENT AMOUNTS. The drift is the
# persist nudge leaving core (005 ADR-001 Amendment 1, A5,
# PLAN-finalize-policy-migration W2). Measured commit by commit, from
# `da88a088`, the commit W2 is cut from:
#
#   W2-2 `b4bf4f12`  -1, -1, -1,  -99, -137   the policy
#   W2-3 `443a6139`  -3, -3, -3,  -20,  -20   the `nudges_used` counter
#   W2-4 `de07c2c2`   0,  0,  0,   -3,   -3   the `MOTOKO_PERSIST_RETRIES` read
#
# W2-2 took the `PersistNudge` import line from above all five; the nudge's
# helpers, `CandidateNudge`, its arm in `classify_candidate` and its arm in
# `c2_loop` from between the third and the fourth; and the exported
# `run_v2_session_traced_with_persist_retries`, 38 lines, from between the
# fourth and the fifth, which is why those two no longer move together. W2-3
# took three `nudges_used` lines from above all five and seventeen more, net,
# from between the third and the fourth: the field in thirteen more literals
# and four comment lines. W2-4 took three lines net from `session_policy_init`
# and the comment above it. W2-5 and W2-6 do not edit the file. The plan names
# no re-baseline for W2, so the anchors were red from W2-2 until this commit,
# which the operator ordered as a follow-up to W2-6. All five failed the check;
# none re-pointed silently. The tool_phase.ail, ext/runtime.ail and
# stub_step.ail anchors did not move (W2 does not edit those files) and were
# read again at their lines anyway.
#
# THE D4 JUDGEMENT, with the evidence: `grep -o 'clock_now.*'` over
# `git show da88a088:src/core/session.ail` and over the tree is IDENTICAL
# (thirteen hits, same text, same order), and all five anchored expressions are
# byte-identical at their new offsets. No site was added, removed or re-routed.
# The nudge read no clock: no line W2 deleted from or added to session.ail
# names one.
#
# WIDTH: THE EIGHT FILES OF THE W1 NOTE ABOVE, four profiles: driver_only v35 ->
# v36, no_ops v24 -> v25, compose v16 -> v17, herdr v5 -> v6, and
# `driver_plus_herdr/5` -> `/6`, twice, in scripts/dst/herdr_graded_dst.ail.
# The table's content hash goes `sha256:c7500943...` -> `sha256:0d4d166d...`.
#
# MEASURED AGAIN, IN THREE STEPS. Before the re-baseline the four profile
# targets and `herdr_graded` were green and `attribution_table` failed on the
# five anchors alone. With files 1 to 6 done, `anchors`, `attribution_table`
# and the first three profiles were green and `make driver_plus_herdr` and
# `make herdr_graded` both exited 2 on [attribution-identity-stale]. With file
# 7 done and file 8 not, both were green AND PRINTED `driver_plus_herdr/5 rests
# on it` FOR A PROFILE AT v6: no check compares the script's literal with
# `herdr_profile_version()`. File 8 is therefore a convention, kept at every
# re-issue since v1, and nothing goes red when it is forgotten.

# 005 W3 RE-BASELINED THE FIVE session.ail ANCHORS A FIFTEENTH TIME --
# `1465/1724/1836/4020/4203 -> 1463/1722/1834/3834/4013` (-2, -2, -2, -186,
# -190) -- UP A THIRD TIME. The drift is hybrid mode leaving core (005 ADR-001
# Amendment 2, PLAN-finalize-policy-migration W3). Measured commit by commit,
# from `d59c6a33`, the commit W3 is cut from:
#
#   W3-2 `3ea23319`  -2, -2, -2, -181, -181   the behaviour
#   W3-3 `3d21d9d3`   0,  0,  0,    0,    0   the wire event (file not edited)
#   W3-4 `ec567ac2`   0,  0,  0,   -5,   -9   the `hybrid_tools` parameter
#
# W3-2 took the `extract_bash` and `HybridBashExtracted` import lines from
# above all five, and 179 lines from between the third and the fourth:
# `synthesize_hybrid_bash_call`, `any_native_call`,
# `session_emitted_native_tool_call` and its test, 113 lines, and the hybrid
# branch of `c2_loop`, 66 net. W3-4 edits nothing above `:1904`, so the first
# three stayed. Between the third and the fourth it took the parameter's line
# from nine signatures and gave four lines back, where `mk_v2_ext_ctx` and
# `c2_continuation` now write `false` under a two-line comment: five net.
# Between the fourth and the fifth it took the line from four more signatures,
# which is why those two did not move together. The plan priced ONE re-issue
# for W3, here at W3-5, so the anchors were red from W3-2 to this commit on
# purpose. All five failed the check; none re-pointed silently. The
# tool_phase.ail, ext/runtime.ail and stub_step.ail anchors did not move (W3
# does not edit those files) and were read again at their lines anyway.
#
# THE D4 JUDGEMENT, with the evidence: `grep -o 'clock_now.*'` over
# `git show d59c6a33:src/core/session.ail` and over the tree is IDENTICAL
# (thirteen hits, same text, same order), and all five anchored expressions are
# byte-identical at their new offsets. No site was added, removed or re-routed.
# Hybrid mode read no clock: no line W3 deleted from or added to session.ail
# names one.
#
# WIDTH: THE EIGHT FILES OF THE W1 NOTE ABOVE, four profiles: driver_only v36 ->
# v37, no_ops v25 -> v26, compose v17 -> v18, herdr v6 -> v7, and
# `driver_plus_herdr/6` -> `/7`, twice, in scripts/dst/herdr_graded_dst.ail.
# The table's content hash goes `sha256:0d4d166d...` -> `sha256:38d8a67e...`.
# The plan's W3-5 says "the six-file form" again. It was written before W1 and
# W2 measured eight, and this item was handed out as eight.
#
# MEASURED A THIRD TIME, IN THE SAME THREE STEPS, WITH THE SAME ANSWERS. Before
# the re-baseline the four profile targets and `herdr_graded` were green and
# `attribution_table` failed on the five anchors alone. With files 1 to 6
# done, `anchors`, `attribution_table` and the first three profiles were green
# and `make driver_plus_herdr` and `make herdr_graded` both exited 2 on
# [attribution-identity-stale]. With file 7 done and file 8 not, both were
# green and printed `driver_plus_herdr/6 rests on it` for a profile at v7.
# File 8 is still a convention that no check enforces.

# 034 PLAN-001 W1.4 RE-BASELINED THE THREE tool_phase.ail ANCHORS --
# `388/389/484 -> 403/404/499`, all +15 -- AND IT IS THE CASCADE THE PLAN
# PRICED (PLAN-001 C1): W1.4 gives the harness's own fault messages the
# `fault` object (ADR-001 D2/D3), and all four builders sit above the guard:
# `denial_message` (+3: a two-line comment and the key), the `tool_fault`
# import (+1), `delegated_deferred_message` (+3), `tool_outcome_message`'s
# comment (+5), `tool_fault_message`'s key (+1) and
# `undecodable_arguments_message` (+2: comment and key). Compressing them onto
# existing lines was not taken: the profiles take one bump in W1 anyway
# (catalogue `/3`, W1.5), so this is where it is paid.
#
# THE D4 JUDGEMENT, with the evidence: the three anchored expressions were
# compared with `git show dd493a1a:src/core/tool_phase.ail` at :388/:389/:484
# and are byte-identical at their new offsets. No site was added, removed or
# re-routed: W1.4 adds no effect, only JSON keys to pure builders. The
# session.ail edit (`policy_denied_message` and its import) was written
# line-neutral, so the five session anchors did not move.
#
# WIDTH: the widened grep finds every pin of `tool_phase.ail:389`, so this is
# the wide form -- this file; `dst_attribution_table.ail` (2 rows, 3 test
# literals, 2 notes); `attribution_table_dst.ail` (3 literals); the five
# discovered-site fixtures `driver_only_dst.ail`, `driver_plus_no_ops_dst.ail`,
# `driver_plus_compose_dst.ail`, `profile_definition_dst.ail`,
# `herdr_graded_dst.ail`; the four profiles (driver_only v37 -> v38, no_ops v26
# -> v27, compose v18 -> v19, herdr v7 -> v8, each with the new content hash);
# and `driver_plus_herdr/7` -> `/8` in herdr_graded_dst.ail. The table's
# content hash goes `sha256:38d8a67e...` -> `sha256:8c5302b3...`.
# PR #357 (`e267f8a1`, 2026-12-12) RE-BASELINED THE SIX session.ail ANCHORS --
# `1463/1722/1834/3523/3834/4013 -> 1503/1762/1874/3563/3875/4081` (+40, +40,
# +40, +40, +41, +68). `e267f8a1` added `TurnCarry`, `empty_turn_carry`,
# `turn_carry_of_final`, `plan_turn_carry`, and `c2_initial_state_carrying`
# (+40 lines above the first four anchors), one parameter line above the fifth
# (+1 -> +41), and `run_v2_session_traced_carrying` above the sixth (+27 ->
# +68). PR #358 (`2ccc788b`) was line-neutral.
#
# THE D4 JUDGEMENT, with the evidence: `grep -oE 'clock_(now|sleep).*'` over
# `git show a3808a88:src/core/session.ail` and over HEAD is IDENTICAL, and all
# six anchored lines are byte-identical at their new offsets. No clock site was
# added, removed, or re-routed; `tool_phase.ail`, `ext/runtime.ail`, and
# `stub_step.ail` did not move.
#
# WIDTH: the eight-file form -- this file, `dst_attribution_table.ail` (6 rows +
# 1 test literal), `attribution_table_dst.ail` (1 literal in `omitted_site`),
# the four profiles (driver_only v39 -> v40, no_ops v28 -> v29, compose v20 ->
# v21, herdr v9 -> v10, each with the new content hash), and
# `driver_plus_herdr/9` -> `/10` (twice) in `herdr_graded_dst.ail`.
for l in 1503 1762 1874 3875 4081; do
  check src/core/session.ail "$l" 'clock_now' "a routed core clock site"
done
check src/core/tool_phase.ail 499 'clock_now' "the FIFTH routed core clock site (D4's table says four)"

# THE STREAM-RETRY BACKOFF (2026-12-06) ADDED TWO SITES, AND THIS ONE IS A TABLE
# CORRECTION, not a re-baseline: the first since WI-C5, and the first that adds
# rather than moves. `c2_loop`'s retry arm now waits through `Ports.clock_sleep`
# before it retries a failed model stream. The call is at `session.ail:3523`,
# the SEVENTH routed core site and the only one that is not a read; the live
# adapter's real `sleep` is at `stub_step.ail:204`, the second ambient site,
# declared UNROUTED beside `:203` with `make world_state` as its instrument.
#
# THE D4 JUDGEMENT, with the evidence: the edits to session.ail and
# stub_step.ail were written line-neutral, so none of the eight anchors above
# moved, and the anchored expressions are byte-identical against
# `git show d61630f1:` at the same offsets. `:204` is the line that closes the
# live `clock_now` closure, so the read at `:203` is still the only ambient one.
#
# WIDTH: this file; `dst_attribution_table.ail` (2 rows, 1 test literal, header
# notes 2 and 3); `profile_definition_dst.ail` (the second declaration, and the
# catalogue literal); the four profiles (driver_only v38 -> v39, no_ops v27 ->
# v28, compose v19 -> v20, herdr v8 -> v9, each with the new content hash and
# the second unrouted declaration); and `driver_plus_herdr/8` -> `/9` in
# herdr_graded_dst.ail. The same versions stand for the fault catalogue's move
# to `fault-catalogue/4` (one row's `logical_transition`).
check src/core/session.ail 3563 'st.provider.clock_sleep(' "the SEVENTH routed core clock site (the retry wait)"
check src/core/test/stub_step.ail 204 'sleep(ms)' "the live wait (declared UNROUTED core)"

if [ "$fail" -ne 0 ]; then
  echo
  echo "An anchor moved. Do NOT re-baseline it without deciding which site is 'the'"
  echo "attributed one — that is a D4 judgement with other consumers, and correcting"
  echo "the table re-issues every referring profile — FOUR of them since PINDH:"
  echo "bump driver_only_version, no_ops_version, compose_profile_version and"
  echo "herdr_profile_version (and its literal in scripts/dst/herdr_graded_dst.ail),"
  echo "and re-record all four attribution refs. The file sets are listed above."
  exit 1
fi
