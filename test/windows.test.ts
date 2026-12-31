import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { test } from 'node:test'

import { Guesses, guessOf } from '../src/guesses'
import { popupXml } from '../src/popup'
import type { ProviderLimits, Session, WindowRow } from '../src/snapshot'
import { Day, midnightOf, union } from '../src/sources/day'
import type { Guest } from '../src/sources/guests'
import { isInside } from '../src/sources/util'
import { llmCard, needsMonitor } from '../src/webview/cards'
import { crewOf } from '../src/webview/model'
import { lasting, sortedWindows, todayCard, windowSvg, windowTime, windowsTold } from '../src/webview/more'
import { badgeOf } from '../src/badge'
import { SETTLE, Seen, Windows, markOfWindow, speaks, windowRows } from '../src/windows'
import type { Open } from '../src/windows'

const now = Date.now()
const MIN = 60_000
const folder = (name: string): string => fs.mkdtempSync(path.join(os.tmpdir(), `ls-${name}-`))
const open = (id: string, name: string, seenAt = now - 60 * MIN, folders = [`C:\\${name}`]): Open => ({ id, name, folders, target: folders[0] ?? '', seenAt, isActive: false })
const chat = (id: string, cwd: string, phase: Session['status']['phase'], more: Partial<Session> = {}): Session => ({ id, title: id, folder: cwd, cwd, model: '', status: { phase, prompt: `do ${id}`, turnStartedAt: now - 40 * MIN, calls: 1, outcome: phase === 'bereit' ? 'fertig' : '' }, steps: [], running: [], recent: [], agents: [], taskAt: now - 40 * MIN, updatedAt: now, lastAt: now - 4 * MIN, ...(phase === 'bereit' && { doneAt: now - 2 * MIN, said: `${id} is built` }), ...more })
const isIn = (s: Session, f: string[]): boolean => f.some(x => isInside(s.cwd, x))
const run = (state: 'läuft' | 'fertig', cwd: string, more: Partial<Guest> = {}): Guest => ({ folders: [cwd], agent: { id: 'x1', brand: 'codex', description: 'Review', model: '', startedAt: now - 10 * MIN, ...(state === 'fertig' && { endedAt: now - MIN }), state, last: '' }, ...more })
const rows = (o: Open[], s: Session[], r: Guest[] = [], at = now): WindowRow[] => windowRows(o, '1', s, r, isIn, at)

test('each window tells of its own job', () => {
  const eta = { at: now, ms: 12 * MIN, left: '' }
  const working = chat('c', 'C:\\C', 'tool')
  working.status.eta = eta
  const all = rows([open('1', 'A'), open('2', 'B'), open('3', 'C'), open('4', 'D')], [chat('a', 'C:\\A', 'bereit'), chat('b', 'C:\\B\\sub', 'freigabe'), working])
  assert.deepEqual(all.map(r => r.state), ['done', 'ask', 'work', 'idle'])
  assert.deepEqual(all.map(markOfWindow), ['✅ ', '❗ ', '', ''])
  assert.equal(all[0]!.text, 'a is built')
  assert.equal(windowTime(all[1]!, now), '4 min')
  assert.equal(windowTime(all[2]!, now), '12 min left')
  assert.equal(windowsTold(all), '1 needs you, 1 finished, 1 working')
  assert.deepEqual(sortedWindows(all).map(r => r.name), ['B', 'A', 'C', 'D'])
})

test('the mark stays until the person has been in the window, and one they stopped has none', () => {
  const done = chat('a', 'C:\\A', 'bereit')
  assert.equal(rows([open('1', 'A', now - 3 * MIN)], [done])[0]!.state, 'done')
  assert.equal(rows([open('1', 'A', now - MIN)], [done])[0]!.state, 'idle')
  const stopped = chat('a', 'C:\\A', 'bereit')
  stopped.status.outcome = 'abgebrochen'
  assert.equal(rows([open('1', 'A')], [stopped])[0]!.state, 'idle')
  const failed = chat('a', 'C:\\A', 'bereit')
  failed.status.outcome = 'API-Fehler'
  assert.equal(markOfWindow(rows([open('1', 'A')], [failed])[0]), '❗ ')
})

