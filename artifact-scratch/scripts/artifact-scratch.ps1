# artifact-scratch.ps1 - ships in the artifact-scratch mod, wired to the SessionEnd hook.
# Deletes THIS session's scratch folder, then sweeps any <branch> folder whose branch no longer
# exists, plus loose files directly in the artifacts root (old-convention folders + Bash leaks).
# The mod itself does create, inject (prompt.submit) and the write-fence (tool.call); deletion is
# here because a sandboxed mod has no filesystem delete - the same reason session-recover prunes
# from restore.ps1, not its hooks. Reads the hook JSON on stdin (session_id, cwd). PowerShell 7.
# Fails open; never deletes a folder it can't prove is dead.
$ErrorActionPreference = 'Stop'

$BranchSafe = '[\\/:*?"<>|]+'

function Get-BranchSafe([string]$root) {
    try {
        $gitPath = Join-Path $root '.git'
        $headFile = $null
        if (Test-Path -LiteralPath $gitPath -PathType Container) {
            $headFile = Join-Path $gitPath 'HEAD'
        } elseif (Test-Path -LiteralPath $gitPath -PathType Leaf) {
            $ptr = Get-Content -LiteralPath $gitPath -Raw
            if ($ptr -match 'gitdir:\s*(.+)') {
                $headFile = Join-Path (($matches[1].Trim()) -replace '/', '\') 'HEAD'
            }
        }
        if ($headFile -and (Test-Path -LiteralPath $headFile)) {
            $head = Get-Content -LiteralPath $headFile -Raw
            if ($head -match 'ref:\s*refs/heads/(.+)') {
                return (($matches[1].Trim()) -replace $BranchSafe, '-')
            }
        }
    } catch {}
    return 'NO-BRANCH'
}

function Get-LiveBranchFolders([string]$root) {
    # Folder names that map to a real local branch (slash->dash, same sanitiser as the folder).
    $live = @{}
    try {
        $names = & git -C $root for-each-ref --format='%(refname:short)' refs/heads 2>$null
        foreach ($n in $names) {
            if ($n) { $live[(($n.Trim()) -replace $BranchSafe, '-')] = $true }
        }
    } catch {}
    return $live
}

try {
    $raw = [Console]::In.ReadToEnd()
    if ([string]::IsNullOrWhiteSpace($raw)) { exit 0 }

    $payload = $raw | ConvertFrom-Json
    $sid = [string]$payload.session_id
    $cwd = [string]$payload.cwd
    if ([string]::IsNullOrWhiteSpace($cwd)) { $cwd = (Get-Location).Path }
    $cwd = $cwd -replace '/', '\'
    if ([string]::IsNullOrWhiteSpace($sid)) { exit 0 }

    $artifactsRoot = Join-Path $cwd '.claude\artifacts'
    if (-not (Test-Path -LiteralPath $artifactsRoot)) { exit 0 }

    $branch = Get-BranchSafe $cwd
    $sessionDir = Join-Path (Join-Path $artifactsRoot $branch) $sid

    # 1) this session's own folder
    try {
        if (Test-Path -LiteralPath $sessionDir) {
            Remove-Item -LiteralPath $sessionDir -Recurse -Force -ErrorAction SilentlyContinue
        }
    } catch {}

    # 2) sweep: dead-branch folders + loose root files; live-branch folders are kept whole, so
    #    concurrent sessions on a live branch are untouched. NO-BRANCH is never swept here - a
    #    detached-HEAD folder may hold another live session; clean it by hand.
    try {
        $live = Get-LiveBranchFolders $cwd
        $canJudge = $live.Count -gt 0
        foreach ($entry in Get-ChildItem -LiteralPath $artifactsRoot -Force -ErrorAction SilentlyContinue) {
            if ($entry.PSIsContainer) {
                if ($entry.Name -eq 'NO-BRANCH') { continue }
                if ($canJudge -and -not $live.ContainsKey($entry.Name)) {
                    Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction SilentlyContinue
                }
            } else {
                Remove-Item -LiteralPath $entry.FullName -Force -ErrorAction SilentlyContinue
            }
        }
    } catch {}

    exit 0
}
catch { exit 0 }
