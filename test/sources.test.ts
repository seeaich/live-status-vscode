import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

import { Engine } from '../src/engine'
import { Claude, Talk, etaIn } from '../src/sources/claude'
import { Codex, Run, limitsIn } from '../src/sources/codex'
import { Conversation } from '../src/sources/gemini'
import { mergeGuests, numbered } from '../src/sources/guests'
import type { Guest } from '../src/sources/guests'
import type { HelperCall } from '../src/sources/helpers'
import { folderIn, helpersIn } from '../src/sources/helpers'
import { Plans, trackerIn } from '../src/sources/plan'
import { reportIn } from '../src/vendor/agents'
import { Usage, cachedIn, monitorIn, newer } from '../src/sources/usage'
import { GAP, Tail, isInside, spoken } from '../src/sources/util'

const T0 = Date.parse('2026-12-28T10:00:00Z')
const at = (s: number): string => new Date(T0 + s * 1000).toISOString()
const person = (s: number, text: string): object => ({ type: 'user', timestamp: at(s), origin: { kind: 'human' }, message: { content: text } })
const uses = (s: number, id: string, name: string, input: object): object => ({ type: 'assistant', timestamp: at(s), message: { model: 'claude-opus-5-6', stop_reason: 'tool_use', content: [{ type: 'tool_use', id, name, input }] } })
const result = (s: number, id: string, more: object = {}, block: object = {}): object => ({ type: 'user', timestamp: at(s), message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x', ...block }] }, ...more })
const says = (s: number, text: string): object => ({ type: 'assistant', timestamp: at(s), message: { model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'text', text }] } })
const note = (s: number, id: string, status = 'completed'): object => ({ type: 'queue-operation', operation: 'enqueue', timestamp: at(s), content: `<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>${id}</tool-use-id>\n<status>${status}</status>\n</task-notification>` })
const talkOf = (...lines: object[]): Talk => {
  const t = new Talk('s')
  for (const l of lines) t.add(l)
  return t
}

const helperIn = (c: string): string | undefined => helpersIn(c)[0]?.brand
test('helper calls are told from mentions of them', () => {
  assert.equal(helperIn('codex exec --skip-git-repo-check "Review" < /dev/null'), 'codex')
  assert.equal(helperIn('cd /c/x && s=$(date +%s); codex exec "a; b" < /dev/null'), 'codex')
  assert.equal(helperIn('agy -p "Reconcile" --print-timeout 10m'), 'gemini')
  assert.equal(helperIn('cat > b.txt <<\'E\'\nRead this\nE\nagy --model x -p "$(cat b.txt)"'), 'gemini')
  assert.equal(helperIn('timeout 600 codex exec "x"'), 'codex')
  assert.equal(helperIn('grep -n "codex exec" notes.md'), undefined)
  assert.equal(helperIn('echo hi # agy'), undefined)
  assert.equal(helperIn("cat > b.txt <<'E'\ncodex exec foo\nE\nls"), undefined)
  assert.equal(helperIn('which codex agy'), undefined)
  assert.equal(helperIn('codex -m gpt-6 exec "Review this"'), 'codex')
  assert.equal(helperIn('codex login; echo exec'), undefined)
  assert.deepEqual(helpersIn('codex exec "a" & agy -p "b"'), [{ brand: 'codex', brief: 'a' }, { brand: 'gemini', brief: 'b' }])
  const briefs = (c: string): string[] => helpersIn(c).map(h => h.brief)
  assert.deepEqual(briefs('cd "C:/Projects/shop/tools" && codex exec "Check totals" < /dev/null'), ['Check totals'])
  assert.deepEqual(briefs('codex exec -C "C:/x y" --skip-git-repo-check "Say \\"hi\\"" > "out file.txt"'), ['Say "hi"'])
  assert.deepEqual(briefs('codex exec -s read-only "$(cat "a b.md")" -o "last.txt"'), [''])
  assert.deepEqual(briefs('agy --model "g 3" -p "Read it" --print-timeout 10m; codex exec "$(cat b.txt)"'), ['Read it', ''])
  assert.deepEqual(briefs("cat > b.txt <<'E'\ncodex exec \"no\"\nE\ncodex exec 'One' ; codex exec 'Two'"), ['One', 'Two'])
})

test('a conversation counts where it works, not only where it was opened', () => {
  assert.deepEqual(['cd /c/Code/X && ls', 'cd "C:\\A b" ; x', 'git -C C:/Y status', 'cd src && ls', 'echo cd /c/x'].map(folderIn), ['c:/Code/X', 'C:\\A b', 'C:/Y', '', ''])
  const t = talkOf(person(0, 'Go'), uses(1, 'a', 'Edit', { file_path: 'C:\\Code\\X\\a.ts' }), uses(2, 'b', 'Read', { file_path: 'C:\\Other\\a.ts' }))
  assert.equal(t.places.size, 0)
  t.add(result(3, 'a'))
  assert.deepEqual([...t.places.keys()], ['C:\\Code\\X'])
  // One that was declined was never there.
  t.add(uses(4, 'c', 'Write', { file_path: 'C:\\Code\\Y\\b.ts' }))
  t.add(result(5, 'c', { permissionDecision: { decision: 'reject' } }, { is_error: true }))
  assert.equal(t.places.size, 1)
})

