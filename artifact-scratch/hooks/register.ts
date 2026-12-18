import type { Register } from 'claude-code'

// artifact-scratch: per-session scratch under .claude/artifacts/<branch>/<session-id>.
//   prompt.submit - tell Claude its scratch folder, once per session (gated in $.store by id).
//   tool.call     - fence Write/Edit under .claude/artifacts into this session's own folder.
//   session.end   - tidy the once-per-session store marker (folder deletion is the SessionEnd
//                   PowerShell script; a sandboxed mod has no filesystem delete).

const WRITE_TOOLS = new Set(['Write', 'Edit', 'MultiEdit'])
const safeSeg = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '-')
const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
const parseBranch = (head: string | undefined) =>
  head?.match(/ref:\s*refs\/heads\/(.+?)\s*$/m)?.[1]?.trim() || undefined

// Branch for the folder name, from .git/HEAD (following the gitdir pointer for a worktree).
// Must stay in sync with the cleanup script's sanitiser, or fence and folder disagree.
async function branchFolder($: { fs: { read: (p: string) => Promise<string> } }, cwd: string): Promise<string> {
  try {
    let gitDir = `${cwd}/.git`
    const head = await $.fs.read(`${gitDir}/HEAD`).catch(async () => {
      const ptr = await $.fs.read(gitDir)
      const gm = ptr.match(/gitdir:\s*(.+)\s*$/m)
      if (!gm?.[1]) throw new Error('no gitdir')
      gitDir = gm[1].trim().replace(/\\/g, '/')
      return $.fs.read(`${gitDir}/HEAD`)
    })
    return safeSeg(parseBranch(head) ?? 'NO-BRANCH')
  } catch {
    return 'NO-BRANCH'
  }
}

export const register: Register = on => {
  // Inject the scratch-folder pointer once per session. prompt.submit's `context` enters beside
  // the prompt for the model and is never shown to the user. Factual, not imperative, framing.
  on('prompt.submit', async ($, e, next) => {
    try {
      const sid = await $.session.id()
      const key = `injected:${sid}`
      if (await $.store.get(key)) return next(e)

      const cwd = await $.session.cwd()
      const branch = await branchFolder($, cwd)
      const dir = `${cwd}/.claude/artifacts/${branch}/${sid}`
      const hint =
        `Session scratch folder: ${dir}\n` +
        `This is the current session's working-scratch location under .claude/artifacts ` +
        `(logs, command output, probes, temp files). A hook blocks writes elsewhere under ` +
        `.claude/artifacts. The folder is removed when this session ends and is not visible to ` +
        `other sessions. Notes meant to persist to a later session live in the plan file.`

      await $.store.set(key, true)
      const prior = (e as { context?: readonly string[] }).context ?? []
      return next({ ...e, context: [...prior, hint] })
    } catch {
      return next(e) // fail open - no pointer this turn
    }
  }).catch(($, e, next) => next(e)) // fail open if the hook chain throws

  // Write-fence: a Write/Edit whose target is under .claude/artifacts/ must land in THIS session's
  // folder. Non-artifact writes pass untouched. Fails open - a stray write is caught by the sweep.
  on('tool.call', async ($, e, next) => {
    try {
      if (!WRITE_TOOLS.has(e.tool)) return next(e)
      const target = (e as { file_path?: string }).file_path
      if (!target) return next(e)

      const cwd = await $.session.cwd()
      const abs = target.startsWith('/') || /^[A-Za-z]:/.test(target) ? target : `${cwd}/${target}`
      const t = norm(abs)
      const artifacts = norm(`${cwd}/.claude/artifacts`)
      if (!t.startsWith(artifacts + '/')) return next(e)

      const branch = await branchFolder($, cwd)
      const sid = await $.session.id()
      const allowed = norm(`${cwd}/.claude/artifacts/${branch}/${sid}`)
      if (t === allowed || t.startsWith(allowed + '/')) return next(e)

      return {
        deny: `${$.plugin.name}: write scratch only under your session folder .claude/artifacts/${branch}/${sid}/ - got ${target}`,
      }
    } catch {
      return next(e) // fail open
    }
  }).catch(($, e, next) => next(e)) // fail open if the hook chain throws

  // Tidy the once-per-session marker when the session ends. Can't block; folder deletion is the
  // SessionEnd PowerShell script's job.
  on('session.end', async ($, e, next) => {
    try {
      await $.store.delete(`injected:${await $.session.id()}`)
    } catch {}
    return next(e)
  })
}