test('a job is over only when nothing of it runs any more', () => {
  const done = chat('a', 'C:\\A', 'bereit')
  const w = [open('1', 'A')]
  assert.equal(rows(w, [done], [run('läuft', 'C:\\A')])[0]!.state, 'work')
  assert.equal(rows(w, [done, chat('b', 'C:\\A', 'denkt')])[0]!.state, 'work')
  assert.equal(rows(w, [chat('a', 'C:\\A', 'wartet')])[0]!.state, 'work')
  const agent = { id: 'g', description: 'd', model: '', startedAt: now, state: 'läuft' as const, last: '' }
  assert.equal(rows(w, [{ ...done, agents: [agent] }])[0]!.state, 'work')
  // The next step often follows at once.
  assert.equal(rows(w, [{ ...done, doneAt: now - SETTLE + 100 }])[0]!.state, 'work')
  assert.equal(rows(w, [{ ...done, doneAt: now - SETTLE }])[0]!.state, 'done')
  assert.equal(rows(w, [], [run('fertig', 'C:\\A')])[0]!.state, 'done')
})

test('a window without a folder has what belongs to no other, and of two that share a chat one speaks', () => {
  const o = [open('1', 'A'), open('2', 'None', 0, [])]
  assert.deepEqual(rows(o, [chat('z', 'C:\\Z', 'bereit')]).map(r => r.state), ['idle', 'done'])
  assert.deepEqual(rows(o, [chat('a', 'C:\\A', 'bereit')]).map(r => r.state), ['done', 'idle'])
  const both = rows([open('1', 'A'), open('2', 'B')], [chat('a', 'C:\\A', 'bereit')]).map(r => ({ ...r, end: { at: 1, ms: 1, text: '', lead: 'a' } }))
  assert.deepEqual(both.map(r => speaks(both, r)), [true, false])
  const asking = rows([open('1', 'A'), open('2', 'A2', 0, ['C:\\A'])], [chat('a', 'C:\\A', 'freigabe')])
  assert.deepEqual(asking.map(r => [speaks(asking, r), r.asks?.about]), [[true, 'do a'], [false, 'do a']])
})

test('a chat that also works in another window\'s folder does not keep that one from being finished', () => {
  const o = [open('1', 'Shop'), open('2', 'Shop-work')]
  const both = (x: Session, f: string[]): boolean => isIn(x, f) || x.id === 'visitor'
  const visitor = chat('visitor', 'C:\\Shop', 'tool')
  const own = chat('own', 'C:\\Shop-work', 'bereit')
  const helper = run('läuft', 'C:\\Shop-work\\sub', { session: 'visitor' })
  const states = (w: Open[], r: Guest[] = []): string[] => windowRows(w, '1', [visitor, own], r, both, now).map(x => x.state)
  assert.deepEqual(states(o), ['work', 'done'])
  assert.deepEqual(states(o, [helper]), ['work', 'done'])
  // With its own window closed, where it works is all there is to go by.
  assert.deepEqual(states([o[1]!]), ['work'])
  // Of two folders, one within the other, the nearer one counts.
  assert.deepEqual(rows([open('1', 'All', 0, ['C:\\']), open('2', 'A')], [chat('a', 'C:\\A\\sub', 'tool')]).map(r => r.state), ['idle', 'work'])
})

test('a window counts as seen after a few seconds in front, and not while it starts', () => {
  const seen = new Seen(5, 100_000)
  assert.deepEqual([seen.look(true, true, 0, 101_000), seen.look(true, true, 0, 109_000), seen.at], [false, false, 5])
  assert.equal(seen.look(true, true, 0, 110_000), true)
  assert.equal(seen.look(false, true, 0, 111_000), false)
  // Only passed on the way to another.
  assert.deepEqual([seen.look(true, true, 0, 112_000), seen.look(true, true, 0, 114_000), seen.at], [false, false, 110_000])
  assert.equal(seen.look(true, true, 0, 115_000), true)
})

test('reading a window or writing in its chat counts, also where VS Code sees nobody', () => {
  const seen = new Seen(5, 0)
  assert.deepEqual([seen.look(true, false, 0, 200_000), seen.look(true, false, 0, 203_000)], [false, true])
  // Left in front and walked away from: what ends then stays marked.
  assert.equal(seen.look(true, false, 0, 270_000), false)
  assert.equal(seen.isPresent, false)
  // Back, and writing in the chat.
  assert.equal(seen.look(true, false, 280_000, 281_000), true)
  // A message sent there some other way does not make it seen.
  assert.equal(seen.look(false, false, 300_000, 301_000), false)
})

test('the number counts what is finished or waits, amber when somebody waits', () => {
  const [done, ask, work] = [{ state: 'done' }, { state: 'ask' }, { state: 'work' }]
  assert.deepEqual(badgeOf([done, work, done]), { number: '2', color: '#4fcfa6', what: '2 windows finished or waiting for you', marked: 2 })
  assert.deepEqual([badgeOf([done, ask]).color, badgeOf([{ state: 'done', end: { isFailed: true } }]).color], ['#f2bc4b', '#f2bc4b'])
  assert.equal(badgeOf([work, { state: 'idle' }]).number, '')
  assert.equal(badgeOf(Array(12).fill(done)).number, '9+')
})