test('a turn: prompt, call, answer', () => {
  const t = talkOf(person(0, 'Fix the <b>bug</b>'), uses(2, 'a', 'Bash', { command: 'ls', description: 'List' }))
  assert.equal(t.calls[0]?.state, 'läuft')
  assert.equal(t.turnEndedAt, undefined)
  t.add(result(5, 'a'))
  assert.equal(t.calls[0]?.state, 'ok')
  t.add(says(8, 'Done.'))
  assert.equal(t.turnEndedAt, T0 + 8000)
  assert.equal(t.outcome, 'fertig')
  t.add(person(20, 'More'))
  assert.equal(t.turnAt, T0 + 20_000)
  assert.equal(t.turnEndedAt, undefined)
})

test('a message sent in the middle does not restart the clock; a stop ends it', () => {
  const t = talkOf(person(0, 'One'), uses(2, 'a', 'Read', { file_path: 'C:\\x\\y.ts' }), person(3, 'Also this'))
  assert.equal(t.turnAt, T0)
  assert.equal(t.prompt, 'Also this')
  t.add({ type: 'user', timestamp: at(9), message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } })
  assert.equal(t.outcome, 'abgebrochen')
  assert.equal(t.calls[0]?.state, 'fehler')
})

test('a helper in the background runs until its notification', () => {
  const t = talkOf(person(0, 'Go'), uses(1, 'h', 'Bash', { command: 'codex exec "Review it"', description: 'Codex review', run_in_background: true }), result(2, 'h', { toolUseResult: { backgroundTaskId: 'b1' } }))
  assert.equal(t.helpers[0]?.endedAt, undefined)
  t.add(note(300, 'h'))
  assert.equal(t.helpers[0]?.endedAt, T0 + 300_000)
  const failed = talkOf(person(0, 'Go'), uses(1, 'h', 'Bash', { command: 'agy -p "x"' }), result(2, 'h', {}, { is_error: true }))
  assert.equal(failed.helpers[0]?.isFailed, true)
})

test('task tools and the todo list make the steps', () => {
  const t = talkOf(person(0, 'Go'), uses(1, 'a', 'TaskCreate', { subject: 'First' }), result(1, 'a', { toolUseResult: { task: { id: '1', subject: 'First' } } }), uses(2, 'b', 'TaskUpdate', { taskId: '1', status: 'in_progress' }))
  assert.deepEqual(t.steps.map(x => [x.content, x.status]), [['First', 'in_progress']])
  t.add(uses(5, 'c', 'TodoWrite', { todos: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'pending' }] }))
  assert.deepEqual(t.steps.map(x => x.status), ['completed', 'pending'])
})

test('codex: a run, its steps, its end and its limits', () => {
  const r = new Run()
  const ev = (s: number, payload: object): object => ({ type: 'event_msg', timestamp: at(s), payload })
  r.add({ type: 'session_meta', timestamp: at(0), payload: { cwd: 'C:\\Code\\X', source: 'exec' } })
  r.add(ev(0, { type: 'task_started', started_at: T0 / 1000 }))
  r.add(ev(1, { type: 'item_completed', item: { type: 'CommandExecution', command: ['pwsh.exe', '-NoProfile', '-Command', 'git diff'] }, completed_at_ms: T0 + 1000 }))
  assert.equal(r.calls[0]?.detail, 'git diff')
  assert.equal(r.endedAt, undefined)
  r.add(ev(2, { type: 'token_count', rate_limits: { primary: { used_percent: 16, window_minutes: 300, resets_at: 1 }, secondary: { used_percent: 2, window_minutes: 10080 } } }))
  assert.deepEqual(r.limits?.limits.map(l => [l.kind, l.percentUsed]), [['five_hour', 16], ['seven_day', 2]])
  r.add(ev(9, { type: 'task_complete', completed_at: T0 / 1000 + 9, last_agent_message: 'All fine' }))
  assert.equal(r.endedAt, T0 + 9000)
  assert.equal(limitsIn({}, 0), undefined)
})

test('gemini: over with the first answer that calls no tool', () => {
  const c = new Conversation()
  c.add({ type: 'USER_INPUT', created_at: at(0), content: '<USER_REQUEST>\nCheck the totals\n</USER_REQUEST>' })
  assert.equal(c.prompt, 'Check the totals')
  c.add({ type: 'PLANNER_RESPONSE', status: 'DONE', step_index: 1, created_at: at(1), tool_calls: [{ name: 'run_command', args: { CommandLine: '"dir"' } }] })
  assert.equal(c.isOver, false)
  assert.deepEqual([c.calls[0]?.tool, c.calls[0]?.detail], ['run command', 'dir'])
  c.add({ type: 'PLANNER_RESPONSE', status: 'DONE', step_index: 2, created_at: at(5), content: 'They match.' })
  assert.equal(c.isOver, true)
})

