// Runs scripts/sessions.mjs against a made-up user profile on the system it runs on
// (Windows, macOS or Linux): scan, peek, clear uploads, delete to the bin, the safety
// refusals, and the desktop app's move and restore. CI runs it on all three systems.
//   node --test tests/helper-cross-platform.mjs
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HELPER = fileURLToPath(new URL('../scripts/sessions.mjs', import.meta.url))
const DAY = 86_400_000
const BIG = 'A'.repeat(4000) // an "upload": a base64 string the helper counts and clears

// Made-up ids; nothing here is a real account.
const ACCOUNT_OLD = '11111111-1111-4111-8111-111111111111'
const ACCOUNT_NEW = '22222222-2222-4222-8222-222222222222'
const ORG = '33333333-3333-4333-8333-333333333333'
const S_CLI = 'aaaaaaaa-0000-4000-8000-000000000001' // terminal only, has an upload
const S_APP = 'aaaaaaaa-0000-4000-8000-000000000002' // listed in the app (old account)
const S_DELETED = 'aaaaaaaa-0000-4000-8000-000000000003' // deleted in the app, transcript left
const S_LIVE = 'aaaaaaaa-0000-4000-8000-000000000004' // written just now
const S_GONE = 'aaaaaaaa-0000-4000-8000-000000000005' // will be deleted
const S_NEWFMT = 'aaaaaaaa-0000-4000-8000-000000000006' // listed by a newer entry with no cliSessionId
const S_RESUMED = 'aaaaaaaa-0000-4000-8000-000000000007' // a resumed chat's current transcript
const S_EARLIER = 'aaaaaaaa-0000-4000-8000-000000000008' // the same chat's transcript from before it was resumed
const S_JOB = 'aaaaaaaa-0000-4000-8000-000000000009' // an app background run that just ended
const S_REUSED = 'aaaaaaaa-0000-4000-8000-00000000000b' // its process ended and another program got its number
const S_SWITCHED = 'aaaaaaaa-0000-4000-8000-00000000000c' // the old account's chat, touched as the app switched away

let tmp, usersRoot, home, claude, project, xdg, other

// Where the desktop app keeps its index on this system (the helper's appRoots()).
function appRoot(h) {
  if (process.platform === 'win32') return path.join(h, 'AppData', 'Local', 'Claude-Data', 'claude_test')
  if (process.platform === 'darwin') return path.join(h, 'Library', 'Application Support', 'Claude')
  return path.join(h, '.config', 'Claude')
}

function transcript(id, { upload = false, title } = {}) {
  const rows = [
    { type: 'user', sessionId: id, cwd: path.join(tmp, 'work'), timestamp: '2026-01-01T10:00:00Z', message: { role: 'user', content: [{ type: 'text', text: `hello from ${id.slice(-1)}` }, ...(upload ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: BIG } }] : [])] } },
    { type: 'assistant', sessionId: id, timestamp: '2026-01-01T10:00:05Z', message: { id: `msg_${id}`, role: 'assistant', model: 'claude-test-1', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 100, output_tokens: 20, cache_creation_input_tokens: 5, cache_read_input_tokens: 1 } } },
  ]
  if (title) rows.push({ type: 'custom-title', sessionId: id, customTitle: title })
  return rows.map(r => JSON.stringify(r)).join('\n') + '\n'
}

function writeSession(id, opts = {}, ageMs = 2 * DAY) {
  const file = path.join(project, `${id}.jsonl`)
  fs.writeFileSync(file, transcript(id, opts))
  fs.mkdirSync(path.join(claude, 'file-history', id), { recursive: true })
  fs.writeFileSync(path.join(claude, 'file-history', id, 'f.txt'), 'x')
  const t = new Date(Date.now() - ageMs)
  fs.utimesSync(file, t, t)
  return file
}

