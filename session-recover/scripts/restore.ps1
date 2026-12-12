<#
.SYNOPSIS
  Reopen Claude Code sessions that crashed (or died in a reboot) as Windows Terminal tabs.
  Kept in parity with scripts/restore.sh (the Bash port) — update both together.

.DESCRIPTION
  The session-recover mod writes ~/.claude-recover/<session-id>.json for every live session
  and stamps it with `endedAt` when the session ends cleanly. So a file WITHOUT `endedAt` is a
  session that did not end on purpose -- the thing to bring back. This script reads those files,
  skips any whose process is still alive, and runs `claude --resume <id>` in a new tab in the
  session's folder. Remote Control reconnects on its own when `remoteControlAtStartup` is on.

  Nothing is destructive: tombstoned (cleanly-ended) files are pruned, stale ones are moved to
  an archive folder, and a failed relaunch just gets retried next run. Safe to run any time.

.PARAMETER MaxIdleHours
  Sessions whose transcript hasn't changed in this many hours are archived, not reopened. Default 720 (30d).
.PARAMETER MaxTabs
  Most this run will open at once (most-recently-active first); the rest wait for the next run. Default 12.
.PARAMETER WhatIf
  Show what would happen without opening tabs, pruning, or archiving.
#>
[CmdletBinding()]
param(
  [int]$MaxIdleHours = 720,
  [int]$MaxTabs = 12,
  [switch]$WhatIf
)

$ErrorActionPreference = 'Stop'
$userHome   = $env:USERPROFILE
$recoverDir = Join-Path $userHome '.claude-recover'
$archiveDir = Join-Path $recoverDir 'archive'
$logFile    = Join-Path $recoverDir 'recover.log'
$nativeDir  = Join-Path $userHome '.claude\sessions'

# If this runs from inside a Claude session (e.g. an agent invoked it), strip the child-session
# markers so resumed tabs come up as clean top-level sessions, not ghost children. No-op in a
# normal terminal where these aren't set.
Get-ChildItem Env: |
  Where-Object { $_.Name -match '^CLAUDE_CODE_' -or $_.Name -in @('CLAUDECODE','CLAUDE_PID') } |
  ForEach-Object { [Environment]::SetEnvironmentVariable($_.Name, $null, 'Process') }

function Write-Log([string]$msg) {
  $line = '{0}  {1}' -f (Get-Date).ToString('yyyy-MM-dd HH:mm:ss'), $msg
  Write-Host $line
  try { Add-Content -LiteralPath $logFile -Value $line -Encoding UTF8 } catch {}
}

if (-not (Test-Path -LiteralPath $recoverDir)) {
  Write-Host "No recover directory yet ($recoverDir) -- nothing to restore."
  return
}

# One restore at a time: a global mutex stops two runs from racing into duplicate tabs.
$mutex = New-Object System.Threading.Mutex($false, 'Global\claude-restore')
if (-not $mutex.WaitOne(0)) { Write-Host 'Another restore is already running; exiting.'; return }