test('a call and its own transcript make one line', () => {
  const call = { id: 'h', call: 'h', brand: 'codex' as const, session: 's', description: 'Codex review', brief: '', startedAt: T0 }
  const run = { id: 'codex:1', brand: 'codex' as const, description: 'x', model: 'm', startedAt: T0 + 3000, state: 'läuft' as const, last: '', doing: 'Reading' }
  const inX = (agent: typeof run): Guest => ({ agent, folders: ['C:\\X'] })
  const one = mergeGuests([call], [inX(run)], () => 'C:\\X\\deep')
  assert.equal(one.length, 1)
  assert.deepEqual([one[0]?.agent.description, one[0]?.agent.doing, one[0]?.agent.state], ['Codex review', 'Reading', 'läuft'])
  // It belongs to the folder it runs in and to that of whoever called it.
  assert.deepEqual(one[0]?.folders, ['C:\\X', 'C:\\X\\deep'])
  // Before its transcript appears it is the same line already.
  const recent = { ...call, startedAt: Date.now() - 5000 }
  const early = mergeGuests([recent], [], () => undefined)[0]?.agent
  const late = mergeGuests([recent], [inX({ ...run, startedAt: Date.now() - 3000 })], () => 'C:\\X')[0]?.agent
  assert.deepEqual([early?.id, early?.role, early?.description], [late?.id, late?.role, late?.description])
  assert.equal(late?.doing, 'Reading')
  const done = mergeGuests([{ ...call, endedAt: T0 + 60_000 }], [inX(run)], () => 'C:\\X')
  assert.deepEqual([done[0]?.agent.state, numbered(done, () => T0 + 90_000)[0]?.isPast, numbered(done, () => T0)[0]?.isPast], ['fertig', true, undefined])
  assert.equal(mergeGuests([call], [inX({ ...run, startedAt: T0 + 900_000 })], () => undefined).length >= 1, true)
})

test('two calls begun together each keep their own transcript', () => {
  const call = (id: string, brief: string): HelperCall => ({ id, call: id, brand: 'codex', session: id, description: id, brief, startedAt: T0 })
  const run = (id: string, task: string, folder: string, s: number): Guest => ({ folders: [folder], agent: { id, brand: 'codex', description: '', model: '', startedAt: T0 + s * 1000, state: 'läuft', last: id, task } })
  const byBrief = mergeGuests([call('one', 'Review the label printing code'), call('two', 'Review the stock count screens')], [run('r2', 'Review the stock count screens', 'C:\\Z', 1), run('r1', 'Review the label printing code', 'C:\\Z', 2)], () => undefined)
  assert.deepEqual(byBrief.map(r => [r.agent.description, r.agent.last]).sort(), [['one', 'r1'], ['two', 'r2']])
  const byFolder = mergeGuests([call('one', ''), call('two', '')], [run('r2', 'x', 'C:\\two\\sub', 1), run('r1', 'x', 'C:\\one', 2)], id => `C:\\${id}`)
  assert.deepEqual(byFolder.map(r => [r.agent.description, r.agent.last]).sort(), [['one', 'r1'], ['two', 'r2']])
})

test('an answer made for a program is not told by its first line', () => {
  assert.equal(reportIn('{\n  "glance_test": {'), 'Report is ready')
  assert.equal(reportIn('```json\n[{"a":1}]'), 'Report is ready')
  assert.equal(reportIn('[Tracker] is fine'), '[Tracker] is fine')
})

test('the build tracker is read as data, never run', () => {
  const text = `// note\nwindow.PLAN = {\n  // c\n  "project": "P", "say": "One. Two.", "next": "Then D", "now": "Check screens",\n  "waiting": ["Say yes", "Look"],\n  "phases": [\n {"name":"A","status":"done","steps":[]},\n {"name":"B","status":"next","steps":[{"text":"x","status":"done"},{"text":"y","status":"todo"}]},\n {"name":"Check screens v1","status":"current","steps":[{"text":"z","status":"doing"}]},\n {"name":"D","status":"later","steps":[]},\n ],\n};\n`
  const p = trackerIn(text)
  assert.deepEqual(p?.roadmap.stretches.map(s => s.state), ['fertig', 'läuft', 'läuft', 'offen'])
  assert.equal(p?.roadmap.stretches[2]?.isNear, true)
  assert.equal(p?.waiting?.title, '2 things wait for you')
  assert.deepEqual(p?.waiting?.items, ['Say yes', 'Look'])
  assert.deepEqual(p?.project, { name: 'P', say: 'One. Two.', now: 'Check screens', next: 'Then D' })
  assert.equal(trackerIn('window.PLAN = (() => { globalThis.hacked = 1; return {phases: []} })();'), null)
  assert.equal((globalThis as any).hacked, undefined)
})

test('limits from both places', () => {
  assert.deepEqual(cachedIn({ cachedUsageUtilization: { fetchedAtMs: 5, utilization: { five_hour: { utilization: 7, utilization_precise: 6.5, resets_at: 'r' }, seven_day_opus: null } } })?.limits, [{ kind: 'five_hour', percentUsed: 6.5, resetsAt: 'r' }])
  assert.equal(monitorIn({ poll_ok: true, updated_unix: 2, data: { claude_code: { session: { available: true, percentage: 6 } } } })[0]?.at, 2000)
  assert.equal(cachedIn({}), null)
})

