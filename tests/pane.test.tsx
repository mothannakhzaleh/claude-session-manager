import { expect, test } from 'claude-code/testing'

import type { ScanResult, SessionRow } from '../types'

const ACC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const APP = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const DAY = 86_400_000
const zero = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0, messages: 0 }

const row = (id: string, patch: Partial<SessionRow>): SessionRow => ({
  id,
  kind: 'chat',
  replies: 3,
  user: 'alice',
  project: 'E--demo',
  cwd: 'E:\\demo',
  title: `Session ${id.slice(0, 4)}`,
  state: 'cli-only',
  isLive: false,
  isCurrent: false,
  canDelete: true,
  canStrip: false,
  last: new Date().toISOString(),
  mtimeMs: Date.now() - 40 * DAY,
  bytes: { transcript: 2_000_000, side: 0, fileHistory: 0, sessionEnv: 0, total: 2_000_000 },
  uploads: { count: 0, bytes: 0 },
  rows: 10,
  tokens: { ...zero, output: 1500, messages: 3 },
  ...patch,
})

const SCAN: ScanResult = {
  ok: true,
  scannedAt: new Date().toISOString(),
  tookMs: 900,
  parsed: 0,
  users: ['alice'],
  accounts: [
    { user: 'alice', accountUuid: ACC, label: 'account aaaaaaaa', isAppActive: false, orgs: 1, indexed: 1, deletedMarkers: 0 },
    { user: 'alice', accountUuid: APP, label: 'account cccccccc', isAppActive: true, orgs: 1, indexed: 0, deletedMarkers: 0 },
    // An old sign-in with nothing left: only its app folder remains.
    { user: 'alice', accountUuid: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', label: 'account eeeeeeee', isAppActive: false, orgs: 1, indexed: 0, deletedMarkers: 0 },
  ],
  total: { input: 10, output: 4500, cacheWrite: 100, cacheRead: 9000, messages: 9 },
  models: {},
  sessions: [
    row('11111111-1111-4111-8111-111111111111', { state: 'deleted-in-app', canRestore: true, canStrip: true, uploads: { count: 3, bytes: 900_000 } }),
    row('22222222-2222-4222-8222-222222222222', { state: 'in-app', account: ACC, canDelete: false, canMove: true, mtimeMs: Date.now() - DAY }),
    row('33333333-3333-4333-8333-333333333333', { isCurrent: true, isLive: true, canDelete: false, mtimeMs: Date.now() }),
    row('44444444-4444-4444-8444-444444444444', { kind: 'log', replies: 0, title: 'Below is a conversation log', tokens: { ...zero } }),
    // The transcript 2222… had before it was resumed: the same conversation, not another one.
    // Its sidebar entry moves once, with the chat, so it is not offered as a move of its own.
    row('55555555-5555-4555-8555-555555555555', { state: 'in-app', account: ACC, canDelete: false, canMove: true, partOf: '22222222-2222-4222-8222-222222222222', mtimeMs: Date.now() - 2 * DAY }),
    // An earlier transcript of 1111: deleting 1111 takes it along.
    row('66666666-6666-4666-8666-666666666666', { partOf: '11111111-1111-4111-8111-111111111111' }),
  ],
}

const PANE = {
  plugin: 'session-manager',
  component: 'Pane',
  requestId: 'session-manager',
  props: { title: 'Sessions', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('the pane lists sessions and asks before deleting, on every surface', async ($, on) => {
  on('command.register', () => ({ value: { command: 'sessions' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', () => ({ value: SCAN }))
  // The helper's answers (diag report, else peek), as $.process.run would return them.
  const DIAG = { ok: true, report: '### Session Manager diagnostics\n\n- System: testos 1.0 (x64)' }
  const PEEK = { ok: true, firstPrompts: ['Add a login page'], lastReplies: ['Done.'], tools: [['Edit', 2]], files: ['E:/demo/login.tsx'], promptCount: 1, uploads: 0 }
  const PROFILE = { ok: true, projects: [{ name: 'E--demo', memory: [{ name: 'tests-first', text: 'Run the tests first.' }] }], prompts: [], counts: { projects: 1, memoryFiles: 1, prompts: 0 } }
  on('process.run', (_, e) => ({
    value: {
      exitCode: 0,
      stderr: '',
      isStdoutTruncated: false,
      isStderrTruncated: false,
      stdout: e.argv[1] === '--version' ? 'v22.11.0\n' : JSON.stringify(e.argv.includes('diag') ? DIAG : e.argv.includes('profile') ? PROFILE : PEEK),
    },
  }))

  // ui.open answers as a surface that shows the pane (the tool behind the skill opens it).
  on('ui.open', () => ({ value: { isPlaced: true } }))

  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  // The tool behind the plugin's skill opens the pane and answers with the numbers.
  const opened = await $.tool.call({ tool: 'mcp__session-manager__open_sessions' })
  expect(JSON.stringify(opened)).toContain('Sessions pane')
  // A resumed chat's earlier transcript is not counted as a conversation of its own.
  expect(JSON.stringify(opened)).toContain('3 conversations')
  // The tool behind the export-profile skill answers with the helper's profile material.
  const profile = await $.tool.call({ tool: 'mcp__session-manager__collect_profile' })
  expect(JSON.stringify(profile)).toContain('Run the tests first.')
  // That answer reaches the chat: accounts are numbered, never named.
  expect(JSON.stringify(opened)).toContain('account 1')
  expect(JSON.stringify(opened)).not.toContain(ACC)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /^Claude sessions$/ }))?.text).toBe('Claude sessions')
    expect((await ui.find({ type: 'Text', text: /^Conversations · / }))?.text).toBe('Conversations · 3')
    expect(await ui.find({ key: 'del-11111111-1111-4111-8111-111111111111' })).toBeDefined()
    // Not deletable here: still in the app list, or the session in use; logs are hidden by default.
    expect(await ui.find({ key: 'del-22222222-2222-4222-8222-222222222222' })).toBeUndefined()
    expect(await ui.find({ key: 'del-33333333-3333-4333-8333-333333333333' })).toBeUndefined()
    expect(await ui.find({ key: 'del-44444444-4444-4444-8444-444444444444' })).toBeUndefined()

    await ui.press({ key: 'del-11111111-1111-4111-8111-111111111111' })
    expect((await ui.find({ type: 'Text', text: /^Delete "Session 1111"/ }))?.text).toContain('and its files?')
    // The confirmation names what it deletes and where it goes.
    expect((await ui.find({ type: 'Text', text: /^• Session 1111 · / }))?.text).toContain('2.0 MB')
    // Its earlier transcript goes with it, so nothing of the chat is left behind.
    expect(await ui.find({ type: 'Text', text: /^• Session 6666 · / })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Recycle Bin, where you can restore them/ })).toBeDefined()
    await ui.press({ key: 'cancel' })

    // A chat deleted in the app with its conversation kept can come back to the sidebar.
    expect(await ui.find({ key: 'restore-22222222-2222-4222-8222-222222222222' })).toBeUndefined()
    await ui.press({ key: 'restore-11111111-1111-4111-8111-111111111111' })
    expect(await ui.find({ type: 'Text', text: /^Restore "Session 1111" to the sidebar\?$/ })).toBeDefined()
    expect((await ui.find({ key: 'confirm' }))?.text).toBe('Yes, restore')
    await ui.press({ key: 'cancel' })
    expect(await ui.find({ key: 'confirm' })).toBeUndefined()

    // The Leftover logs tile opens a card listing them, with its own cleanup button that asks first.
    expect(await ui.find({ key: 'card-all' })).toBeUndefined()
    await ui.press({ key: 'open-logs' })
    expect((await ui.find({ type: 'Text', text: /^Leftover logs · 1 · / }))?.text).toContain('Leftover logs · 1')
    expect(await ui.find({ key: 'c-act-44444444-4444-4444-8444-444444444444' })).toBeDefined()
    await ui.press({ key: 'card-all' })
    expect((await ui.find({ type: 'Text', text: /^Delete 1 leftover conversation logs/ }))?.text).toContain('no real replies')
    expect(await ui.find({ key: 'confirm' })).toBeDefined()
    await ui.press({ key: 'cancel' })

    // The Uploads tile opens its card; a session with uploads can be cleared from there.
    await ui.press({ key: 'open-uploads' })
    expect(await ui.find({ key: 'c-act-11111111-1111-4111-8111-111111111111' })).toBeDefined()
    expect((await ui.find({ key: 'card-all' }))?.text).toContain('Clear all 1')
    await ui.press({ key: 'card-close' })
    expect(await ui.find({ key: 'card-all' })).toBeUndefined()

    await ui.select({ key: 'filter', value: 'logs' })
    expect(await ui.find({ key: 'del-44444444-4444-4444-8444-444444444444' })).toBeDefined()
    await ui.select({ key: 'filter', value: 'chats' })

    // Other accounts: the in-app chat of account ACC can move to the app's account.
    await ui.press({ key: 'open-accounts' })
    expect(await ui.find({ key: 'c-act-22222222-2222-4222-8222-222222222222' })).toBeDefined()
    expect((await ui.find({ key: 'card-all' }))?.text).toBe('Move all 1')
    await ui.press({ key: 'card-all' })
    expect(await ui.find({ type: 'Text', text: /^Move 1 chat\(s\) from other accounts/ })).toBeDefined()
    expect((await ui.find({ key: 'confirm' }))?.text).toBe('Yes, move')
    await ui.press({ key: 'cancel' })

    // View shows what is inside a chat.
    await ui.press({ key: 'c-view-22222222-2222-4222-8222-222222222222' })
    expect(await ui.find({ type: 'Text', text: /^You asked$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /Add a login page/ })).toBeDefined()
    await ui.press({ key: 'peek-close' })
    await ui.press({ key: 'card-close' })

    await ui.select({ key: 'account', value: ACC })
    expect((await ui.find({ type: 'Text', text: /^Conversations · / }))?.text).toBe('Conversations · 1')
    await ui.select({ key: 'account', value: 'all' })
    // An account with no chats left can have its app folder removed, never the app's own (APP has no sessions either).
    expect((await ui.find({ key: 'forget-open' }))?.text).toBe('Remove 1 empty account(s)')
    await ui.press({ key: 'forget-open' })
    expect(await ui.find({ type: 'Text', text: /^Remove 1 empty account folder\(s\)\?$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^• account eeeeeeee · no chats left$/ })).toBeDefined()
    expect((await ui.find({ key: 'confirm' }))?.text).toBe('Yes, remove')
    await ui.press({ key: 'cancel' })
    // Diagnostics shows a report to copy into a bug report.
    expect(await ui.find({ key: 'diag-copy' })).toBeUndefined()
    await ui.press({ key: 'diag-open' })
    expect(await ui.find({ type: 'Text', text: /^- System: testos 1\.0/ })).toBeDefined()
    expect((await ui.find({ key: 'diag-copy' }))?.text).toBe('Copy report')
    await ui.press({ key: 'diag-close' })
    expect(await ui.find({ key: 'diag-copy' })).toBeUndefined()

    expect((await ui.find({ key: 'widget-toggle' }))?.text).toBe('Widget at start: off')
    await ui.press({ key: 'widget-toggle' })
    expect((await ui.find({ key: 'widget-toggle' }))?.text).toBe('Widget at start: on')
    await ui.press({ key: 'widget-toggle' })
    await ui.unmount()
  }

  // The desktop widget shows a glance at the numbers.
  const widget = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, placement: 'widget' } })
  expect((await widget.find({ type: 'Text', text: /^3 chats · / }))?.text).toContain('3 chats')
  expect(await widget.find({ key: 'del-11111111-1111-4111-8111-111111111111' })).toBeUndefined()
  await widget.unmount()
})

