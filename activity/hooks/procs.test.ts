import { test, expect, mock } from 'claude-code/testing'

// The Processes section lists background shells the agent launched (Bash/PowerShell
// with run_in_background), keyed by tool_use_id. A launch adds a 'running' row; a
// completion notification naming that tool_use_id flips it to 'done'. Completion is
// read off the notification (not a Stop hook, which another plugin's Stop can
// pre-empt) via both prompt.submit (idle-wake) and session.receive (in-turn).

const mountPane = ($: { ui: { mount: (e: never) => Promise<{ find: (q: never) => Promise<unknown> }> } }) =>
  $.ui.mount({
    plugin: 'activity',
    surface: 'terminal',
    component: 'Pane',
    requestId: 'activity',
    props: {},
  } as never)

function base(on: Parameters<typeof mock.clock>[0]) {
  const clock = mock.clock(on, { now: 0 })
  mock.env(on, { USERPROFILE: 'C:/Users/Test' }) // AbovePrompt render calls ensureEnv
  on('ui.open', () => ({ value: { isPlaced: true } })) // prompt.submit auto-opens the pane
  on('tool.call', () => ({ result: 'ok' }))
  on('prompt.submit', (_$: unknown, e: { text: string }) => ({ text: e.text }))
  on('session.receive', () => ({ consumed: 'no' }))
  on('turn.complete', () => ({ text: '' }))
  on('agent.list', () => ({ value: [] })) // the Pane render reads $.agent.list()

  return clock
}

const notif = (tid: string, status = 'completed') =>
  `<task-notification><task-id>bg1</task-id><tool-use-id>${tid}</tool-use-id>` +
  `<status>${status}</status><summary>done</summary></task-notification>`

test('a background Bash launch and a PowerShell launch both show as running processes', async ($, on) => {
  base(on as never)

  await $.tool.call({
    tool: 'Bash',
    command: 'for i in 1 2 3; do sleep 1; done',
    run_in_background: true,
    tool_use_id: 'tid-bash',
  } as never)
  await $.tool.call({
    tool: 'PowerShell',
    command: 'Start-Sleep -Seconds 90',
    run_in_background: true,
    tool_use_id: 'tid-pwsh',
  } as never)

  const ui = await mountPane($ as never)
  expect(await ui.find({ text: /Processes/ } as never)).toBeDefined()
  expect(await ui.find({ text: /running bash/ } as never)).toBeDefined()
  expect(await ui.find({ text: /running pwsh/ } as never)).toBeDefined()
  expect(await ui.find({ text: /Start-Sleep/ } as never)).toBeDefined()
})

test('a foreground shell command is NOT tracked as a process', async ($, on) => {
  base(on as never)

  await $.tool.call({ tool: 'Bash', command: 'ls', tool_use_id: 'tid-fg' } as never)

  const ui = await mountPane($ as never)
  // No run_in_background -> no Processes section at all.
  let found = true
  try {
    found = Boolean(await ui.find({ text: /Processes/ } as never))
  } catch {
    found = false
  }
  expect(found).toBe(false)
})

test('a completion notification waking the session flips the process to done', async ($, on) => {
  base(on as never)

  await $.tool.call({
    tool: 'Bash',
    command: 'long-task',
    run_in_background: true,
    tool_use_id: 'tid-bash',
  } as never)
  await $.prompt.submit({ text: notif('tid-bash') } as never)

  const ui = await mountPane($ as never)
  expect(await ui.find({ text: /done bash/ } as never)).toBeDefined()
})

test('an in-turn completion delivery (session.receive) flips the process to done', async ($, on) => {
  base(on as never)

  await $.tool.call({
    tool: 'PowerShell',
    command: 'long-task',
    run_in_background: true,
    tool_use_id: 'tid-pwsh',
  } as never)
  await $.session.receive({ text: notif('tid-pwsh'), origin: { kind: 'task-notification' } } as never)

  const ui = await mountPane($ as never)
  expect(await ui.find({ text: /done pwsh/ } as never)).toBeDefined()
})

test('your own next message clears done processes but keeps running ones', async ($, on) => {
  base(on as never)

  await $.tool.call({
    tool: 'Bash',
    command: 'finished-task',
    run_in_background: true,
    tool_use_id: 'tid-done',
  } as never)
  await $.tool.call({
    tool: 'Bash',
    command: 'still-running',
    run_in_background: true,
    tool_use_id: 'tid-run',
  } as never)
  await $.prompt.submit({ text: notif('tid-done') } as never) // flips tid-done to done
  await $.prompt.submit({ text: 'what next', origin: { kind: 'composer' } } as never) // clears done

  const ui = await mountPane($ as never)
  expect(await ui.find({ text: /running bash/ } as never)).toBeDefined()
  let found = true
  try {
    found = Boolean(await ui.find({ text: /done bash/ } as never))
  } catch {
    found = false
  }
  expect(found).toBe(false)
})

test('the $processesClear token wipes the process list and is stripped from the prompt', async ($, on) => {
  base(on as never)

  await $.tool.call({ tool: 'Bash', command: 'alpha', run_in_background: true, tool_use_id: 't1' } as never)
  await $.tool.call({ tool: 'PowerShell', command: 'beta', run_in_background: true, tool_use_id: 't2' } as never)

  const res = await $.prompt.submit({ text: 'moving on $processesClear' } as never)
  expect(res.text).toBe('moving on')

  const ui = await mountPane($ as never)
  let found = true
  try {
    found = Boolean(await ui.find({ text: /Processes/ } as never))
  } catch {
    found = false
  }
  expect(found).toBe(false)
})

test('the band "clear processes" button empties the process list', async ($, on) => {
  base(on as never)

  await $.tool.call({ tool: 'Bash', command: 'alpha', run_in_background: true, tool_use_id: 't1' } as never)

  const band = await $.ui.mount({
    plugin: 'activity',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: { hasSurvey: false },
  } as never)
  expect(await band.find({ key: 'processesClear' } as never)).toBeDefined()
  await band.press({ key: 'processesClear' } as never)

  const pane = await mountPane($ as never)
  let found = true
  try {
    found = Boolean(await pane.find({ text: /Processes/ } as never))
  } catch {
    found = false
  }
  expect(found).toBe(false)
})
