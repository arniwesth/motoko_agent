#!/usr/bin/env bash
# ailang_test_named_skips.sh FILE [SKIPPED_TEST...]
#
# Runs `ailang test FILE` and passes when nothing failed, something passed, and
# every skipped test is one of the SKIPPED_TEST names given. Prints one ✓ line,
# or the reason and the failing lines.
#
# WHY. `ailang test` exits 1 when anything was skipped. A contract's `ensures`
# becomes a property, and AILANG derives property generators only for types
# declared in the same file. A contract on a function taking an IMPORTED type
# (std/ai's MediaPart, std/json's Json) therefore yields a property that never
# runs ("no generator for parameter p: MediaPart"), and a bare
# `ailang test FILE > /dev/null && ...` reds its target for a reason that is not
# a defect. tools/test_coverage tolerates that skip by REASON
# (tools/test_coverage/skip_reasons.json).
#
# `--allow-skips` is not the fix: it exits 0 even when nothing ran. This pins the
# skips BY NAME instead, as the dst_profile_coverage step in the Makefile does:
# any skipped test not named here fails, and so does a run where nothing passed.
# A pinned name that now runs is announced, never failed on (good news must not
# read as a regression); drop it from the call then.
set -uo pipefail

file="${1:?usage: ailang_test_named_skips.sh FILE [SKIPPED_TEST...]}"
shift
want="$(printf '%s\n' "$@" | sed '/^$/d' | sort | tr '\n' ' ')"
want="${want% }"

out="$(ailang test "$file" 2>&1 | sed 's/\x1b\[[0-9;]*m//g')"
nums="$(printf '%s\n' "$out" \
  | sed -n 's/^[0-9][0-9]* tests: \([0-9][0-9]*\) passed, \([0-9][0-9]*\) failed, \([0-9][0-9]*\) skipped.*/\1 \2 \3/p' \
  | tail -1)"
if [ -z "$nums" ]; then
  echo "FAIL: could not parse ailang test's summary for $file. The output shape"
  echo "      changed; this fails closed rather than guess that it passed."
  printf '%s\n' "$out" | tail -20 | sed 's/^/      /'
  exit 1
fi
read -r passed failed skipped <<< "$nums"

if [ "$failed" -ne 0 ]; then
  echo "FAIL: $failed test(s) failed in $file."
  printf '%s\n' "$out" | sed -n '/✗/p' | head -10 | sed 's/^/      /'
  exit 1
fi
if [ "$passed" -eq 0 ]; then
  echo "FAIL: no test passed in $file ($skipped skipped). A suite that did not run"
  echo "      is not a suite that passed."
  exit 1
fi

# The trailing " (" keeps the per-test lines and drops the "  ⊘ Skipped: N" tally.
got="$(printf '%s\n' "$out" | sed -n 's/^  ⊘ \([A-Za-z0-9_][A-Za-z0-9_]*\) (.*/\1/p' | sort | tr '\n' ' ')"
got="${got% }"
n_got=0
[ -n "$got" ] && n_got=$(printf '%s\n' $got | wc -l)
if [ "$n_got" -ne "$skipped" ]; then
  echo "FAIL: $file reports $skipped skipped but $n_got skipped test(s) could be"
  echo "      named. The output shape changed; this fails closed."
  exit 1
fi

unexpected=""
for g in $got; do
  case " $want " in *" $g "*) ;; *) unexpected="$unexpected $g" ;; esac
done
if [ -n "$unexpected" ]; then
  echo "FAIL: $file skipped test(s) nobody pinned:$unexpected"
  printf '%s\n' "$out" | grep -A1 -E "^  ⊘ ($(echo $unexpected | tr ' ' '|')) " | sed 's/^/      /'
  exit 1
fi

now_running=""
for w in $want; do
  case " $got " in *" $w "*) ;; *) now_running="$now_running $w" ;; esac
done
if [ "$skipped" -eq 0 ]; then
  echo "  ✓ $file ($passed passed, none skipped)"
else
  echo "  ✓ $file ($passed passed; $skipped skipped, each pinned by name: $got)"
fi
if [ -n "$now_running" ]; then
  echo "      note: pinned as skipped but no longer skipped:$now_running -- drop from the call"
fi