test('a refused /sessions command does not stop the tool from registering', async ($, on) => {
  on('command.register', () => {
    throw new Error('"/sessions" refused: it is the plugin\'s /session-manager:sessions')
  })
  // What reaches the engine's tool registry (answering a call alone would not show it).
  const registered: string[] = []
  on('tool.register', (_, e) => {
    registered.push(e.name)
    return { value: { tool: `mcp__session-manager__${e.name}` } }
  })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', () => ({ value: SCAN }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  expect(registered).toContain('open_sessions')
})

test('the desktop app gets the widget when it attaches after the start', async ($, on) => {
  on('command.register', () => ({ value: { command: 'sessions' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  // The person turned the widget on earlier.
  on('store.get', (_, e) => ({ value: e.key === 'showWidget' ? true : SCAN }))
  const opens: string[] = []
  on('ui.open', (_, e) => {
    opens.push(e.id)
    return { value: { isPlaced: true } }
  })
  // As in the desktop app: the session starts with no surface, then the app joins.
  await $.session.start({ cwd: '/', surface: null, isInteractive: true })
  expect(opens).toEqual([])
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  expect(opens).toEqual(['session-manager'])
  // Joining again (a reload of the app window) does not reopen a widget the person closed.
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:second' })
  expect(opens).toEqual(['session-manager'])
})

test('the widget is off until /widget turns it on, and /widget hides it again', async ($, on) => {
  on('command.register', () => ({ value: { command: 'x' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.attach', (_, e) => ({ clientId: e.clientId }))
  const stored = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: e.key === 'showWidget' ? stored.get(e.key) : SCAN }))
  on('store.set', (_, e) => {
    stored.set(e.key, e.value)
    return { value: undefined }
  })
  const opens: string[] = []
  const closes: string[] = []
  on('ui.open', (_, e) => {
    opens.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    closes.push(e.id)
    return { value: undefined }
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: true })
  await $.session.attach({ surface: 'desktop', clientId: 'desktop:default' })
  expect(opens).toEqual([]) // a new install shows no widget
  const shown = await $.command.run({ command: 'widget' })
  expect(JSON.stringify(shown)).toContain('Sessions widget shown')
  expect(opens).toEqual(['session-manager'])
  expect(stored.get('showWidget')).toBe(true)
  const hidden = await $.command.run({ command: 'widget' })
  expect(JSON.stringify(hidden)).toContain('Sessions widget hidden')
  expect(closes).toEqual(['session-manager'])
  expect(stored.get('showWidget')).toBe(false)
})

test('the toggle_widget tool behind the toggle-widget skill shows and hides the widget', async ($, on) => {
  on('command.register', () => ({ value: { command: 'x' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  const stored = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: e.key === 'showWidget' ? stored.get(e.key) : SCAN }))
  on('store.set', (_, e) => {
    stored.set(e.key, e.value)
    return { value: undefined }
  })
  const opens: string[] = []
  const closes: string[] = []
  on('ui.open', (_, e) => {
    opens.push(e.id)
    return { value: { isPlaced: true } }
  })
  on('ui.close', (_, e) => {
    closes.push(e.id)
    return { value: undefined }
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: true })
  const shown = await $.tool.call({ tool: 'mcp__session-manager__toggle_widget', show: true })
  expect(JSON.stringify(shown)).toContain('Sessions widget shown')
  expect(opens).toEqual(['session-manager'])
  expect(stored.get('showWidget')).toBe(true)
  // No input switches it: it was on, so it goes off.
  const hidden = await $.tool.call({ tool: 'mcp__session-manager__toggle_widget' })
  expect(JSON.stringify(hidden)).toContain('Sessions widget hidden')
  expect(closes).toEqual(['session-manager'])
  expect(stored.get('showWidget')).toBe(false)
})

test('/auto-update and the set_auto_update tool run the helper with on or off', async ($, on) => {
  on('command.register', () => ({ value: { command: 'x' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', () => ({ value: SCAN }))
  const calls: string[] = []
  on('process.run', (_, e) => {
    if (e.argv[1] === '--version') return { value: { exitCode: 0, stderr: '', isStdoutTruncated: false, isStderrTruncated: false, stdout: 'v22.11.0\n' } }
    const i = e.argv.indexOf('auto-update')
    calls.push(e.argv[i + 1])
    return { value: { exitCode: 0, stderr: '', isStdoutTruncated: false, isStderrTruncated: false, stdout: JSON.stringify({ ok: true, autoUpdate: e.argv[i + 1] === 'on', settingsMatched: false }) } }
  })
  await $.session.start({ cwd: '/', surface: null, isInteractive: true })
  expect(JSON.stringify(await $.command.run({ command: 'auto-update', args: '' }))).toContain('Auto-update is on')
  expect(JSON.stringify(await $.command.run({ command: 'auto-update', args: 'off' }))).toContain('Auto-update is off')
  expect(JSON.stringify(await $.tool.call({ tool: 'mcp__session-manager__set_auto_update', on: true }))).toContain('Auto-update is on')
  expect(calls).toEqual(['on', 'off', 'on'])
})

test('without Node.js the pane offers to install it', async ($, on) => {
  on('command.register', () => ({ value: { command: 'sessions' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('store.get', () => ({ value: undefined }))
  on('process.run', () => {
    throw new Error('cannot start: not found')
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'scan' })
  expect(await ui.find({ type: 'Text', text: /^Node\.js is needed$/ })).toBeDefined()
  expect((await ui.find({ key: 'install-node' }))?.text).toBe('Install Node.js')
  await ui.unmount()
})
