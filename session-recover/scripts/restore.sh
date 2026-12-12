#!/usr/bin/env bash
# Reopen Claude Code sessions that crashed (or died in a reboot) as Windows Terminal tabs.
#
# Bash parity of restore.ps1 — the two MUST be kept in sync (same decisions, same flags/defaults).
# A session-recover file WITHOUT `endedAt` is a session that didn't end on purpose (a crash); this
# relaunches `claude --resume <id>` in its folder. Cleanly-ended files are tombstoned and pruned;
# stale ones are archived; a still-running session is skipped. Nothing is destructive. Safe to re-run.
#
# Requires: jq, Windows Terminal (`wt`), `tasklist` (Windows), and `claude` on PATH.
# Usage: restore.sh [--whatif]   Env: MAX_IDLE_HOURS (default 720), MAX_TABS (default 12)
set -u

MAX_IDLE_HOURS="${MAX_IDLE_HOURS:-720}"
MAX_TABS="${MAX_TABS:-12}"
WHATIF=0
[ "${1:-}" = "--whatif" ] && WHATIF=1

HOME_POSIX="${HOME:-$USERPROFILE}"
RECOVER_DIR="$HOME_POSIX/.claude-recover"
ARCHIVE_DIR="$RECOVER_DIR/archive"
LOG="$RECOVER_DIR/recover.log"
NATIVE_DIR="$HOME_POSIX/.claude/sessions"

# Run from inside a Claude session (e.g. an agent)? Strip the child-session markers so resumed tabs
# come up as clean top-level sessions, not ghost children. No-op in a normal terminal.
for v in $(compgen -v | grep -E '^CLAUDE_CODE_'); do unset "$v"; done
unset CLAUDECODE CLAUDE_PID 2>/dev/null || true

log() { local m="$(date '+%Y-%m-%d %H:%M:%S')  $1"; echo "$m"; echo "$m" >>"$LOG" 2>/dev/null || true; }

[ -d "$RECOVER_DIR" ] || { echo "No recover directory yet ($RECOVER_DIR) -- nothing to restore."; exit 0; }
command -v jq >/dev/null 2>&1 || { echo "jq is required for restore.sh (install jq, or use restore.ps1)."; exit 1; }

# One restore at a time: an atomic mkdir lock stops two runs racing into duplicate tabs.
LOCK="$RECOVER_DIR/.restore.lock"
if ! mkdir "$LOCK" 2>/dev/null; then echo "Another restore is already running; exiting."; exit 0; fi
trap 'rmdir "$LOCK" 2>/dev/null || true' EXIT

# A pid is "alive" for our purposes if tasklist shows a live claude.exe for it (PID-reuse safe enough:
# an unrelated reused PID is not claude.exe). Mirrors restore.ps1's name fallback.
is_claude_pid() {
  local pid="$1"
  [ -z "$pid" ] || [ "$pid" = "null" ] && return 1
  # MSYS_NO_PATHCONV stops git-bash mangling the /FI /FO /NH flags into Windows paths.
  MSYS_NO_PATHCONV=1 tasklist /FI "PID eq $pid" /FO CSV /NH 2>/dev/null | grep -qi '"claude\.exe"'
}