function run(cmd, ...extra) {
  const r = spawnSync(process.execPath, [HELPER, ...cmd.split(' '), '--users-root', usersRoot, '--cache', path.join(tmp, 'cache.json'), ...extra], {
    encoding: 'utf8',
    env: { ...process.env, XDG_DATA_HOME: xdg },
  })
  let body
  try {
    body = JSON.parse(r.stdout)
  } catch {
    assert.fail(`helper printed no JSON (exit ${r.status}): ${r.stderr || r.stdout}`)
  }
  return body
}

before(() => {
  // Inside the home folder, so a move to the bin stays on one disk on every system.
  tmp = fs.mkdtempSync(path.join(os.homedir(), '.sm-test-'))
  usersRoot = path.join(tmp, 'users')
  home = path.join(usersRoot, 'tester')
  claude = path.join(home, '.claude')
  project = path.join(claude, 'projects', '-work')
  xdg = path.join(tmp, 'xdg')
  fs.mkdirSync(project, { recursive: true })
  fs.mkdirSync(path.join(tmp, 'work'))
  // Protected folders that must survive everything.
  fs.mkdirSync(path.join(claude, 'skills', 'keep-me'), { recursive: true })
  fs.writeFileSync(path.join(claude, 'skills', 'keep-me', 'SKILL.md'), 'keep')

  writeSession(S_CLI, { upload: true })
  writeSession(S_APP, { title: 'App chat' })
  writeSession(S_DELETED)
  writeSession(S_LIVE, {}, 0)
  writeSession(S_GONE)
  writeSession(S_NEWFMT)
  writeSession(S_RESUMED)
  writeSession(S_EARLIER, {}, 4 * DAY)
  writeSession(S_JOB, {}, 0)
  writeSession(S_REUSED)
  writeSession(S_SWITCHED, {}, 0)
  // S_LIVE is held by a running Claude process (this test run stands in for it).
  fs.mkdirSync(path.join(claude, 'sessions'), { recursive: true })
  fs.writeFileSync(path.join(claude, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: S_LIVE }))
  // S_REUSED's process number now belongs to a program that is not Claude.
  other = process.platform === 'win32' ? spawn('ping', ['-n', '120', '127.0.0.1'], { stdio: 'ignore', windowsHide: true }) : spawn('sleep', ['120'], { stdio: 'ignore' })
  fs.writeFileSync(path.join(claude, 'sessions', `${other.pid}.json`), JSON.stringify({ pid: other.pid, sessionId: S_REUSED }))

  // The app index: the old account lists S_APP and marks S_DELETED deleted; the new account
  // was written last, so it is the one the app uses now.
  const sessions = path.join(appRoot(home), 'claude-code-sessions')
  const oldFolder = path.join(sessions, ACCOUNT_OLD, ORG)
  const newFolder = path.join(sessions, ACCOUNT_NEW, ORG)
  fs.mkdirSync(oldFolder, { recursive: true })
  fs.mkdirSync(newFolder, { recursive: true })
  fs.writeFileSync(path.join(oldFolder, `local_${S_APP}.json`), JSON.stringify({ sessionId: `local_${S_APP}`, cliSessionId: S_APP, cwd: path.join(tmp, 'work'), title: 'App chat', isArchived: true }))
  fs.writeFileSync(path.join(oldFolder, `deleted_${S_DELETED}`), String(Date.now()))
  fs.writeFileSync(path.join(oldFolder, `local_${S_SWITCHED}.json`), JSON.stringify({ sessionId: `local_${S_SWITCHED}`, cliSessionId: S_SWITCHED, cwd: path.join(tmp, 'work'), title: 'Switched away', isArchived: false }))
  const old = new Date(Date.now() - 3 * DAY)
  for (const f of fs.readdirSync(oldFolder)) fs.utimesSync(path.join(oldFolder, f), old, old)
  // Newer app versions drop cliSessionId once the chat's process ends and keep the transcript here.
  fs.writeFileSync(path.join(newFolder, 'local_bbbbbbbb-0000-4000-8000-000000000008.json'), JSON.stringify({ sessionId: 'local_bbbbbbbb-0000-4000-8000-000000000008', title: 'Newer entry', isArchived: false, lastAssistantCliSessionId: S_NEWFMT, priorCliSessionIds: [S_NEWFMT] }))
  fs.writeFileSync(path.join(newFolder, 'local_bbbbbbbb-0000-4000-8000-00000000000a.json'), JSON.stringify({ sessionId: 'local_bbbbbbbb-0000-4000-8000-00000000000a', cliSessionId: S_RESUMED, title: 'Resumed chat', priorCliSessionIds: [S_EARLIER] }))
  fs.writeFileSync(path.join(newFolder, 'local_bbbbbbbb-0000-4000-8000-000000000009.json'), JSON.stringify({ cliSessionId: 'bbbbbbbb-0000-4000-8000-000000000009', model: 'claude-test-1', title: 'Newest' }))
})