test('the Usage Monitor tells of all three tools, and Gemini is not mixed up with its other pool', async () => {
  const w = (percentage: number | null, available = true): object => ({ available, percentage, resets_at: { secs_since_epoch: 1798998252 } })
  const raw = (at: number, data: object): string => JSON.stringify({ poll_ok: true, updated_unix: at, data })
  const pools = { antigravity_external: { session: w(90), weekly: w(91) }, antigravity: { session: w(90), weekly: w(91) } }
  assert.deepEqual(monitorIn(JSON.parse(raw(5, pools))), [])
  assert.deepEqual(monitorIn({ poll_ok: false, data: { codex: { session: w(1) } } }), [])
  assert.deepEqual(monitorIn(JSON.parse(raw(5, { antigravity_gemini: { session: w(null, false), weekly: w(null, false) } }))), [])

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-'))
  const file = path.join(dir, 'ClaudeCodeUsageMonitor', 'usage-cache.json')
  fs.mkdirSync(path.dirname(file))
  fs.writeFileSync(file, raw(5, { ...pools, codex: { session: w(3), weekly: w(8) }, antigravity_gemini: { session: w(0), weekly: w(12) } }))
  const usage = new Usage(path.join(dir, 'none.json'), dir)
  const first = await usage.read()
  assert.deepEqual(first.gemini?.limits.map(l => [l.kind, l.percentUsed]), [['five_hour', 0], ['seven_day', 12]])
  assert.equal(first.gemini?.limits[1]?.resetsAt, new Date(1798998252000).toISOString())
  assert.equal(first.codex?.limits[1]?.percentUsed, 8)
  // Left out once, Gemini keeps its last reading and the age of it.
  fs.writeFileSync(file, raw(9, { codex: { session: w(4), weekly: w(8) } }))
  fs.utimesSync(file, new Date(), new Date(Date.now() + 5000))
  const then = await usage.read()
  assert.deepEqual([then.codex?.at, then.gemini?.at], [9000, 5000])
  assert.equal(newer(first.codex, then.codex), then.codex)
  assert.equal(newer(then.codex, first.codex), then.codex)
  fs.rmSync(dir, { recursive: true })
})

test('a growing file is read once, with pieces of lines put together', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'live-')), 'a.jsonl')
  fs.writeFileSync(file, '{"n":1}\n{"n":')
  const t = new Tail(file)
  assert.deepEqual(await t.read(), [{ n: 1 }])
  fs.appendFileSync(file, '2,"ü":"ä"}\n')
  assert.deepEqual(await t.read(), [{ n: 2, ü: 'ä' }])
  assert.deepEqual(await t.read(), [])
  fs.writeFileSync(file, Array.from({ length: 100 }, (_, i) => `{"n":${i}}\n`).join(''))
  const cut = await new Tail(file, 50, true).read()
  assert.equal(cut[0].n, 0)
  assert.equal(cut.at(-1).n, 99)
  assert.ok(cut.length < 10)
})

test('a session on disk, with an agent, and the approval signal', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'))
  const talk = path.join(home, 'projects', 'C--P')
  fs.mkdirSync(path.join(talk, 'sid', 'subagents'), { recursive: true })
  fs.mkdirSync(path.join(home, 'sessions'))
  fs.mkdirSync(path.join(home, 'hooks'))
  const now = Date.now()
  const iso = (ms: number): string => new Date(ms).toISOString()
  const lines = (...l: object[]): string => l.map(x => `${JSON.stringify(x)}\n`).join('')
  fs.writeFileSync(path.join(home, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'sid', cwd: 'C:\\P', status: 'busy', name: 'My chat', nameSource: 'user' }))
  fs.writeFileSync(path.join(talk, 'sid.jsonl'), lines({ ...person(0, 'Go'), timestamp: iso(now - 60_000) }, { ...uses(0, 'a1', 'Agent', { description: 'Test it' }), timestamp: iso(now - 50_000) }, { ...result(0, 'a1', { toolUseResult: { isAsync: true } }), timestamp: iso(now - 49_000) }))
  fs.writeFileSync(path.join(talk, 'sid', 'subagents', 'agent-x1.jsonl'), lines({ ...person(0, 'Test the thing'), timestamp: iso(now - 49_000) }, { type: 'assistant', timestamp: iso(now - 30_000), message: { stop_reason: 'tool_use', content: [{ type: 'text', text: 'STATUS: 40 % | Running the suite' }] } }))
  fs.writeFileSync(path.join(talk, 'sid', 'subagents', 'agent-x1.meta.json'), JSON.stringify({ agentType: 'reviewer', description: 'Test it', toolUseId: 'a1' }))
  const claude = new Claude(home)
  const [s] = await claude.read(['c:/p'])
  assert.deepEqual([s?.title, s?.status.phase, s?.agents.length], ['My chat', 'denkt', 1])
  assert.deepEqual([s?.agents[0]?.state, s?.agents[0]?.percent, s?.agents[0]?.role], ['läuft', 40, 'test'])
  assert.equal((await claude.read(['C:/Other'])).length, 0)
  fs.appendFileSync(path.join(talk, 'sid.jsonl'), lines({ type: 'system', subtype: 'api_error', timestamp: iso(now - 25_000) }))
  assert.equal((await claude.read(null))[0]?.status.outcome, 'API-Fehler')
  // Its turn ends while the agent goes on: the session stays busy, and it waits.
  fs.writeFileSync(path.join(home, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'sid', cwd: 'C:\\P', status: 'busy', statusUpdatedAt: now - 60_000 }))
  fs.appendFileSync(path.join(talk, 'sid.jsonl'), lines({ ...says(0, 'Both are running.'), timestamp: iso(now - 20_000) }))
  const resting = (await claude.read(null))[0]
  assert.deepEqual([resting?.status.phase, resting?.status.outcome, resting?.status.turnStartedAt], ['wartet', '', now - 20_000])
  fs.writeFileSync(path.join(home, 'hooks', 'claude-signal'), 'input 1 sid')
  assert.equal((await claude.read(null))[0]?.status.phase, 'freigabe')
  fs.appendFileSync(path.join(talk, 'sid.jsonl'), lines({ ...note(0, 'a1'), timestamp: iso(now - 1000) }))
  assert.equal((await claude.read(null))[0]?.agents[0]?.state, 'fertig')
})

