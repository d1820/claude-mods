import type { Register } from 'claude-code'

export type RecoverRecord = {
  sessionId: string
  cwd: string
  transcript: string
  name?: string
  branch?: string
  pid?: number
  procStart?: string
  startedAt: string
  endedAt?: string
  endReason?: string
}

export type NativeEntry = { sessionId?: string; pid?: number; procStart?: string; name?: string }

export const recoverDir = (home: string) => `${home}/.claude-recover`
export const recoverPath = (home: string, sessionId: string) => `${recoverDir(home)}/${sessionId}.json`

// Claude stores a session's transcript at projects/<slugged-cwd>/<id>.jsonl, the cwd with
// drive/path separators turned to dashes (C:\Dev\MediRoutes -> C--Dev-MediRoutes). Restore
// reads this file's mtime as the session's real last-activity for the idle cutoff.
export const projectSlug = (cwd: string) => cwd.replace(/[:\\/]/g, '-')
export const transcriptPath = (home: string, cwd: string, sessionId: string) =>
  `${home}/.claude/projects/${projectSlug(cwd)}/${sessionId}.jsonl`

// Claude's own per-PID registry already holds the interactive process's pid + start time;
// restore uses those to tell a running session from a crashed one without a wrapper or WMI walk.
export function matchNative(sessionId: string, entries: ReadonlyArray<NativeEntry>): Pick<RecoverRecord, 'pid' | 'procStart' | 'name'> {
  const hit = entries.find(x => x.sessionId === sessionId)
  if (!hit) return {}
  return { pid: hit.pid, procStart: hit.procStart, name: hit.name }
}

export function parseBranch(headText: string | undefined): string | undefined {
  const m = headText?.match(/ref:\s*refs\/heads\/(.+?)\s*$/m)
  return m?.[1]?.trim() || undefined
}

export function buildStartRecord(
  sessionId: string,
  cwd: string,
  transcript: string,
  native: Pick<RecoverRecord, 'pid' | 'procStart' | 'name'>,
  branch: string | undefined,
  now: string,
): RecoverRecord {
  return { sessionId, cwd, transcript, name: native.name, branch, pid: native.pid, procStart: native.procStart, startedAt: now }
}

export function tombstone(base: RecoverRecord, reason: string, now: string): RecoverRecord {
  return { ...base, endedAt: now, endReason: reason }
}

// A session is "done, don't bring it back" ONLY when the user ended it on purpose: /exit
// (prompt_input_exit), or the old id superseded by /clear. Any other end stays restorable —
// a closed Windows Terminal tab fires session.end with reason 'other' (it does NOT skip the hook),
// and a logout or hard crash shouldn't bury the session either.
export const DELIBERATE_END_REASONS = ['prompt_input_exit', 'clear']
export function isDeliberateEnd(reason: string): boolean {
  return DELIBERATE_END_REASONS.includes(reason)
}

type Env = { get: (k: string) => Promise<string | undefined> }
type Fs = {
  list: (path?: string) => Promise<ReadonlyArray<{ name: string; kind: string }>>
  read: (path: string) => Promise<string>
  write: (path: string, text: string) => Promise<void>
}

async function readHome($: { env: Env }): Promise<string> {
  return (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME')) ?? ''
}

async function readNative($: { fs: Fs }, home: string): Promise<NativeEntry[]> {
  const dir = `${home}/.claude/sessions`
  const out: NativeEntry[] = []
  try {
    for (const entry of await $.fs.list(dir)) {
      if (entry.kind !== 'file' || !entry.name.endsWith('.json')) continue
      try {
        out.push(JSON.parse(await $.fs.read(`${dir}/${entry.name}`)) as NativeEntry)
      } catch {}
    }
  } catch {}
  return out
}

async function readBranch($: { fs: Fs }, cwd: string): Promise<string | undefined> {
  try {
    let gitDir = `${cwd}/.git`
    const head = await $.fs.read(`${gitDir}/HEAD`).catch(async () => {
      const pointer = await $.fs.read(gitDir)
      const gm = pointer.match(/gitdir:\s*(.+)\s*$/m)
      if (!gm?.[1]) throw new Error('no gitdir')
      gitDir = gm[1].trim().replace(/\\/g, '/')
      return $.fs.read(`${gitDir}/HEAD`)
    })
    return parseBranch(head)
  } catch {
    return undefined
  }
}

async function capture($: { env: Env; fs: Fs; session: { id: () => Promise<string>; cwd: () => Promise<string> } }, cwdHint?: string): Promise<void> {
  const home = await readHome($)
  const sessionId = await $.session.id()
  if (!home || !sessionId) return
  const cwd = cwdHint ?? (await $.session.cwd())
  const native = matchNative(sessionId, await readNative($, home))
  const branch = await readBranch($, cwd)
  const rec = buildStartRecord(sessionId, cwd, transcriptPath(home, cwd, sessionId), native, branch, new Date().toISOString())
  await $.fs.write(recoverPath(home, sessionId), JSON.stringify(rec, null, 2))
}

export const register: Register = on => {
  // Normal start + resume. session.start is the event plugins actually receive at session
  // boot (classic.SessionStart does not reach plugin hooks the same way).
  on('session.start', async ($, e, next) => {
    try {
      await capture($, (e as { cwd?: string }).cwd)
    } catch {
      // fail open — recovery is best-effort and must never disrupt a session
    }
    return next(e)
  })

  // /clear starts a new session id with NO session.start of its own. turn.complete fires after
  // any turn (typed prompt, peer message, or Remote Control), so the new id gets captured on its
  // first bit of activity whatever its source. Cheap: only writes when that id has no file yet.
  on('turn.complete', async ($, e, next) => {
    try {
      const home = await readHome($)
      const sessionId = await $.session.id()
      if (home && sessionId && !(await $.fs.exists(recoverPath(home, sessionId)))) {
        await capture($)
      }
    } catch {}
    return next(e)
  })

  // A DELIBERATE end (/exit, or the old id superseded by /clear) tombstones the file so restore
  // skips it. A closed tab fires this with reason 'other' (it does NOT skip the hook) — leave it
  // restorable, same as a hard crash where this hook never runs at all.
  on('session.end', async ($, e, next) => {
    try {
      const reason = (e as { reason?: string }).reason ?? 'other'
      if (isDeliberateEnd(reason)) {
        const home = await readHome($)
        const sessionId = await $.session.id()
        if (home && sessionId) {
          const p = recoverPath(home, sessionId)
          let base: RecoverRecord
          try {
            base = JSON.parse(await $.fs.read(p)) as RecoverRecord
          } catch {
            const cwd = await $.session.cwd().catch(() => '')
            base = { sessionId, cwd, transcript: transcriptPath(home, cwd, sessionId), startedAt: new Date().toISOString() }
          }
          await $.fs.write(p, JSON.stringify(tombstone(base, reason, new Date().toISOString()), null, 2))
        }
      }
    } catch {}
    return next(e)
  })
}