test('windows find each other, and one that was closed is gone', async () => {
  const dir = folder('win')
  const other = String(process.ppid)
  const me = open('1', 'A')
  await new Windows(dir, other).tell(open(other, 'Other'))
  fs.writeFileSync(path.join(dir, '999999999.json'), JSON.stringify(open('999999999', 'Dead')))
  fs.writeFileSync(path.join(dir, `${process.pid}.json`), '{"half')
  assert.deepEqual((await new Windows(dir, '1').all(me)).map(o => o.name), ['A', 'Other'])
  assert.deepEqual((await new Windows(dir, '1').all(me, now + 10 * MIN)).map(o => o.name), ['A'])
  assert.ok(!fs.existsSync(path.join(dir, '999999999.json')))
  fs.rmSync(dir, { recursive: true })
})

test('a guess is kept once beside the time it took, never of a job that was stopped', async () => {
  const g = (at: number, ms: number) => ({ at: now - at * MIN, ms: ms * MIN, left: '' })
  const s = chat('a', 'C:\\A', 'bereit', { guess: { first: g(38, 60), last: g(10, 9), count: 3 } })
  const kept = guessOf(s, now)!
  assert.deepEqual([kept.first / MIN, kept.took / MIN, kept.last / MIN, kept.lastTook / MIN, kept.isAsked], [60, 36, 9, 8, false])
  assert.equal(guessOf({ ...s, status: { ...s.status, outcome: 'abgebrochen' } }, now), null)
  assert.equal(guessOf({ ...s, status: { ...s.status, phase: 'wartet' } }, now), null)
  const dir = folder('guess')
  const read = (): string[] => fs.readFileSync(path.join(dir, 'guesses.jsonl'), 'utf8').trim().split('\n')
  const keeper = new Guesses(dir)
  await keeper.keep([s])
  await keeper.keep([s])
  await new Guesses(dir).keep([s])
  assert.equal(read().length, 1)
  assert.doesNotMatch(read()[0]!, /do a|is built/)
  fs.rmSync(dir, { recursive: true })
})

test('the day so far: work without the pauses, each answer counted once', async () => {
  const from = midnightOf(now)
  // Early in the night there is little day to test with.
  const noon = from + 12 * 60 * MIN
  const t = (min: number): string => new Date(noon + min * MIN).toISOString()
  const home = folder('day')
  const dir = path.join(home, 'projects', 'p')
  const agents = path.join(dir, '00000000-0000-0000-0000-000000000001', 'subagents')
  fs.mkdirSync(agents, { recursive: true })
  const said = (min: number, id: string, out: number, content: object[] = []): object => ({ type: 'assistant', timestamp: t(min), cwd: 'C:\\Shop\\tools', message: { id, usage: { input_tokens: 10, output_tokens: out, cache_read_input_tokens: 9999 }, content } })
  const asked = (min: number, text = 'go'): object => ({ type: 'user', timestamp: t(min), cwd: 'C:\\Shop\\tools', message: { content: text } })
  const result = (min: number): object => ({ type: 'user', timestamp: t(min), message: { content: [{ type: 'tool_result' }] } })
  // Yesterday's part is far longer than what is read at once.
  const old = Array.from({ length: 6000 }, (_, i) => ({ type: 'assistant', timestamp: new Date(from - (7000 - i) * 1000).toISOString(), cwd: 'C:\\Old', message: { id: `o${i}`, usage: { output_tokens: 1000 }, content: [{ type: 'text', text: 'x'.repeat(600) }] } }))
  const lines = [asked(0), said(1, 'm1', 50), said(1, 'm1', 90), said(2, 'm2', 100, [{ type: 'tool_use', name: 'Bash', input: { command: 'x' } }]), result(22), asked(60), said(61, 'm3', 100, [{ type: 'tool_use', name: 'AskUserQuestion', input: {} }]), result(90), said(91, 'm4', 100)]
  const write = (f: string, l: object[]): void => fs.writeFileSync(f, l.map(x => `${JSON.stringify(x)}\n`).join(''))
  write(path.join(dir, 'a.jsonl'), [...old, ...lines])
  // A copy of the chat, and an agent of it that worked elsewhere.
  write(path.join(dir, 'b.jsonl'), lines)
  write(path.join(agents, 'agent-1.jsonl'), [said(10, 'n1', 200)])
  const day = new Day(home)
  const guest: Guest = { folders: ['C:\\Shop'], agent: { id: 'c', brand: 'codex', description: '', model: '', startedAt: noon, endedAt: noon + 5 * MIN, state: 'fertig', last: '', tokens: { read: 5, written: 5, cached: 0 } }, past: [{ from: from - 90 * MIN, to: from - 60 * MIN }, { from: noon - 30 * MIN, to: noon - 20 * MIN, tokens: { read: 1, written: 1, cached: 0 } }] }
  const read = await day.read([{ name: 'Shop', folder: 'C:\\Shop' }], [guest], now)
  assert.deepEqual(read.lanes.map(l => l.name), ['Shop'])
  const lane = read.lanes[0]!
  const told = (b: 'claude' | 'codex'): number[][] => lane.spans[b]!.map(s => s.map(x => (x - noon) / MIN))
  assert.deepEqual(told('claude'), [[0, 22], [60, 61], [90, 91]])
  assert.deepEqual(told('codex'), [[-30, -20], [0, 5]])
  // Four answers and the agent's one, ten read for each, and the two Codex tasks.
  assert.equal(lane.tokens, 100 + 110 + 110 + 110 + 210 + 10 + 2)
  // What is written later is added, and nothing is counted again.
  fs.appendFileSync(path.join(dir, 'a.jsonl'), `${JSON.stringify(said(92, 'm5', 90))}\n`)
  assert.equal((await day.read([{ name: 'Shop', folder: 'C:\\Shop' }], [guest], now)).lanes[0]!.tokens, lane.tokens + 100)
  fs.rmSync(home, { recursive: true })
})