test('a command in the background keeps an idle session at work until it is over', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'home-'))
  const talk = path.join(home, 'projects', 'C--P')
  fs.mkdirSync(talk, { recursive: true })
  fs.mkdirSync(path.join(home, 'sessions'))
  const now = Date.now()
  const at = (s: number, o: object): string => `${JSON.stringify({ ...o, timestamp: new Date(now + s * 1000).toISOString() })}\n`
  const out = path.join(home, 'b1.output')
  const session = (startedAt: number): void => fs.writeFileSync(path.join(home, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'sid', cwd: 'C:\\P', status: 'idle', startedAt, statusUpdatedAt: now - 38_000 }))
  const write = (command: string): void => {
    fs.writeFileSync(out, 'collecting\n')
    fs.writeFileSync(path.join(talk, 'sid.jsonl'), at(-60, person(0, 'Go')) + at(-50, uses(0, 'b', 'Bash', { command, description: 'Full test run [ETA 75 min: second run]', run_in_background: true })) + at(-49, result(0, 'b', { toolUseResult: { backgroundTaskId: 'b1', backgroundOutputPath: out } })) + at(-40, { ...says(0, 'It is running.') }))
  }
  const read = async (c = new Claude(home)): Promise<any> => (await c.read(null))[0]
  session(now - 90_000)
  write('python run_tests.py')
  const claude = new Claude(home)
  const s = await read(claude)
  assert.deepEqual([s.status.phase, s.doneAt, s.background[0].what, s.status.turnStartedAt, s.status.eta?.left], ['wartet', undefined, 'Full test run', now - 50_000, 'second run'])
  // Its output says that it is over, and then that is when the job was.
  fs.appendFileSync(out, '5 passed\n\n[exited with code 0]\n')
  const over = await read(claude)
  assert.equal(over.status.phase, 'bereit')
  assert.ok(over.doneAt >= now - 1000)
  // Of an earlier run of the program none is left, a server is nothing to wait for, and one can be stopped.
  write('python run_tests.py')
  session(now - 10_000)
  assert.equal((await read()).status.phase, 'bereit')
  session(now - 90_000)
  for (const c of ['npm run dev', 'cd app && python -m app.serve > x.log']) {
    write(c)
    assert.equal((await read()).status.phase, 'bereit', c)
  }
  write('python run_tests.py tests/server')
  assert.equal((await read()).status.phase, 'wartet')
  fs.appendFileSync(path.join(talk, 'sid.jsonl'), at(-30, uses(0, 'k', 'TaskStop', { task_id: 'b1' })) + at(-29, result(0, 'k')) + at(-28, says(0, 'Stopped.')))
  assert.equal((await read()).status.phase, 'bereit')
})

test('paths and words', () => {
  assert.ok(isInside('C:\\Code\\Shop\\_helper\\x', 'c:\\code\\shop'))
  assert.ok(!isInside('C:\\Code\\Shop-work', 'C:\\Code\\Shop'))
  assert.ok(isInside('file:///C:/Code/Shop/_helper', 'C:\\Code\\Shop'))
  assert.equal(spoken('<system-reminder>no</system-reminder>yes'), 'yes')
})

const callOf = (id: string, command: string, more: Partial<HelperCall> = {}): HelperCall => ({ id, call: id, brand: 'codex', session: 's', description: id, brief: helpersIn(command)[0]?.brief ?? '', startedAt: T0, ...more })
const runOf = (id: string, task: string, folder: string, s: number, more: Partial<Guest> = {}): Guest => ({ folders: [folder], isHelper: true, agent: { id, brand: 'codex', description: '', model: '', startedAt: T0 + s * 1000, state: 'läuft', last: id, task }, ...more })

