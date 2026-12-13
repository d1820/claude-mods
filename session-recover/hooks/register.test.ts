import { test, expect } from 'claude-code/testing'
import { matchNative, parseBranch, buildStartRecord, tombstone, recoverPath, recoverDir, projectSlug, transcriptPath, isDeliberateEnd } from './register'

const SID = 'abc-123'
const CWD = 'C:\\Dev\\MediRoutes'

test('recoverPath / recoverDir live under ~/.claude-recover', async () => {
  expect(recoverDir('C:/Users/x')).toBe('C:/Users/x/.claude-recover')
  expect(recoverPath('C:/Users/x', SID)).toBe('C:/Users/x/.claude-recover/abc-123.json')
})

test('projectSlug dashes drive + path separators the way Claude names project folders', async () => {
  expect(projectSlug('C:\\Dev\\MediRoutes')).toBe('C--Dev-MediRoutes')
  expect(projectSlug('C:\\Dev\\MediRoutes\\MediRoutesAtlas')).toBe('C--Dev-MediRoutes-MediRoutesAtlas')
})

test('transcriptPath points at projects/<slug>/<id>.jsonl', async () => {
  expect(transcriptPath('C:/Users/x', CWD, SID)).toBe('C:/Users/x/.claude/projects/C--Dev-MediRoutes/abc-123.jsonl')
})

test('matchNative lifts pid/procStart/name for the matching session id', async () => {
  const entries = [
    { sessionId: 'other', pid: 1, procStart: '1', name: 'nope' },
    { sessionId: SID, pid: 45832, procStart: '134415628125410033', name: 'e2e-test' },
  ]
  expect(matchNative(SID, entries)).toEqual({ pid: 45832, procStart: '134415628125410033', name: 'e2e-test' })
})

test('matchNative returns empty when no entry matches', async () => {
  expect(matchNative('missing', [{ sessionId: 'x', pid: 1 }])).toEqual({})
})

test('parseBranch reads the ref out of a .git/HEAD', async () => {
  expect(parseBranch('ref: refs/heads/danturco-13239-integrations\n')).toBe('danturco-13239-integrations')
  expect(parseBranch('ref: refs/heads/main')).toBe('main')
})

test('parseBranch returns undefined for a detached HEAD (bare sha)', async () => {
  expect(parseBranch('1a2b3c4d5e6f\n')).toBeUndefined()
  expect(parseBranch(undefined)).toBeUndefined()
})

test('buildStartRecord carries session identity + enrichment, no tombstone', async () => {
  const t = transcriptPath('C:/Users/x', CWD, SID)
  const rec = buildStartRecord(SID, CWD, t, { pid: 45832, procStart: '134', name: 'devint' }, 'main', '2026-12-12T00:00:00.000Z')
  expect(rec.sessionId).toBe(SID)
  expect(rec.cwd).toBe(CWD)
  expect(rec.transcript).toBe(t)
  expect(rec.pid).toBe(45832)
  expect(rec.procStart).toBe('134')
  expect(rec.name).toBe('devint')
  expect(rec.branch).toBe('main')
  expect(rec.endedAt).toBeUndefined()
})

test('buildStartRecord tolerates a session with no native entry and no branch', async () => {
  const rec = buildStartRecord(SID, CWD, 't', {}, undefined, '2026-12-12T00:00:00.000Z')
  expect(rec.sessionId).toBe(SID)
  expect(rec.pid).toBeUndefined()
  expect(rec.branch).toBeUndefined()
})

test('isDeliberateEnd tombstones only /exit and /clear — a closed tab (other) stays restorable', async () => {
  expect(isDeliberateEnd('prompt_input_exit')).toBe(true)   // typed /exit or Ctrl+D
  expect(isDeliberateEnd('clear')).toBe(true)               // old id superseded by /clear
  expect(isDeliberateEnd('other')).toBe(false)              // closed Windows Terminal tab -> recover
  expect(isDeliberateEnd('logout')).toBe(false)
  expect(isDeliberateEnd('resume')).toBe(false)
})

test('tombstone marks a clean exit with reason + endedAt, keeping the rest', async () => {
  const live = buildStartRecord(SID, CWD, 't', { pid: 1, procStart: '2' }, 'main', '2026-12-12T00:00:00.000Z')
  const dead = tombstone(live, 'clear', '2026-12-12T01:00:00.000Z')
  expect(dead.endedAt).toBe('2026-12-12T01:00:00.000Z')
  expect(dead.endReason).toBe('clear')
  expect(dead.sessionId).toBe(SID)
  expect(dead.cwd).toBe(live.cwd)
})