test('the new cards hold in any width', () => {
  assert.deepEqual(union([[5 * MIN, 9 * MIN], [0, 4.5 * MIN]]), [[0, 9 * MIN]])
  assert.deepEqual([lasting(38 * MIN), lasting(60 * MIN), lasting(250 * MIN)], ['38 min', '1 h', '4 h 10 min'])
  const today = { from: midnightOf(now), at: now, lanes: [{ name: 'A <b> & c', tokens: 1_900_000, spans: { claude: [[now - 90 * MIN, now - 30 * MIN]] as [number, number][], codex: [[now - 60 * MIN, now - 20 * MIN]] as [number, number][] } }] }
  for (const W of [220, 348, 720]) {
    const card = todayCard(W, today, now)
    assert.match(card.alt, /1 h 10 min of work, 1\.9M tokens/)
    for (const source of [card.source, todayCard(W, { ...today, lanes: [] }, now).source, ...rows([open('1', 'A')], [chat('a', 'C:\\A', 'bereit')]).map(r => windowSvg(W, r, now))]) assert.doesNotMatch(source, /NaN|undefined|<b>/)
  }
})

test('old numbers say how old they are, and Gemini where fresh ones come from', () => {
  const { tiles } = crewOf({ sessions: [], guests: [], limits: [], roadmap: null, waiting: null, project: null, elsewhere: [], lastAt: { gemini: now }, typical: {}, pictures: [], windows: [], today: null, isEverywhere: false }, now)
  const gemini = (ago: number, more: Partial<ProviderLimits> = {}): ProviderLimits => ({ brand: 'gemini', isMonitors: true, at: now - ago * MIN, limits: [{ kind: 'five_hour', percentUsed: 5, resetsAt: new Date(now + 60 * MIN).toISOString() }], ...more })
  const told = (p: ProviderLimits, size: 'tiles' | 'full' = 'full'): string => llmCard(500, [p], tiles, now, size).source
  assert.doesNotMatch(told(gemini(5)), /updated|Usage Monitor/)
  assert.match(told(gemini(12)), /updated 12 min ago</)
  assert.match(told(gemini(42)), /updated 42 min ago, open the Usage Monitor/)
  assert.match(told(gemini(42), 'tiles'), /open (the |Usage )?[mM]onitor/)
  assert.equal(needsMonitor(gemini(0, { limits: [], runs: 3 }), now), true)
  assert.doesNotMatch(told({ ...gemini(42), brand: 'claude', isMonitors: undefined } as unknown as ProviderLimits), /Monitor/)
})

test('nothing in a popup can break out of its text', () => {
  const xml = popupXml('A "<b>" & \u0007b', "it's $env:X `x`", 'vscode://x/window?id=1&y')
  assert.doesNotMatch(xml, /<b>|\u0007|id=1&y/)
  assert.match(xml, /<text>it&#39;s \$env:X `x`<\/text>/)
})