test('a call never takes the run of somebody else', () => {
  const cwd = (): string => 'C:\\A'
  const last = (calls: HelperCall[], runs: Guest[]): string[] => mergeGuests(calls, runs, cwd).map(r => r.agent.last)
  const now = { startedAt: Date.now() - 4000 }
  const late = (g: Guest): Guest => ({ ...g, agent: { ...g.agent, startedAt: Date.now() - 1000 } })
  // Of another folder, begun by a person, or with another brief: two lines, not one.
  assert.equal(last([callOf('c', 'codex exec "$(cat b.txt)"', now)], [late(runOf('r', 'Review something else', 'C:\\B', 0))]).length, 2)
  assert.equal(last([callOf('c', 'codex exec "$(cat b.txt)"', now)], [late(runOf('r', 'x', 'C:\\A', 0, { isHelper: false }))]).length, 2)
  assert.equal(last([callOf('c', 'codex exec "Review the label printing code"', now)], [late(runOf('r', 'Review something else', 'C:\\A', 0))]).length, 2)
  // The same words hours later in another project, and a folder nobody knows, are no proof.
  assert.ok(mergeGuests([callOf('c', 'codex exec "Review"')], [runOf('r', 'Review', 'C:\\B', 7000)], cwd).some(r => r.agent.id === 'r'))
  assert.equal(last([callOf('c', 'codex exec "$(cat b.txt)"', now)], [{ ...late(runOf('r', 'x', '', 0)), folders: [] }]).length, 2)
  // Its own, also where the command took minutes to get to it.
  assert.deepEqual(last([callOf('c', 'prepare; codex exec "Review the label printing code"')], [runOf('r', 'Review the label printing code', 'C:\\A', 240)]), ['r'])
  // A guess does not take what another call is sure of.
  const both = mergeGuests([callOf('guess', 'codex exec "$(cat b.txt)"'), callOf('sure', 'codex exec "Review the label printing code"')], [runOf('r1', 'Review the label printing code', 'C:\\A', 1), runOf('r2', 'Whatever the file said', 'C:\\A', 5)], cwd)
  assert.deepEqual(both.map(r => [r.agent.description, r.agent.last]).sort(), [['guess', 'r2'], ['sure', 'r1']])
})

test('a running call outlives twenty that are over', () => {
  const t = talkOf(person(0, 'Go'), uses(1, 'long', 'Bash', { command: 'codex exec "x"', run_in_background: true }), result(2, 'long', { toolUseResult: { backgroundTaskId: 'b' } }))
  for (let i = 0; i < 25; i++) for (const l of [uses(3 + i, `s${i}`, 'Bash', { command: 'agy -p "x"' }), result(3 + i, `s${i}`)]) t.add(l)
  assert.ok(t.helpers.length <= 22)
  assert.equal(t.helpers[0]?.id, 'long')
})

test('a codex run is followed although Windows leaves the time of its file as it was', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-'))
  const d = new Date()
  const folder = path.join(home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
  fs.mkdirSync(folder, { recursive: true })
  const file = path.join(folder, 'rollout-x-01a2bcf4-2622-7ad0-bc05-786b2c0d3dcf.jsonl')
  const from = Date.now() - 20 * 60_000
  const frozen = new Date(from)
  const add = (s: number, type: string, payload: object): void => {
    fs.appendFileSync(file, `${JSON.stringify({ type, timestamp: new Date(from + s * 1000).toISOString(), payload })}\n`)
    fs.utimesSync(file, frozen, frozen)
  }
  add(0, 'session_meta', { cwd: 'C:\\A', source: 'exec' })
  add(0, 'event_msg', { type: 'task_started', started_at: from / 1000 })
  const codex = new Codex(home)
  await codex.read()
  add(1100, 'turn_context', { model: 'gpt-6.3-astra' })
  add(1150, 'event_msg', { type: 'item_completed', item: { type: 'AgentMessage', content: [{ text: 'Reading the engine' }] } })
  const [going] = await codex.read()
  assert.deepEqual([going?.agent.state, going?.agent.model, going?.agent.doing, going?.isHelper], ['läuft', 'gpt-6.3-astra', 'Reading the engine', true])
  add(1190, 'event_msg', { type: 'task_complete', last_agent_message: 'All fine' })
  const [over] = await codex.read()
  assert.deepEqual([over?.agent.state, over?.agent.report], ['fertig', 'All fine'])
  // A second task in the same run does not show the first one's answer.
  add(1195, 'event_msg', { type: 'task_started', started_at: from / 1000 + 1195 })
  add(1196, 'event_msg', { type: 'turn_aborted' })
  assert.equal((await codex.read())[0]?.agent.report, '')
})

test('a line too long to keep is left out whole, and what comes after it counts', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'long-')), 'a.jsonl')
  fs.writeFileSync(file, '{"n":1}\n')
  const t = new Tail(file)
  await t.read()
  fs.appendFileSync(file, 'x'.repeat(41_000_000))
  for (let i = 0; i < 6; i++) assert.deepEqual(await t.read(), [])
  fs.appendFileSync(file, '\n{"n":2}\n')
  assert.deepEqual(await t.read(), [{ n: 2 }])
  // The first line is told also where the cut runs through it.
  fs.writeFileSync(file, `{"first":"${'y'.repeat(300)}"}\n{"n":3}\n`)
  assert.deepEqual((await new Tail(file, 100, true).read()).map(x => (x === GAP ? 'gap' : Object.keys(x)[0])), ['first', 'gap', 'n'])
})

