#!/usr/bin/env bash
# Cascade — the workflow migration, run against a real Postgres (session 164).
#
# A TOOL, NOT A CHECK, for the reason `measure_layout.py` is one: it needs a
# Postgres this project does not ship. `stub.sql` stands in for the three things
# Supabase provides (the `auth` schema, the `authenticated` role, the realtime
# publication); everything else is the project's own SQL, loaded in the order
# Supabase runs it. Each scenario prints what happened; a line saying
# "EXPECTED FAILURE DID NOT HAPPEN" or an ERROR is a failure.
#
# Run: PGHOST=/tmp/pg PGPORT=5544 PGUSER=postgres tools/workflow_sql/run.sh
set -u
here="$(cd "$(dirname "$0")" && pwd)"
root="$here/../.."
db=cascade_wf_test
P="psql -q -t -A"
$P -d postgres -c "drop database if exists $db" -c "create database $db" >/dev/null || exit 1
$P -d $db -v ON_ERROR_STOP=1 -f "$here/stub.sql" >/dev/null 2>&1 || { echo "stub.sql failed"; exit 1; }
for f in schema migrate_offers migrate_blocks migrate_workflow migrate_workflow; do
  $P -d $db -v ON_ERROR_STOP=1 -f "$root/$f.sql" >/dev/null 2>/tmp/cascade_wf_err || { echo "FAIL loading $f.sql"; grep ERROR /tmp/cascade_wf_err; exit 1; }
done
echo "loaded, and migrate_workflow.sql ran twice without complaint"
bad=0
for t in loop_and_overdue or_handover_close grants; do
  echo "##### $t"
  out="$($P -d $db -f "$here/$t.sql" 2>&1 | grep -v '^$' | grep -v '^on$' | grep -v wal_level | grep -v HINT)"
  echo "$out"
  if echo "$out" | grep -qE "ERROR|EXPECTED FAILURE DID NOT|NOT REFUSED"; then bad=1; fi
done
[ $bad = 0 ] && echo "WORKFLOW SQL: PASS" || { echo "WORKFLOW SQL: FAIL"; exit 1; }