# alive if the recorded pid is a live claude, OR any native sessions entry for this id is.
session_alive() {
  local sid="$1" recpid="$2"
  is_claude_pid "$recpid" && return 0
  local nf j npid
  for nf in "$NATIVE_DIR"/*.json; do
    [ -e "$nf" ] || continue
    npid="$(jq -r --arg s "$sid" 'select(.sessionId==$s) | .pid // empty' "$nf" 2>/dev/null)"
    [ -n "$npid" ] && is_claude_pid "$npid" && return 0
  done
  return 1
}

now_epoch="$(date +%s)"
declare -a CAND_ACT=() CAND_FILE=()

shopt -s nullglob
for f in "$RECOVER_DIR"/*.json; do
  sid="$(jq -r '.sessionId // empty' "$f" 2>/dev/null)"
  [ -z "$sid" ] && { log "skip (unreadable): $(basename "$f")"; continue; }

  ended="$(jq -r '.endedAt // empty' "$f" 2>/dev/null)"
  if [ -n "$ended" ]; then
    [ "$WHATIF" -eq 0 ] && rm -f "$f"
    log "pruned (clean exit, $(jq -r '.endReason // "?"' "$f" 2>/dev/null)): $sid"
    continue
  fi

  recpid="$(jq -r '.pid // empty' "$f" 2>/dev/null)"
  if session_alive "$sid" "$recpid"; then log "skip (alive): $sid"; continue; fi

  # real last-activity = the transcript's mtime; fall back to the recover file's own.
  transcript="$(jq -r '.transcript // empty' "$f" 2>/dev/null)"
  tpx="${transcript//\\//}"                                   # Windows path -> posix for stat
  case "$tpx" in [A-Za-z]:/*) tpx="/${tpx%%:*}${tpx#*:}";; esac
  if [ -n "$tpx" ] && [ -f "$tpx" ]; then act="$(stat -c %Y "$tpx" 2>/dev/null)"; else act="$(stat -c %Y "$f" 2>/dev/null)"; fi
  act="${act:-0}"

  idle_h=$(( (now_epoch - act) / 3600 ))
  if [ "$idle_h" -gt "$MAX_IDLE_HOURS" ]; then
    if [ "$WHATIF" -eq 0 ]; then mkdir -p "$ARCHIVE_DIR"; mv -f "$f" "$ARCHIVE_DIR/"; fi
    log "archived (idle ${idle_h}h > ${MAX_IDLE_HOURS}h): $sid"
    continue
  fi

  launching="$(jq -r '.launchingAt // empty' "$f" 2>/dev/null)"
  if [ -n "$launching" ]; then
    lep="$(date -d "$launching" +%s 2>/dev/null || echo 0)"
    if [ "$lep" -gt 0 ] && [ $(( now_epoch - lep )) -lt 120 ]; then log "skip (launched <2m ago): $sid"; continue; fi
  fi

  CAND_ACT+=("$act"); CAND_FILE+=("$f")
done

[ "${#CAND_FILE[@]}" -eq 0 ] && { log "Nothing to restore."; exit 0; }

# most-recently-active first; take MAX_TABS, defer the rest to the next run.
order="$(for i in "${!CAND_FILE[@]}"; do printf '%s\t%s\n' "${CAND_ACT[$i]}" "${CAND_FILE[$i]}"; done | sort -rn)"
n=0
while IFS=$'\t' read -r act f; do
  [ -z "$f" ] && continue
  sid="$(jq -r '.sessionId // empty' "$f")"
  if [ "$n" -ge "$MAX_TABS" ]; then log "deferred (over MaxTabs=$MAX_TABS): $sid"; n=$((n+1)); continue; fi
  n=$((n+1))

  cwd="$(jq -r '.cwd // empty' "$f")"
  branch="$(jq -r '.branch // empty' "$f")"
  leaf="$(basename "${cwd//\\//}")"
  id4="${sid:0:4}"
  if [ -n "$branch" ]; then title="$leaf:$branch [$id4]"; else title="$leaf [$id4]"; fi

  if [ "$WHATIF" -eq 1 ]; then log "WHATIF would open: $title  ($cwd)  resume $sid"; continue; fi

  tmp="$(mktemp)"; jq --arg t "$(date '+%Y-%m-%dT%H:%M:%S%z')" '.launchingAt=$t' "$f" >"$tmp" 2>/dev/null && mv -f "$tmp" "$f"
  if wt -w 0 new-tab --title "$title" -d "$cwd" claude --resume "$sid"; then
    log "launched: $title  resume $sid"
  else
    log "FAILED to launch $sid"
  fi
done <<<"$order"