test('one source that fails leaves the others standing', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'engine-'))
  fs.mkdirSync(path.join(home, 'build-status'))
  fs.writeFileSync(path.join(home, 'build-status', 'plan-data.js'), 'window.PLAN = {"project":"P","phases":[]};')
  const warned: string[] = []
  const e = new Engine({ claude: home, claudeConfig: path.join(home, 'x.json'), codex: home, gemini: home }, w => warned.push(w))
  ;(e as any).codex.read = async () => { throw new Error('broken') }
  await e.read([home], false, [])
  const s = await e.read([home], false, [])
  assert.equal(s.project?.name, 'P')
  assert.equal(warned.length, 1)
  assert.equal(monitorIn({ data: { claude_code: { session: { available: true, percentage: 6, resets_at: { secs_since_epoch: 'invalid' } } } } })[0]?.limits[0]?.resetsAt, undefined)
})

test('a tracker keeps its own past only, and a broken one is not read over and over', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-'))
  fs.mkdirSync(path.join(root, 'docs'))
  fs.mkdirSync(path.join(root, 'build-status'))
  const map = path.join(root, 'docs', 'roadmap.json')
  const tracker = path.join(root, 'build-status', 'plan-data.js')
  fs.writeFileSync(map, JSON.stringify({ goal: 'G', phases: [{ name: 'A: look', state: 'review' }] }))
  const plans = new Plans()
  assert.equal((await plans.read([root]))?.waiting?.action, 'approve')
  fs.writeFileSync(map, '{"goal":')
  assert.equal((await plans.read([root]))?.waiting?.action, 'approve')
  fs.rmSync(map)
  fs.writeFileSync(tracker, 'window.PLAN = {"phases": [')
  // Both saves bear the same time, as they do when one follows the other at once.
  const same = new Date()
  fs.utimesSync(tracker, same, same)
  assert.equal(await plans.read([root]), null)
  fs.writeFileSync(tracker, 'window.PLAN = {"project":"Now it is whole","phases":[]}')
  fs.utimesSync(tracker, same, same)
  assert.equal((await plans.read([root]))?.project.name, 'Now it is whole')
})

const answer = (s: number, id: string, [input, made, cached, output]: [number, number, number, number], stop = 'tool_use'): object => ({ type: 'assistant', timestamp: at(s), message: { id, model: 'claude-opus-5-6', stop_reason: stop, content: [], usage: { input_tokens: input, cache_creation_input_tokens: made, cache_read_input_tokens: cached, output_tokens: output } } })

test('claude: tokens count once an answer, from one thing asked to the next', () => {
  const t = talkOf(person(0, 'Go'), answer(1, 'm1', [2, 100, 5000, 30]), answer(2, 'm1', [2, 100, 5000, 30]), answer(3, 'm2', [3, 10, 5100, 7]))
  assert.deepEqual(t.burn.tokens, { read: 115, written: 37, cached: 10100 })
  // The last word on an answer is the one that counts.
  t.add(answer(4, 'm2', [3, 10, 5100, 9]))
  assert.equal(t.burn.tokens?.written, 39)
  t.add(person(5, 'And this'))
  assert.equal(t.burn.tokens?.read, 115, 'a message in the middle goes on with the same work')
  t.add(answer(6, 'm3', [1, 0, 0, 1], 'end_turn'))
  t.add(person(9, 'Next thing'))
  assert.equal(t.burn.tokens, undefined)
  t.add(answer(10, 'm4', [5, 0, 0, 5]))
  assert.deepEqual(t.burn.tokens, { read: 5, written: 5, cached: 0 })
})

test('claude: an agent counts all of its run, and a part that was not read is told', () => {
  const agent = new Talk('a', true)
  for (const l of [person(0, 'Task'), GAP, answer(1, 'm1', [1, 0, 0, 1], 'end_turn'), person(3, 'More'), answer(4, 'm2', [1, 0, 0, 1])]) agent.add(l)
  assert.deepEqual(agent.burn.tokens, { read: 2, written: 2, cached: 0, isPartial: true })
  const t = talkOf(GAP, answer(1, 'm1', [1, 0, 0, 1], 'end_turn'))
  assert.equal(t.burn.tokens?.isPartial, true)
  t.add(person(3, 'New'))
  t.add(answer(4, 'm2', [1, 0, 0, 1]))
  assert.equal(t.burn.tokens?.isPartial, undefined, 'the new job was read whole')
})

