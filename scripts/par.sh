#!/bin/sh
# Runs each argument as a command at the same time, prints each result, fails if any failed.
d=$(mktemp -d); n=0; for c in "$@"; do n=$((n+1)); (sh -c "$c" >"$d/$n.log" 2>&1; echo $? >"$d/$n.rc") & done; wait
i=0; bad=0; for c in "$@"; do i=$((i+1)); rc=$(cat "$d/$i.rc"); echo "=== [$rc] $c"; if [ "$rc" = 0 ]; then tail -${TAIL:-6} "$d/$i.log"; else bad=1; tail -60 "$d/$i.log"; fi; done; rm -r "$d"; exit $bad
