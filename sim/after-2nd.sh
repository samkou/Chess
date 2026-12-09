#!/bin/bash
# Wait for the 2nd grade 250k run to finish, stop the rest of the build, then pack.
cd /workspace/chats/d47d2d48d2e656f7ce65bc2b || exit 1
while true; do
  sims=$(node -e "try{console.log(require('./data.json').meta.sims)}catch(e){console.log(0)}" 2>/dev/null)
  if [ "$sims" = "250000" ]; then break; fi
  sleep 20
done
echo "2nd grade done at $(date -u +%H:%M:%SZ), stopping the rest of the build"
pkill -f "sim/build-250k.mjs" 2>/dev/null
pkill -f "sim/simulate.mjs" 2>/dev/null
sleep 2
node sim/pack.mjs > pack.log 2>&1
echo "pack exit $?"
echo WATCHER_DONE