test('codex: tokens of this task only, without what it went over again', () => {
  const count = (total: [number, number, number], last: [number, number, number]): object => {
    const u = ([input_tokens, cached_input_tokens, output_tokens]: [number, number, number]): object => ({ input_tokens, cached_input_tokens, output_tokens, total_tokens: input_tokens + output_tokens })
    return { type: 'event_msg', timestamp: at(1), payload: { type: 'token_count', info: { total_token_usage: u(total), last_token_usage: u(last) } } }
  }
  const start = { type: 'event_msg', timestamp: at(0), payload: { type: 'task_started' } }
  const run = new Run()
  for (const l of [start, count([100, 0, 10], [100, 0, 10])]) run.add(l)
  assert.deepEqual(run.tokens, { read: 100, written: 10, cached: 0 })
  run.add(count([300, 90, 30], [200, 90, 20]))
  assert.deepEqual(run.tokens, { read: 210, written: 30, cached: 90 })
  run.add(start)
  assert.equal(run.tokens, undefined)
  run.add(count([500, 240, 35], [200, 150, 5]))
  assert.deepEqual(run.tokens, { read: 50, written: 5, cached: 150 })
  // Where only the end of a long conversation was read.
  const late = new Run()
  for (const l of [GAP, start, count([9000, 8000, 700], [60, 50, 7])]) late.add(l)
  assert.deepEqual(late.tokens, { read: 10, written: 7, cached: 50 })
})

test('gemini: tokens beside each answer', () => {
  const c = new Conversation()
  const say = (step_index: number, input_tokens: number, cache_read_tokens: number, output_tokens: number): object => ({ type: 'PLANNER_RESPONSE', status: 'DONE', created_at: at(step_index), step_index, content: 'x', input_tokens, cache_read_tokens, output_tokens })
  for (const l of [{ type: 'USER_INPUT', created_at: at(0), content: 'Do' }, say(1, 13000, 0, 900), say(4, 3700, 13000, 100), say(4, 3700, 13000, 100)]) c.add(l)
  assert.deepEqual(c.burn.tokens, { read: 16700, written: 1000, cached: 13000 })
  c.add({ type: 'USER_INPUT', created_at: at(9), content: 'Again' })
  assert.equal(c.burn.tokens, undefined)
})

test('its own word on when it will be done is read, and nothing that only looks like it', () => {
  const min = (t: string): number | undefined => { const e = etaIn(t, 5); return e && e.ms / 60_000 }
  assert.deepEqual(etaIn('Starting.\n\nETA: 25 min | tests and the export left\n', 5), { at: 5, ms: 1_500_000, left: 'tests and the export left' })
  assert.deepEqual(['ETA: 5 min', '**ETA: 10 min** | x', 'ETA: ~8 minutes', 'ETA: 10-15 min | x', 'ETA: 10 to 20 min', 'ETA: 1.5 h | x', 'eta: 3 min', 'ETA: 9 min\nmore\nETA: 4 min | end'].map(min), [5, 10, 8, 15, 20, 90, 3, 4])
  assert.deepEqual(etaIn('Run the tests [ETA 25 min: tests, then the export]', 5), { at: 5, ms: 1_500_000, left: 'tests, then the export' })
  assert.deepEqual(['x [ETA 5 min]', 'x [ETA: ~8 min | y]', 'x [ETA 10-15 min: y]', 'x [eta 2 h, y]', '[ETA 9 min: a] then [ETA 4 min: b]'].map(min), [5, 8, 15, 120, 4])
  assert.deepEqual(['x [ETA soon]', 'x [ETA <minutes> min: y]', 'beta 5 min', 'x ETA 5 min'].map(min), Array(4).fill(undefined))
  assert.deepEqual(['The ETA: 5 min', 'ETA: soon', 'ETA: 0 min', 'ETA: 99999 min', 'ETA: <minutes> min | <what is left>', 'ETA 5 min', 'ETA: 5 mints of tea are left'].map(min), Array(7).fill(undefined))
})

test('an ETA holds for the job it was said for', () => {
  const t = talkOf(person(0, 'Go'), { ...says(5, 'ETA: 10 min | all of it'), message: { model: 'm', stop_reason: 'tool_use', content: [{ type: 'text', text: 'ETA: 10 min | all of it' }] } }, uses(6, 'a', 'Bash', { command: 'x' }))
  assert.equal(t.eta?.ms, 600_000)
  t.add(result(7, 'a'))
  t.add(person(8, 'Also this'))
  assert.equal(t.eta?.at, T0 + 5000, 'a message in the middle leaves it')
  t.add(says(9, 'Done.'))
  t.add(person(20, 'Next'))
  assert.equal(t.eta, undefined)
})

test('what the tools put before a message is not what the person said', () => {
  assert.equal(spoken('<browser_instruction># Claude in Chrome browser automation\n\nYou have access</browser_instruction>\nFix the total'), 'Fix the total')
  assert.equal(spoken('<pasted_content id="6e0f">\nBuild it\n</pasted_content>'), 'Build it')
})

test('an ETA in the description of a call counts, and is not told twice', () => {
  const t = talkOf(person(0, 'Go'), uses(5, 'a', 'Bash', { command: 'npm test', description: 'Run the tests [ETA 12 min: tests, then the export]' }))
  assert.deepEqual(t.eta, { at: T0 + 5000, ms: 720_000, left: 'tests, then the export' })
  assert.equal(t.calls.at(-1)?.detail, 'Run the tests')
  t.add(uses(6, 'b', 'Bash', { command: 'ls', description: 'List files' }))
  assert.equal(t.eta?.ms, 720_000, 'a call without one leaves it')
})