try {
  # Claude's own per-PID registry: the source of truth for which PIDs are live right now.
  $native = @()
  if (Test-Path -LiteralPath $nativeDir) {
    foreach ($nf in Get-ChildItem -LiteralPath $nativeDir -Filter '*.json' -File -ErrorAction SilentlyContinue) {
      try { $native += (Get-Content -LiteralPath $nf.FullName -Raw | ConvertFrom-Json) } catch {}
    }
  }

  function Test-Alive([int]$procId, $procStart) {
    if (-not $procId) { return $false }
    try { $p = Get-Process -Id $procId -ErrorAction Stop } catch { return $false }
    if ($procStart) {
      $ft = 0L
      if ([int64]::TryParse([string]$procStart, [ref]$ft)) {
        try { if ($p.StartTime.ToFileTime() -eq $ft) { return $true } } catch {}
      }
    }
    # procStart missing or unparseable: fall back to the process still being a claude instance,
    # so a genuinely-live session is never duplicated just because the start time didn't line up.
    return ($p.ProcessName -eq 'claude')
  }

  function Test-SessionAlive([string]$sessionId, $pid0, $procStart0) {
    if (Test-Alive $pid0 $procStart0) { return $true }
    foreach ($n in $native) {
      if ($n.sessionId -eq $sessionId -and (Test-Alive ([int]$n.pid) $n.procStart)) { return $true }
    }
    return $false
  }

  $candidates = @()
  foreach ($f in Get-ChildItem -LiteralPath $recoverDir -Filter '*.json' -File -ErrorAction SilentlyContinue) {
    $rec = $null
    try { $rec = Get-Content -LiteralPath $f.FullName -Raw | ConvertFrom-Json } catch {}
    if (-not $rec -or -not $rec.sessionId) { Write-Log "skip (unreadable): $($f.Name)"; continue }

    if ($rec.endedAt) {
      if (-not $WhatIf) { Remove-Item -LiteralPath $f.FullName -Force -ErrorAction SilentlyContinue }
      Write-Log "pruned (clean exit, $($rec.endReason)): $($rec.sessionId)"
      continue
    }

    if (Test-SessionAlive $rec.sessionId ([int]$rec.pid) $rec.procStart) {
      Write-Log "skip (alive): $($rec.sessionId)"
      continue
    }

    $activity = $f.LastWriteTime
    if ($rec.transcript -and (Test-Path -LiteralPath $rec.transcript)) {
      $activity = (Get-Item -LiteralPath $rec.transcript).LastWriteTime
    }
    $idleHours = ((Get-Date) - $activity).TotalHours

    if ($idleHours -gt $MaxIdleHours) {
      if (-not $WhatIf) {
        New-Item -ItemType Directory -Force -Path $archiveDir | Out-Null
        Move-Item -LiteralPath $f.FullName -Destination (Join-Path $archiveDir $f.Name) -Force -ErrorAction SilentlyContinue
      }
      Write-Log ("archived (idle {0:N0}h > {1}h): {2}" -f $idleHours, $MaxIdleHours, $rec.sessionId)
      continue
    }

    if ($rec.launchingAt) {
      try {
        if (((Get-Date) - [datetime]$rec.launchingAt).TotalMinutes -lt 2) {
          Write-Log "skip (launched <2m ago): $($rec.sessionId)"
          continue
        }
      } catch {}
    }

    $candidates += [pscustomobject]@{ File = $f; Rec = $rec; Activity = $activity }
  }

  $ordered = $candidates | Sort-Object Activity -Descending
  $launch  = $ordered | Select-Object -First $MaxTabs
  $deferred = $ordered | Select-Object -Skip $MaxTabs
  foreach ($d in $deferred) { Write-Log "deferred (over MaxTabs=$MaxTabs): $($d.Rec.sessionId)" }

  if (-not $launch) { Write-Log 'Nothing to restore.'; return }

  foreach ($c in $launch) {
    $rec   = $c.Rec
    $leaf  = Split-Path $rec.cwd -Leaf
    $id4   = $rec.sessionId.Substring(0, [Math]::Min(4, $rec.sessionId.Length))
    $title = if ($rec.branch) { "{0}:{1} [{2}]" -f $leaf, $rec.branch, $id4 } else { "{0} [{1}]" -f $leaf, $id4 }

    if ($WhatIf) {
      Write-Log "WHATIF would open: $title  ($($rec.cwd))  resume $($rec.sessionId)"
      continue
    }

    try {
      $rec | Add-Member -NotePropertyName launchingAt -NotePropertyValue (Get-Date).ToString('o') -Force
      $rec | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $c.File.FullName -Encoding UTF8
    } catch {}

    try {
      & wt -w 0 new-tab --title $title -d $rec.cwd claude --resume $rec.sessionId
      Write-Log "launched: $title  resume $($rec.sessionId)"
    } catch {
      Write-Log "FAILED to launch $($rec.sessionId): $($_.Exception.Message)"
    }
  }
}
finally {
  $mutex.ReleaseMutex()
  $mutex.Dispose()
}
