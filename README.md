# claude-mods

A personal marketplace of [Claude Code](https://claude.com/claude-code) **mods** (plugins) — a live activity pane plus three safety guards for shell output, git commits, and in-place file edits.

| Plugin | What it does |
| --- | --- |
| **activity** | A live band above the prompt + a detail pane: turn time, tool counts, token usage, active plan / work-item / artifacts links, subagent / per-tool / background-process breakdowns, an interrupts gauge, and a 🤬 rage meter. |
| **truncation-guard** | Blocks shell commands that truncate their own output (`head`/`tail`/`sed -n`/`Get-Content -TotalCount`/`Select-Object -First`), so the full output is captured to a file and read. |
| **commit-safety** | Enforces git hygiene: blocks blanket staging (`git add -A`/`.`/`-u`), `git mv`, pushes to `main`, and inline multi-line `-m` commits; warns on `--amend`. |
| **shell-guard** | Blocks in-place file mutation via the shell (`sed -i`, `perl -i` clusters, `awk -i inplace`) — the Edit tool is the correct way to change files. Fail-closed; tight default list, extensible in `register.ts`. |
| **session-recover** | Records each live session to `~/.claude-recover` on SessionStart and tombstones it on a clean SessionEnd, so any un-tombstoned file is a crash/reboot. `scripts/restore.ps1` reopens those as `claude --resume` Windows Terminal tabs — run it by hand. Capture is cross-platform; restore is Windows + Windows Terminal. |

All are hooks-only and act on the **model's** tool calls — not on commands you run yourself with the `!` prefix. `activity`, `truncation-guard`, and `commit-safety` fail **open** (a mod error never blocks your real work); `shell-guard` deliberately fails **closed** — if its guard can't run, a matching in-place edit is denied rather than slipped through.

---

## Requirements

- Claude Code with plugin support (`claude plugin …`).
- The guards target a Windows/PowerShell + Bash workflow; `truncation-guard` covers both `Bash` and `PowerShell` tool calls.

---

## Install

```bash
# 1. Register this repo as a marketplace
claude plugin marketplace add d1820/claude-mods

# 2. Install the mods you want
claude plugin install activity@claude-mods
claude plugin install truncation-guard@claude-mods
claude plugin install commit-safety@claude-mods
claude plugin install shell-guard@claude-mods
claude plugin install session-recover@claude-mods
```

`marketplace add` also accepts a git/https URL or a local path, e.g. `claude plugin marketplace add C:\Dev\claude-mods`.

Restart Claude Code (or `/reload-plugins`) to load them.

### Configure `activity` at install (optional)

`activity` has two optional settings (see [Configuration](#configuration)):

```bash
claude plugin install activity@claude-mods \
  --config workItemsUrl=https://your-org.visualstudio.com/PROJECT/_workitems/edit \
  --config extraRageWords="ugh,seriously,come on"
```

You can also set/change these later with `/config` (or `claude plugin configure activity@claude-mods`).

---

## activity

### Band (above the prompt)

A compact one-liner that stays out of the way:

```
session 12 tools · 19.3k tok · plan: 2026-10-14-my-task.md · WI 12744 · [ Hide ]
```

- **session tools / tok** — totals for this session (new tokens only — excludes cached-prompt re-reads).
- **plan** — the active plan file for the current branch (clickable `vscode://` link); detected from your plan Writes/Reads and persisted per branch.
- **WI** — work-item link, shown only when `workItemsUrl` is configured and the branch name contains a 4–6 digit id.
- **Hide** — hides the band for the session.

### Pane (`/activity`)

```
last 19s · 0 tools · 478 tok · view 2 artifacts            🤬 3  interrupts 1/6
Subagents                     Tools                 Recent
none                          Read ×4 · 254s        done Grep
                              Grep ×6 · 192s        done Grep
                              Bash ×2 · 83s         done Bash
Processes
running bash · 12s · npm run dev
done pwsh · 45s · Start-Sleep -Seconds 45
```

Header row:
- **last turn** — duration, tool count, tokens of the most recent turn.
- **view N artifacts** — link to this session's artifacts folder (profile or project `.claude/artifacts`).
- **🤬 N** — the rage meter (see below).
- **interrupts A/T** — this session's hard-interrupted turns over total turns (a passive friction gauge, *not* an accuracy score).

Columns: **Subagents** (live status/elapsed/tokens via `$.agent.list()`), **Tools** (per-tool count + total time), **Recent** (last tool calls).

The pane auto-opens on session start (terminals ≥ 144 cols) and re-opens itself after `/reload-plugins`. `/activity` reopens it on demand.

### Processes

A full-width section below the columns listing the **background shells the agent launched** — a `Bash` or `PowerShell` tool call with `run_in_background`. Each row is `status · bash|pwsh · elapsed · command`, running ones bright and first, finished ones dimmed. Foreground commands aren't listed (they finish inside their own tool call and already show in **Recent**).

A row flips **running → done** when the task's completion notification arrives (it names the launching tool-use id). This is read off the notification rather than a `Stop` hook, so it still works when another plugin's `Stop` hook pre-empts the chain. Done rows clear when you send your **own** next message; running ones stay.

Clear the list anytime — handy for a **zombie** left running because its completion notification was missed (e.g. it fired during a reload):
- Band button **clear processes** (shown once at least one process is tracked).
- Inline token **`$processesClear`** — drop it in a normal message; it wipes the list and is stripped before the model sees it.

### 🤬 Rage meter

A light-hearted "how rough was this session" counter. It adds **+1 per message** (never more) when your prompt:

- contains a built-in profanity / insult / hostility word (compounds like `dumbfuck` count; whole-word matching keeps `assume`/`class` from tripping it; ethnic/identity slurs are deliberately excluded), **or**
- contains any **custom** word you add via `extraRageWords`, **or**
- is written mostly in **UPPERCASE** (yelling) — a stray acronym like `SQL`/`BFF` won't trip it.

Session-scoped: it resets on a new session and survives `/reload-plugins`.

### Commands

- `/activity` — open/re-open the activity pane.
- `/plan` — show the active plan for this branch; `/plan <name-fragment>` sets it (searches every plan location; the newest-modified match wins).

### Plan tokens

These are **inline tokens**, not slash commands (so they never collide with your own commands) — they carry a **`$` prefix** to stay off the `/` namespace entirely. Drop one **inside** an ordinary prompt; it acts on submit and is **stripped** before the prompt reaches the model. Once a plan is mapped, the band shows matching buttons to the right of `plan:` — **refresh plan** and **reset plan**. Each press shows a toast confirming what happened.

**`$planPathRefresh`** switches the active plan to the **newest** plan file across every searched location and persists it for the branch. Handy when a `/reload-plugins` left an old plan active — a bare reload keeps the previously-set plan, this re-picks the latest.

**`$planReset`** forgets the mapped plan **and** artifact folder for the branch — it nulls the session state and deletes the persisted per-branch keys so a reload can't re-recover them. The next turn re-discovers a fresh active plan from the plan file you open or name. Use it when you've moved on to a different plan and want a clean pickup rather than a jump-to-newest.

```
fix the drawer bug $planPathRefresh   →   model sees "fix the drawer bug"; band jumps to the newest plan
start fresh $planReset                →   model sees "start fresh"; plan + artifact mapping cleared
```

#### Activating the band buttons

The **refresh plan** / **reset plan** buttons are standard band controls, so how you trigger them depends on the renderer ([fullscreen vs classic](https://code.claude.com/docs/en/fullscreen)):

- **Fullscreen renderer** (`/tui fullscreen`): **click** the button. Mouse support only exists in fullscreen — in the classic renderer a plain click reaches no band button (not even the built-in **Hide**), because the classic renderer has no in-app mouse capture.
- **Any renderer, keyboard:** **`Ctrl+X`** → release → **`Tab`** (focuses the band) → **`Tab`** to the button you want → **`Enter`** (or `Space`) to press it; **`Esc`** returns focus to the prompt. `Ctrl+X Tab` is a chord — press `Ctrl+X`, let go, then `Tab`; held together it does nothing. (Requires Claude Code v2.1.260+.)

Or skip the buttons entirely: type `$planPathRefresh` or `$planReset` inside a normal message and send it — the inline tokens above do the same thing with no button, mouse, or keyboard focus step.

> Because they're inline tokens, type them **within** a message — typing one alone on a line makes Claude Code look for a slash command of that name and report "Unknown command".

Case-insensitive and position-independent (start, middle, or end). If no plan files exist anywhere, the token is still stripped and the active plan is left unchanged.

**Where plans are searched** (newest `mtime` wins on a tie): the profile `~/.claude/plans`, plus the repo's `<repoRoot>/.claude/plans` and any `<repoRoot>/<dir>/plans`.

---

## Configuration

`activity` options (set via `--config key=value` at install, or `/config` later):

| Key | Default | Description |
| --- | --- | --- |
| `workItemsUrl` | `""` | Work-items base URL. The band's `WI <id>` link points here (e.g. `https://org.visualstudio.com/PROJECT/_workitems/edit`). Blank = no link. |
| `extraRageWords` | `""` | Comma/space-separated words **appended** to the built-in rage list (whole-word, case-insensitive). |

Profile paths (`~/.claude/plans`, `~/.claude/artifacts`) are resolved at runtime from `USERPROFILE`/`HOME`, so the mod is portable across machines and OSes.

---

## shell-guard

Blocks the **model** from editing files through the shell when the Edit tool is the right tool. Any in-place file *mutator* is denied (fail-closed); reads and redirects are always allowed.

**Default deny list** (in `hooks/register.ts`, kept deliberately tight):

| Rule | Blocks | Allows |
| --- | --- | --- |
| `sed-in-place` | `sed -i`, `-i.bak`, `--in-place` (incl. `… \| sed -i`) | `sed 's/…' f > out`, `sed -n '1,5p' f` |
| `perl-in-place` | `perl` with an `i` flag cluster (`-i`, `-pi`, `-ni`, `-i.bak`) | `perl -e`, `perl -ne` |
| `awk-in-place` | `awk`/`gawk -i inplace` | `awk '…' f`, `awk '…' f > out` |

**Expand it:** add a `{ id, re, msg }` entry to the `RULES` array in `register.ts` (one line), or add an escape-hatch regex to `ALLOW` to permit a narrow legitimate case. Keep the list to in-place *mutators* — reads and redirects must stay allowed.

Pairs with the coarse `permissions.deny` globs (`sed -i *`, `perl -i *`) in `settings.json`, which stay as the platform-level fail-closed floor if the mod is ever disabled. Covered by `claude plugin test shell-guard` (13 deny/allow cases).

---

## session-recover

Crash recovery for Claude Code sessions run in Windows Terminal tabs. When Terminal crashes or the
machine reboots, the sessions die with their tabs; this brings the right ones back where you left them.

### The two files (this is the usual confusion)

Everything lives in `~/.claude-recover/`, and there are **two different kinds of file** in there:

- **`<session-id>.json` — one per session. This is the tracking.** A plugin hook writes it the moment a
  session starts and marks it when the session ends. These appear/change every time you open or close a
  session. *This is where "what's being tracked" lives.*
- **`recover.log` — one shared log. This only records what the restore command did,** and only on the
  runs where you actually ran it. It does **not** get a line per session. (If you look here expecting
  per-session entries, you'll think nothing's happening — that was the mix-up.)

```mermaid
flowchart TD
    S1["A session starts or resumes"] -->|"session.start hook"| F["writes one &lt;id&gt;.json per session<br/>into ~/.claude-recover (no endedAt yet)"]
    S2["First prompt after /clear<br/>(new id, no file yet)"] -->|"turn.complete hook"| F
    F --> E{"how does the session end?"}
    E -->|"you type /exit, or /clear supersedes it"| T["session.end writes endedAt = tombstone<br/>(ended on purpose — NOT restored)"]
    E -->|"closed tab (reason 'other'), logout,<br/>or a hard crash (no hook at all)"| C["file kept, NO endedAt<br/>= restore brings it back"]

    R["you run your restore alias"] --> SCAN["reads every &lt;id&gt;.json in ~/.claude-recover"]
    T --> SCAN
    C --> SCAN
    SCAN --> D{"for each file"}
    D -->|"has endedAt"| P["prune it (clean exit)"]
    D -->|"its process is still alive"| K["skip it — no duplicate tab"]
    D -->|"dead AND no endedAt"| L["reopen: wt new-tab + claude --resume"]
    P --> LOG["recover.log<br/>(a line per restore action)"]
    K --> LOG
    L --> LOG
```

**How it decides what to bring back.** A hook records each live session to
`~/.claude-recover/<session-id>.json` (its folder, transcript, git branch, and the session's native
PID + process-start time). Only when you end it **on purpose** — `/exit`, or `/clear` superseding it — is
the file **tombstoned** (`endedAt` written), not deleted. Every other ending keeps the file: a closed tab
(the end hook fires with reason `other`), a logout, or a hard crash. So a file *without* `endedAt` is a
session to bring back. A `/clear` starts a fresh session id with no start event of its own, so the new id is
recaptured on its first turn — the tab's latest conversation is always the one recorded, never a stale one.

**Capture (the hook)** is automatic once the plugin is installed — no `settings.json` editing. It writes
only; it never blocks or slows a session (fail-open). It works on any OS.

**Restore (manual).** `restore.ps1` ships *inside the installed plugin*. Claude records where it installed
it in `~/.claude/plugins/installed_plugins.json` (`installPath`). Run it when you want your tabs back; this
reads that record, so it always hits the active install — never an orphaned old version (Claude keeps the
previous version's folder for ~14 days after an update):

```powershell
$reg = Get-Content "$env:USERPROFILE\.claude\plugins\installed_plugins.json" -Raw | ConvertFrom-Json
$rec = @($reg.plugins.'session-recover@claude-mods' | Sort-Object lastUpdated -Descending)[0]
pwsh -File (Join-Path $rec.installPath 'scripts\restore.ps1')
```

It prunes cleanly-ended files, **skips any session still running** (PID + process-start match, so PID
reuse can't fool it), and opens the rest as `wt -w 0 new-tab … claude --resume <id>` in each session's
folder, titled `repo:branch [id]`. Nothing is destructive — stale sessions (transcript idle past
`-MaxIdleHours`, default 720h) are moved to `~/.claude-recover/archive`, and a failed relaunch is retried
next run. Preview with `-WhatIf`; cap a run with `-MaxTabs` (default 12). Everything is logged to
`~/.claude-recover/recover.log`.

For a one-word command, add a wrapper function to your shell profile. **The function name IS the command
you'll type — replace the `Your-Alias-Name` / `your-alias-name` placeholder below with whatever you want
to call it** (e.g. `Restore-Sessions`, `rcs`). It reads `~/.claude/plugins/installed_plugins.json` —
Claude's own record of where it installed the mod (`installPath`) — and runs that copy's restore script.
No version numbers to track: it follows updates automatically and won't run an orphaned old version that
Claude keeps around for ~14 days after a bump.

**PowerShell** — add to `$PROFILE`:

```powershell
function Your-Alias-Name {   # <-- rename to the command you want to type, e.g. Restore-Sessions
  $reg = Get-Content "$env:USERPROFILE\.claude\plugins\installed_plugins.json" -Raw -ErrorAction SilentlyContinue | ConvertFrom-Json
  $rec = @($reg.plugins.'session-recover@claude-mods' | Sort-Object lastUpdated -Descending)[0]
  $sp  = if ($rec) { Join-Path $rec.installPath 'scripts\restore.ps1' }
  if ($sp -and (Test-Path $sp)) { pwsh -File $sp @args }
  else { Write-Error 'session-recover not installed (not in installed_plugins.json).' }
}
```

**Bash** — add to `~/.bashrc` (the mod ships `restore.sh`, a Bash parity of `restore.ps1`; needs `jq` + `cygpath`, both in Git Bash):

```bash
your-alias-name() {          # <-- rename to the command you want to type, e.g. restore-sessions
  local reg="$HOME/.claude/plugins/installed_plugins.json"
  local win; win="$(jq -r '.plugins["session-recover@claude-mods"] | sort_by(.lastUpdated) | last | .installPath // empty' "$reg" 2>/dev/null)"
  [ -z "$win" ] && { echo "session-recover not installed (not in installed_plugins.json)." >&2; return 1; }
  local dir; dir="$(cygpath -u "$win" 2>/dev/null || echo "$win")"   # installPath is a Windows path
  if [ -f "$dir/scripts/restore.sh" ]; then bash "$dir/scripts/restore.sh" "$@"
  else echo "restore.sh not found under $dir." >&2; return 1; fi
}
```

**Set up the Bash alias:**
1. Open your Bash startup file — `~/.bashrc` (Git Bash / most setups) — in an editor, e.g. `nano ~/.bashrc`. Create it if it doesn't exist.
2. Paste the function above at the end, **renaming `your-alias-name` to the command you want** (e.g. `restore-sessions`), and save.
3. Load it into your current shell: `source ~/.bashrc` (or just open a new terminal).
4. Run it any time after a crash by that name — e.g. `restore-sessions` (add `--whatif` to preview). Requires Git Bash with `jq`, `cygpath`, `wt`, and `claude` on `PATH`.

**Set up the PowerShell alias:** append the function to your profile — `notepad $PROFILE` (create it first if `Test-Path $PROFILE` is `False`: `New-Item -ItemType File -Force $PROFILE`) — **rename `Your-Alias-Name` to the command you want** (e.g. `Restore-Sessions`), reload with `. $PROFILE` or a new terminal, then run it by that name.

**Remote Control.** Resumed tabs reconnect on their own when Remote Control starts for every session —
set `"remoteControlAtStartup": true` in your user `~/.claude/settings.json` (or `/config` →
*Enable Remote Control for all sessions*).

**The one rule.** **Only `/exit` marks a session done** (and `/clear` retires the pre-`/clear` conversation).
Closing a tab, logging out, or crashing all leave the session **recoverable** — it comes back on the next
restore. So quit with `/exit` when you truly mean to end one; just close the tab when you want it back.

---

## Updating

```bash
claude plugin marketplace update claude-mods
claude plugin update activity@claude-mods
```

Changes apply on restart.

---

## Development

This repo is both the **source** and the **fast-edit** folder when installed as a directory marketplace (`claude plugin marketplace add C:\Dev\claude-mods`):

- Edit a mod in place, then `/reload-plugins` — it re-reads the source folder live.
- To publish to new sessions, bump the plugin's `version` in its `plugin.json`, then `claude plugin marketplace update claude-mods` + `claude plugin update <name>@claude-mods`.

Each mod is a folder with:

```
<mod>/
  .claude-plugin/plugin.json   # name, version, (optional) userConfig
  hooks/hooks.json             # { "modules": ["./register.ts" | "./register.tsx"] }
  hooks/register.ts(x)         # the hooks module
  types/index.d.ts             # $.state contract (activity only)
```

The repo root `.claude-plugin/marketplace.json` lists every plugin. Adding a new mod = drop a folder + add one entry there.

Verify a mod before publishing:

```bash
claude plugin validate <mod>     # manifest + hooks + $.state contract
claude plugin test <mod>         # runs the mod's tests
tsc -p <mod>                     # type-check (needs the engine-generated types)
```

> Note: `**/.claude-plugin/types/` is git-ignored — those type stubs are generated per machine when a mod loads.


Display

<img width="1890" height="233" alt="image" src=".\readme-images\activityMod.png" />

