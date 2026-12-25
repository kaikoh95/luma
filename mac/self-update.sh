#!/bin/bash
# self-update.sh <app> <work> <profile> <port> <app pid> <hub pid> [open command]
set -u
app=$1 work=$2 profile=$3 port=$4 first=$5 second=$6 opener=${7:-/usr/bin/open}
copy="$profile.before-update" failed="$profile.failed"

note() { : > "$profile/update-failed"; }
start() { "$opener" "$app"; }
unchanged() { rm -rf "$copy" "$work"; note; start; exit 1; }

waited=0
while kill -0 "$first" 2>/dev/null || kill -0 "$second" 2>/dev/null; do
    if (( waited++ >= 600 )); then rm -rf "$work"; exit 1; fi
    sleep 1
done

rm -rf "$copy" "$failed"
cp -cRp "$profile" "$copy" || unchanged
mv "$app" "$work/old.app" || unchanged
if ! mv "$work/Luma.app" "$app"; then
    # The work folder stays if the old app cannot be moved back out of it.
    mv "$work/old.app" "$app" || { note; exit 1; }
    unchanged
fi
start

last='' since=$SECONDS
while :; do
    answer=$(curl -s -m 3 "http://127.0.0.1:$port/v1/start")
    if [[ $(printf '%s' "$answer" | plutil -extract ready raw -o - - 2>/dev/null) == true ]]; then
        rm -rf "$copy" "$work"
        exit 0
    fi
    printf '%s' "$answer" | plutil -extract fault.code raw -o - - >/dev/null 2>&1 && break
    if [[ $answer != "$last" ]]; then last=$answer since=$SECONDS; fi
    (( SECONDS - since >= 300 )) && break
    sleep 1
done

# Moved away first, so that nothing can start the new app on the old data.
mv "$app" "$work/failed.app" || { note; exit 1; }

# comm keeps the path the program was started from, also after the move.
running() {
    ps -axo pid=,ppid=,comm= | awk -v main="$app/Contents/MacOS/Luma" -v node="$app/Contents/Resources/node" '
        { pid = $1; parent = $2; sub(/^ *[0-9]+ +[0-9]+ +/, "") }
        $0 == main { own[pid] = 1; print pid }
        $0 == node { child[pid] = parent }
        END { for (pid in child) if (child[pid] in own) print pid }'
}
alive() {
    local pid
    for pid in $pids; do kill -0 "$pid" 2>/dev/null && return 0; done
    return 1
}
pids=$(running)
if [[ -n $pids ]]; then
    kill $pids 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do alive || break; sleep 1; done
    alive && kill -KILL $pids 2>/dev/null
    while alive; do sleep 1; done
fi

if ! mv "$profile" "$failed"; then note; exit 1; fi
if ! mv "$copy" "$profile"; then mv "$failed" "$profile"; note; exit 1; fi
if ! mv "$work/old.app" "$app"; then note; exit 1; fi
note
start
rm -rf "$failed" "$work"
exit 1