after(() => {
  other?.kill()
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('scan lists every session with its state, tokens and uploads', () => {
  const r = run('scan')
  assert.equal(r.ok, true, r.error)
  assert.equal(r.platform, process.platform)
  assert.equal(r.trash, process.platform === 'win32' ? 'Recycle Bin' : 'Trash')
  const by = Object.fromEntries(r.sessions.map(s => [s.id, s]))
  assert.equal(r.sessions.length, 11)
  // A resumed chat is one conversation: its earlier transcript points at the current one.
  assert.equal(by[S_EARLIER].partOf, S_RESUMED)
  assert.equal(by[S_RESUMED].partOf, undefined)
  assert.equal(by[S_NEWFMT].partOf, undefined)
  assert.equal(by[S_CLI].state, 'cli-only')
  assert.equal(by[S_CLI].uploads.count, 1)
  assert.equal(by[S_APP].state, 'archived')
  assert.equal(by[S_DELETED].state, 'deleted-in-app')
  assert.equal(by[S_DELETED].canRestore, true)
  assert.equal(by[S_NEWFMT].state, 'in-app')
  assert.equal(by[S_NEWFMT].account, ACCOUNT_NEW)
  assert.equal(by[S_NEWFMT].canDelete, false)
  // A transcript written in the last 15 minutes is never opened (a read of a file Claude is
  // still writing can block): its numbers are left for a later scan. A running Claude process
  // has it, so it is a chat.
  assert.equal(by[S_LIVE].isLive, true)
  assert.equal(by[S_LIVE].isStale, true)
  assert.equal(by[S_LIVE].kind, 'chat')
  assert.equal(by[S_LIVE].tokens.input, 0)
  // Just as new, but no process has it and the app lists it nowhere: a finished background run.
  assert.equal(by[S_JOB].isLive, true)
  assert.equal(by[S_JOB].kind, 'log')
  assert.equal(by[S_JOB].canDelete, false)
  // A process number another program has taken does not hold the chat open.
  assert.equal(by[S_REUSED].isLive, false)
  // Written just now, but only the old account lists it and no process holds it: it can be brought here.
  assert.equal(by[S_SWITCHED].isLive, false)
  assert.equal(by[S_SWITCHED].canMove, true)
  assert.equal(by[S_SWITCHED].account, ACCOUNT_OLD)
  assert.equal(r.total.input, 900)
  assert.equal(r.total.output, 180)
  const active = r.accounts.find(a => a.isAppActive)
  assert.equal(active?.accountUuid, ACCOUNT_NEW)
})

test('peek does not open a chat Claude is still writing', () => {
  const r = run('peek', '--ids', S_LIVE)
  assert.equal(r.ok, false)
  assert.match(r.error, /15 minutes/)
})

test('peek shows what is inside a chat', () => {
  const r = run('peek', '--ids', S_APP)
  assert.equal(r.ok, true, r.error)
  assert.equal(r.model, 'claude-test-1')
  assert.equal(r.promptCount, 1)
})

test('clearing uploads keeps the chat and shrinks it', () => {
  const file = path.join(project, `${S_CLI}.jsonl`)
  const before = fs.statSync(file).size
  const r = run('strip', '--ids', S_CLI)
  assert.equal(r.ok, true, r.error)
  assert.equal(r.results[0].ok, true, r.results[0].reason)
  assert.equal(r.results[0].blocks, 1)
  assert.ok(fs.statSync(file).size < before)
  assert.ok(!fs.existsSync(`${file}.sm-orig`), 'the original went to the bin')
  assert.match(fs.readFileSync(file, 'utf8'), /hello from 1/)
})

test('delete sends a session to the bin and refuses a live one', () => {
  const r = run('delete', '--ids', [S_GONE, S_LIVE].join(','))
  assert.equal(r.ok, true, r.error)
  const res = Object.fromEntries(r.results.map(x => [x.id, x]))
  assert.equal(res[S_GONE].ok, true, res[S_GONE].reason)
  assert.equal(res[S_LIVE].ok, false)
  assert.match(res[S_LIVE].reason, /running Claude process|15 minutes/)
  assert.ok(!fs.existsSync(path.join(project, `${S_GONE}.jsonl`)))
  assert.ok(!fs.existsSync(path.join(claude, 'file-history', S_GONE)))
  assert.ok(fs.existsSync(path.join(project, `${S_LIVE}.jsonl`)))
  assert.ok(fs.existsSync(path.join(claude, 'skills', 'keep-me', 'SKILL.md')), 'skills are never touched')
  if (process.platform === 'linux') {
    // freedesktop.org Trash: the item in files/, its note in info/.
    const info = fs.readFileSync(path.join(xdg, 'Trash', 'info', `${S_GONE}.jsonl.trashinfo`), 'utf8')
    assert.match(info, /^\[Trash Info\]\nPath=\/.+\nDeletionDate=\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\n$/)
    assert.ok(fs.existsSync(path.join(xdg, 'Trash', 'files', `${S_GONE}.jsonl`)))
  }
})

test('delete refuses a chat a newer app entry still lists', () => {
  const r = run('delete', '--ids', S_NEWFMT)
  assert.equal(r.results[0].ok, false)
  assert.ok(fs.existsSync(path.join(project, `${S_NEWFMT}.jsonl`)))
})

test('diagnostics describe the folders without ids or names', () => {
  const r = run('diag')
  assert.equal(r.ok, true, r.error)
  assert.match(r.report, /^### Session Manager diagnostics/)
  assert.match(r.report, new RegExp(`System: ${process.platform} `))
  assert.match(r.report, /claude-code-sessions: 2 account\(s\), 2 organization folder\(s\)/)
  for (const secret of [ACCOUNT_OLD, ACCOUNT_NEW, ORG, S_APP, 'tester', 'App chat', usersRoot]) {
    assert.ok(!r.report.includes(secret), `the report must not hold ${secret}`)
  }
})

test('a bad id is refused', () => {
  const r = run('delete', '--ids', '../skills/keep-me')
  assert.equal(r.results[0].ok, false)
  assert.ok(fs.existsSync(path.join(claude, 'skills', 'keep-me', 'SKILL.md')))
})

test('restore gives a chat deleted in the app a sidebar entry again', () => {
  const r = run('restore', '--ids', S_DELETED)
  assert.equal(r.ok, true, r.error)
  assert.equal(r.results[0].ok, true, r.results[0].reason)
  const sessions = path.join(appRoot(home), 'claude-code-sessions')
  const entry = JSON.parse(fs.readFileSync(path.join(sessions, ACCOUNT_NEW, ORG, `local_${S_DELETED}.json`), 'utf8'))
  assert.equal(entry.cliSessionId, S_DELETED)
  assert.equal(entry.isArchived, false)
  assert.ok(!fs.existsSync(path.join(sessions, ACCOUNT_OLD, ORG, `deleted_${S_DELETED}`)))
})

test('move brings a chat from another account into the active one', () => {
  const r = run('move', '--ids', [S_APP, S_SWITCHED].join(','))
  assert.equal(r.ok, true, r.error)
  for (const x of r.results) assert.equal(x.ok, true, x.reason)
  const sessions = path.join(appRoot(home), 'claude-code-sessions')
  const moved = JSON.parse(fs.readFileSync(path.join(sessions, ACCOUNT_NEW, ORG, `local_${S_APP}.json`), 'utf8'))
  assert.equal(moved.isArchived, false)
  assert.ok(!fs.existsSync(path.join(sessions, ACCOUNT_OLD, ORG, `local_${S_APP}.json`)))
})

test('forget removes an emptied account folder and never the one the app uses', () => {
  // After the restore and move above, the old account has no chat left.
  const sessions = path.join(appRoot(home), 'claude-code-sessions')
  const r = run('forget', '--ids', `${ACCOUNT_OLD},${ACCOUNT_NEW}`)
  assert.equal(r.ok, true, r.error)
  const byId = Object.fromEntries(r.results.map(x => [x.id, x]))
  assert.equal(byId[ACCOUNT_OLD].ok, true, byId[ACCOUNT_OLD].reason)
  assert.ok(!fs.existsSync(path.join(sessions, ACCOUNT_OLD)))
  assert.equal(byId[ACCOUNT_NEW].ok, false)
  assert.ok(fs.existsSync(path.join(sessions, ACCOUNT_NEW, ORG)))
  assert.ok(fs.existsSync(path.join(claude, 'skills', 'keep-me', 'SKILL.md')))
})

test('forget refuses an account that still has a chat in the sidebar', () => {
  const sessions = path.join(appRoot(home), 'claude-code-sessions')
  const busy = '44444444-4444-4444-8444-444444444444'
  const folder = path.join(sessions, busy, ORG)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'local_cccccccc-0000-4000-8000-000000000001.json'), JSON.stringify({ cliSessionId: 'cccccccc-0000-4000-8000-000000000001' }))
  const old = new Date(Date.now() - 5 * DAY)
  fs.utimesSync(path.join(folder, 'local_cccccccc-0000-4000-8000-000000000001.json'), old, old)
  const r = run('forget', '--ids', busy)
  assert.equal(r.results[0].ok, false)
  assert.match(r.results[0].reason, /still has chats/)
  assert.ok(fs.existsSync(folder))
})

test('auto-update sets only this marketplace autoUpdate, as the /plugin toggle does', () => {
  const plugins = path.join(tmp, 'plugins')
  fs.mkdirSync(plugins, { recursive: true })
  const list = path.join(plugins, 'known_marketplaces.json')
  const other = { source: { source: 'github', repo: 'someone/else' }, installLocation: '/x', lastUpdated: '2026-01-01T00:00:00.000Z' }
  fs.writeFileSync(list, JSON.stringify({ 'claude-session-manager': { source: { source: 'github', repo: 'owner/repo' }, lastUpdated: '2026-01-01T00:00:00.000Z' }, other }))
  const settings = path.join(tmp, 'settings.json')
  fs.writeFileSync(settings, JSON.stringify({ theme: 'dark', extraKnownMarketplaces: { 'claude-session-manager': { source: { source: 'github', repo: 'owner/repo' } } } }))
  const on = run('auto-update on', '--plugins-root', plugins, '--settings', settings)
  assert.equal(on.ok, true, on.error)
  const after = JSON.parse(fs.readFileSync(list, 'utf8'))
  assert.equal(after['claude-session-manager'].autoUpdate, true)
  assert.equal(after['claude-session-manager'].lastUpdated, '2026-01-01T00:00:00.000Z')
  assert.deepEqual(after.other, other)
  // A settings entry that does not name autoUpdate is left as it was.
  assert.equal(on.settingsMatched, false)
  assert.equal('autoUpdate' in JSON.parse(fs.readFileSync(settings, 'utf8')).extraKnownMarketplaces['claude-session-manager'], false)
  // One that names it is set to match, since it wins over the list.
  fs.writeFileSync(settings, JSON.stringify({ theme: 'dark', extraKnownMarketplaces: { 'claude-session-manager': { source: { source: 'github', repo: 'owner/repo' }, autoUpdate: true } } }))
  const off = run('auto-update off', '--plugins-root', plugins, '--settings', settings)
  assert.equal(off.ok, true, off.error)
  assert.equal(JSON.parse(fs.readFileSync(list, 'utf8'))['claude-session-manager'].autoUpdate, false)
  const s2 = JSON.parse(fs.readFileSync(settings, 'utf8'))
  assert.equal(s2.extraKnownMarketplaces['claude-session-manager'].autoUpdate, false)
  assert.equal(s2.theme, 'dark')
})

test('auto-update refuses when the marketplace is not added', () => {
  const plugins = path.join(tmp, 'plugins-empty')
  fs.mkdirSync(plugins, { recursive: true })
  fs.writeFileSync(path.join(plugins, 'known_marketplaces.json'), JSON.stringify({}))
  const r = run('auto-update on', '--plugins-root', plugins, '--settings', path.join(tmp, 'none.json'))
  assert.equal(r.ok, false)
  assert.match(r.error, /not added/)
})

test('profile collects instructions, memory and own prompts, with secrets hidden', () => {
  // A project of its own, so the other tests' sessions stay as they are.
  const pdir = path.join(claude, 'projects', '-profile-work')
  const work = path.join(tmp, 'profwork')
  fs.mkdirSync(path.join(pdir, 'memory'), { recursive: true })
  fs.mkdirSync(work, { recursive: true })
  fs.writeFileSync(path.join(claude, 'CLAUDE.md'), 'Reply briefly. My token: ghp_abcdefghijklmnopqrstuvwxyz0123')
  fs.writeFileSync(path.join(pdir, 'memory', 'MEMORY.md'), '- [index](feedback.md)')
  fs.writeFileSync(path.join(pdir, 'memory', 'feedback.md'), '---\nname: tests-first\n---\nRun the tests before every commit.')
  fs.writeFileSync(path.join(work, 'CLAUDE.md'), 'Use pnpm here.')
  fs.writeFileSync(path.join(work, 'AGENTS.md'), 'Agents: never push to main.')
  const id = 'aaaaaaaa-0000-4000-8000-0000000000f1'
  const user = (content, extra = {}) => JSON.stringify({ type: 'user', sessionId: id, cwd: work, message: { role: 'user', content }, ...extra })
  const rows = [
    user('Always use pnpm, never npm'),
    user('my key is sk-abcdefghijklmnopqrstuvwx and password: hunter2, mail me at bob@example.com'),
    user('<pasted_content id="p1">SECRET PASTE</pasted_content id="p1"> please fix this'),
    user('open C:\\Users\\tester\\notes.txt'),
    user('Always use pnpm, never npm'), // a resume repeats it
    user('<command-name>/sessions</command-name>'),
    user('meta text', { isMeta: true }),
    user([{ type: 'tool_result', tool_use_id: 't1', content: 'tool output' }]),
  ]
  const file = path.join(pdir, `${id}.jsonl`)
  fs.writeFileSync(file, rows.join('\n') + '\n')
  const old = new Date(Date.now() - DAY)
  fs.utimesSync(file, old, old)

  const r = run('profile')
  assert.equal(r.ok, true, r.error)
  assert.match(r.globalInstructions, /Reply briefly/)
  assert.doesNotMatch(r.globalInstructions, /ghp_/)
  const p = r.projects.find(x => x.name === '-profile-work')
  assert.ok(p, 'the project is listed')
  assert.deepEqual(p.memory.map(m => m.name), ['feedback']) // the MEMORY.md index is left out
  assert.match(p.instructions, /Use pnpm here/)
  assert.match(p.instructions, /never push to main/)
  const texts = r.prompts.filter(x => x.project === '-profile-work').map(x => x.text)
  assert.equal(texts.filter(t => t === 'Always use pnpm, never npm').length, 1)
  const all = JSON.stringify(r)
  assert.doesNotMatch(all, /sk-abcdefghijkl|hunter2|bob@example\.com|SECRET PASTE|meta text|tool output/)
  assert.ok(texts.some(t => t.includes('[secret]') && t.includes('[email]')))
  assert.ok(texts.some(t => t === 'please fix this'))
  assert.ok(texts.some(t => t.includes('Users\\<you>\\notes.txt')))
  assert.ok(!texts.some(t => t.startsWith('/sessions')))
})
