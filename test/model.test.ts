import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { Session, Snapshot } from '../src/snapshot'
import { lookIn, settingOf } from '../src/snapshot'
import { ROLE, restText } from '../src/vendor/agents'
import { modelName } from '../src/vendor/draw'
import type { Agent, Role } from '../src/vendor/types'
import { contrast, groundOf, rgbIn } from '../src/theme'
import { askCard, llmCard, projectCard, stateOf } from '../src/webview/cards'
import { agentBox, agentWords, backSvg, groupSvg } from '../src/webview/crew'
import { backOf, burnText, burnTold, clockOf, countText, crewOf, ideasOf, plainly } from '../src/webview/model'

const now = Date.now()
const session = (id: string, isBusy: boolean): Session => ({ id, title: `Chat ${id}`, folder: 'F', cwd: 'C:\\F', model: '', status: { phase: isBusy ? 'denkt' : 'bereit', prompt: 'p', turnStartedAt: now - 9000, ...(!isBusy && { turnEndedAt: now - 5000 }), calls: 1, outcome: '' }, steps: [], running: [], recent: [], agents: [], taskAt: now - 9000, updatedAt: now })
const guest = (brand: 'codex' | 'gemini', state: Agent['state'], more: Partial<Agent> = {}): Agent => ({ id: `${brand}:1`, brand, description: 'd', model: '', startedAt: now - 5000, state, last: '', ...more })
const snap = (sessions: Session[], guests: Agent[] = []): Snapshot => ({ sessions, guests, limits: [], roadmap: null, waiting: null, project: null, elsewhere: [], lastAt: {}, typical: {}, pictures: [], windows: [], today: null, isEverywhere: false })

test('those at work are listed, the rest counted', () => {
  const c = crewOf(snap([session('a', true), session('b', true), session('c', false)], [guest('codex', 'läuft'), guest('gemini', 'läuft')]), now)
  assert.deepEqual(c.rows.map(r => r.name), ['Chat a', 'Chat b', '', ''])
  assert.deepEqual(c.rows.map(r => r.brand), ['claude', 'claude', 'codex', 'gemini'])
  assert.deepEqual([c.tiles.claude.here, c.tiles.codex.here, c.tiles.gemini.here], [2, 1, 1])
  assert.equal(c.idle, 1)
  assert.deepEqual([...c.using], ['claude', 'codex', 'gemini'])
  assert.equal(c.count, '4 at work')
})

test('at rest one figure sleeps, also with no conversation at all', () => {
  assert.deepEqual(crewOf(snap([session('a', false)]), now).rows.map(r => r.mood), ['schläft'])
  assert.deepEqual(crewOf(snap([]), now).rows.map(r => r.id), ['nobody'])
  assert.deepEqual(crewOf(snap([], [guest('codex', 'läuft')]), now).rows.map(r => r.brand), ['codex'])
})

test('a finished guest celebrates, then stands among what is done', () => {
  const g = (ago: number): Agent => guest('codex', 'fertig', { endedAt: now - ago, answer: 'Fine.\nSUGGESTION: Add a test.' })
  assert.equal(crewOf(snap([], [g(1000)]), now).rows.at(-1)?.mood, 'fertig')
  const later = snap([], [g(60_000)])
  assert.equal(crewOf(later, now).work.done.length, 1)
  assert.deepEqual(ideasOf(later, [], () => 'Codex').map(x => x.text), ['Add a test.'])
})

test('drawings are sound and what people wrote is escaped', () => {
  const row = crewOf(snap([], [guest('gemini', 'läuft', { doing: '<img onerror=x> & "q"' })]), now).rows[0]!
  const drawn = agentWords(400, row, '')
  assert.ok(!drawn.includes('<img') && drawn.includes('&lt;img'))
  assert.notEqual(agentBox('figures', 'test', 'arbeitet', 'codex'), agentBox('figures', 'test', 'arbeitet', 'gemini'))
  const card = llmCard(300, [{ brand: 'codex', at: now, limits: [{ kind: 'five_hour', percentUsed: 120 }] }, { brand: 'gemini', limits: [], note: 'n' }], crewOf(snap([]), now).tiles, now, 'full')
  assert.ok(card.alt.includes('Codex') && card.source.includes('120%'))
})

test('the LLM card folds into one line that still tells who works and what is used most', () => {
  const limits = [{ brand: 'gemini' as const, at: now, limits: [{ kind: 'five_hour', percentUsed: 12 }, { kind: 'seven_day', percentUsed: 71 }] }]
  const { tiles } = crewOf(snap([session('a', true)]), now)
  // Whose number it is stays clear, by name or by mark.
  const colors = ['claude', 'codex', 'gemini'] as const
  const every = colors.map(brand => ({ brand, at: now, limits: [{ kind: 'five_hour', percentUsed: 100 }] }))
  for (const [W, hasNames] of [[220, false], [300, false], [440, true]] as const) {
    const { source } = llmCard(W, every, tiles, now, 'line')
    for (const b of colors) assert.equal(source.includes(`>${b[0]!.toUpperCase()}${b.slice(1)}<`), hasNames, `${W} ${b}`)
  }
  for (const W of [220, 300, 720]) {
    const [line, boxes, full] = (['line', 'tiles', 'full'] as const).map(size => llmCard(W, limits, tiles, now, size))
    assert.ok(line!.height < 40 && line!.height < boxes!.height && boxes!.height < full!.height)
    assert.ok(line!.source.includes('71%') && !line!.source.includes('12%') && line!.source.includes('pulse'))
    assert.equal(line!.alt, boxes!.alt)
    assert.ok(!line!.source.includes('NaN') && !/width="-/.test(line!.source))
  }
})

test('every row says whose it is, with which model, what for and what it does', () => {
  const s = session('a', true)
  s.agents = [{ id: 'a/1', description: 'Review the diff', model: 'claude-opus-5-6', startedAt: now - 4000, state: 'läuft', last: 'Reads · x.ts', type: 'reviewer', role: 'test' }]
  const [lead, tester, gem] = crewOf(snap([s], [guest('gemini', 'läuft', { description: 'Reconcile the stock', last: 'run command · python x.py' })]), now).rows
  assert.deepEqual([lead?.brand, lead?.name, lead?.doing], ['claude', 'Project lead', 'p'])
  assert.deepEqual([tester?.brand, tester?.name, tester?.model, tester?.doing, tester?.note], ['claude', 'Tester', 'Opus 5.6', 'Review the diff', 'Reading x.ts'])
  assert.deepEqual([gem?.brand, gem?.doing, gem?.note], ['gemini', 'Reconcile the stock', 'Running python x.py'])
  assert.deepEqual(['gpt-6.3-astra', 'gemini-3-pro', 'claude-opus-5-6', 'x-1', ''].map(modelName), ['GPT 6.3 Astra', '3 Pro', 'Opus 5.6', 'x-1', ''])
  assert.equal(plainly('Command · cd /c/Code/X; pytest'), 'Running pytest')
  assert.equal(plainly('Tracing the callers'), 'Tracing the callers')
})

test('the bar has as many parts as the words beside it count', () => {
  const c = crewOf(snap([session('a', true)], [guest('codex', 'läuft'), guest('gemini', 'fertig', { endedAt: now - 60_000 })]), now)
  assert.equal(c.count, '2 at work, 1 done')
  assert.deepEqual(c.work.bar, ['ok', 'now', 'now'])
})

test('a tile tells of work here, elsewhere, or since when it rests', () => {
  const t = { here: 0, isAsking: false, elsewhere: [] as string[] }
  assert.equal(stateOf({ ...t, here: 2, elsewhere: ['Shop'] }, now), '2 working')
  assert.equal(stateOf({ ...t, elsewhere: ['Shop'], lastAt: now }, now), 'in Shop')
  assert.equal(stateOf({ ...t, lastAt: now - 7_300_000 }, now), 'idle 2 h')
  assert.equal(stateOf(t, now), 'idle')
  assert.equal(stateOf({ ...t, here: 2, isAsking: true }, now), 'needs you')
})

test('the project card says where it is at, also with little known', () => {
  const r = { goal: 'G', stretches: [{ name: 'A', state: 'fertig' as const, steps: [] }, { name: 'B', state: 'läuft' as const, steps: [{ name: 'x', isDone: true }, { name: 'y', isDone: false }] }] }
  const p = projectCard(300, r, { name: 'P & Q', say: 'All is well.', now: 'B', next: 'C', at: now }, now, false, true)
  assert.ok(p.source.includes('P &amp; Q') && p.source.includes('75%') && p.source.includes('All is well.') && p.source.includes('1 of 2'))
  assert.ok(projectCard(300, { goal: '', stretches: [] }, null, now, false, false).height > 40)
  assert.ok(askCard(300, { title: '9', text: 'a', button: 'Open', action: 'tracker', items: ['a', 'b', 'c', 'd', 'e'] }).source.includes('and 2 more'))
})

test('with many at work every one is counted, and those that wait are seen', () => {
  const many = Array.from({ length: 12 }, (_, i) => guest('codex', 'läuft', { id: `codex:${i}` }))
  const asks = session('z', true)
  asks.status = { ...asks.status, phase: 'freigabe' }
  const c = crewOf(snap([...Array.from({ length: 10 }, (_, i) => session(`c${i}`, true)), asks], many), now)
  assert.equal(c.tiles.codex.here, 12)
  assert.deepEqual([c.rows.length, c.hidden, c.asking], [10, 13, 1])
  assert.ok(c.rows.some(r => r.mood === 'fragt'))
  assert.equal(crewOf(snap([], [guest('codex', 'fehler', { endedAt: now - 60_000 })]), now).count, '1 failed')
})

test('the limit that runs out first is the one named, and one used up is no good news', () => {
  const at = (h: number): string => new Date(now + h * 3_600_000).toISOString()
  const say = (...all: [('claude' | 'codex'), number, number][]): string => llmCard(400, all.map(([brand, percentUsed, h]) => ({ brand, at: now, limits: [{ kind: 'five_hour', percentUsed, resetsAt: at(h) }] })), crewOf(snap([]), now).tiles, now, 'tiles').alt
  assert.match(say(['claude', 70, 2.5], ['codex', 95, 2.5]), /Codex 5 hours: full in/)
  assert.match(say(['claude', 5, 2.5], ['codex', 100, 2.5]), /Codex 5 hours: used up, back in 2 h 30 min/)
})

test('half a character does not stop the drawing, and 100 % means all of it', () => {
  const r = { goal: 'x\ud83d', stretches: [{ name: 'i\ud83d', state: 'läuft' as const, steps: [{ name: 's', isDone: true }] }] }
  const c = projectCard(400, r, null, now, false, true)
  assert.doesNotThrow(() => encodeURIComponent(c.source))
  const many = projectCard(220, { goal: 'x', stretches: Array.from({ length: 300 }, () => r.stretches[0]!) }, null, now, false, false).source
  assert.ok(!/width="-/.test(many) && !/rx="-/.test(many))
  assert.ok(c.source.includes('99%'))
  assert.ok(askCard(300, { title: '30', text: 'a', button: 'Open', action: 'tracker', total: 30, items: ['a', 'b', 'c', 'd', 'e'] }).source.includes('and 27 more'))
})

test('each job looks different in both looks, and the same whichever LLM does it', () => {
  const roles = Object.keys(ROLE) as Role[]
  for (const look of ['icons', 'figures'] as const) {
    const all = roles.map(r => agentBox(look, r, 'arbeitet', 'claude'))
    assert.equal(new Set(all).size, roles.length)
    assert.ok(all.every(x => !x.includes('NaN') && !x.includes('undefined')))
  }
  assert.equal(agentBox('icons', 'test', 'arbeitet', 'codex'), agentBox('icons', 'test', 'arbeitet', 'gemini'))
  assert.equal(new Set((['claude', 'codex', 'gemini'] as const).map(b => groupSvg(300, b, 2, 'M', true))).size, 3)
  const states = (['fragt', 'fertig', 'fehler', 'schläft', 'arbeitet'] as const).map(m => agentBox('icons', 'code', m, 'codex'))
  assert.equal(new Set(states).size, states.length)
})

test('the look is kept as a setting, and anything unknown means icons', () => {
  assert.deepEqual((['icons', 'figures'] as const).map(l => lookIn(settingOf(l))), ['icons', 'figures'])
  assert.deepEqual([undefined, '', 'x', 3].map(lookIn), ['icons', 'icons', 'icons', 'icons'])
})

test('words can be read on the ground of any theme', () => {
  const themes: [boolean, string, string][] = [[true, '#181818', '#cccccc'], [false, '#f8f8f8', '#3b3b3b'], [true, '#00212b', '#93a1a1'], [false, '#eee8d5', '#657b83'], [true, '#000', '#fff'], [false, 'rgb(255, 255, 255)', 'rgba(41, 41, 41, 1)'], [true, '', ''], [false, 'color(srgb 1 1 1)', 'red']]
  for (const [isDark, back, ink] of themes) {
    const g = groundOf(isDark, back, ink)
    for (const c of [g.text, g.soft, g.faint]) assert.ok(contrast(rgbIn(c)!, g.card) >= 4.5, `${back} ${ink} ${c}`)
  }
})

test('token counts are short, and say when there is more than was read', () => {
  assert.deepEqual([0, 940, 1000, 1249, 9949, 9950, 12_345, 999_499, 999_500, 1_240_000, 12_400_000].map(countText), ['0', '940', '1k', '1.2k', '9.9k', '10k', '12k', '999k', '1M', '1.2M', '12M'])
  assert.equal(burnText(undefined), '')
  assert.equal(burnText({ read: 0, written: 0, cached: 9 }), '')
  assert.equal(burnText({ read: 400_000, written: 12_000, cached: 5_000_000, isPartial: true }), '412k+')
  assert.equal(burnTold({ read: 400_000, written: 12_000, cached: 5_000_000 }), '412k tokens: 400k read, 12k written. Another 5M re-read from cache, which counts for far less.')
})

test('each agent shows its tokens, and each LLM what its agents used together', () => {
  const s = session('a', true)
  s.tokens = { read: 90_000, written: 10_000, cached: 1 }
  const agent = (id: string, more: Partial<Agent>): Agent => ({ id, description: id, model: '', startedAt: now - 5000, state: 'läuft', last: '', tokens: { read: 1000, written: 0, cached: 0 }, ...more })
  s.agents = [agent('a/1', {}), agent('a/2', { state: 'fertig', endedAt: now - 60_000 }), agent('a/3', { state: 'fertig', endedAt: now - 60_000, isPast: true })]
  const c = crewOf(snap([s], [guest('codex', 'läuft', { tokens: { read: 5000, written: 500, cached: 0 } }), guest('gemini', 'läuft')]), now)
  assert.deepEqual(c.rows.map(r => burnText(r.tokens)), ['100k', '1k', '5.5k', ''])
  assert.deepEqual([c.burnt.claude, c.burnt.codex, c.burnt.gemini].map(burnText), ['102k', '5.5k', ''])
  const [lead] = c.rows
  assert.ok(agentWords(260, lead!, '').includes('100k tokens') && agentWords(150, { ...lead!, name: 'A long name for a chat' }, '').includes('>100k<'))
  assert.ok(!agentWords(100, { ...lead!, name: 'A long name for a chat', clock: '1:23:45' }, '').includes('100k'))
  assert.ok(groupSvg(300, 'claude', 2, 'Opus 5.6', true, c.burnt.claude).includes('102k tokens'))
  assert.ok(!/NaN|undefined/.test(groupSvg(220, 'claude', 2, 'Opus 5.6', false) + agentWords(130, c.rows[3]!, 'M')))
})

test('when to come back is the last of those at work, and silent when one waits for the person', () => {
  const T = Date.parse('2026-12-28T10:00:00Z')
  const at = (ms: number): string => new Date(ms).toISOString().slice(11, 16)
  const with_ = (id: string, min?: number, left = 'tests left'): Session => { const s = session(id, true); if (min) s.status = { ...s.status, eta: { at: T, ms: min * 60_000, left } }; return s }
  const back = (all: Session[], now = T, asking = 0): string => { const b = backOf(all, asking, now, at); return b ? `${b.text}, ${b.rest}, ${b.note}` : '' }
  assert.equal(back([with_('a', 22)]), 'Back around 10:25, 22 min left, tests left')
  assert.equal(back([with_('a', 22)], T + 15 * 60_000), 'Back around 10:22, 7 min left, tests left')
  assert.equal(back([with_('a', 22), with_('b', 41, 'the export')]), 'Back around 10:45, 41 min left, the export')
  assert.equal(back([with_('a', 22), with_('b')]), '1 of 2 back 10:25, 22 min left, 1 chat gave no time')
  assert.equal(back([with_('a', 22)], T + 28 * 60_000), 'Running over, 6 min over, was due 10:22')
  assert.deepEqual([-20_000, -61_000, -7_200_000, 5000, 50_000].map(ms => restText({ ms })), ['over the estimate', '1 min over', '2 h over', 'almost done', '≈ 50 s left'])
  assert.deepEqual([back([with_('a', 22)], T, 1), back([with_('a')]), back([session('c', false)])], ['', '', ''])
  const [lead] = crewOf(snap([with_('a', 10)]), T + 5 * 60_000).rows
  assert.equal(Math.round(lead!.rest.ms! / 60_000), 5)
  for (const W of [220, 340]) assert.ok(!/NaN|undefined/.test(backSvg(W, { text: 'Back around 10:25 am', rest: '22 min left', note: 'a <b> & "c"', isLate: false })))
})

test('a wait says how long it is', () => {
  assert.equal(plainly('Command · sleep 590; tail -12 x.log'), 'Waiting up to 10 min, then checking')
  assert.equal(plainly('Command · sleep 5 && ls'), 'Waiting a moment')
  assert.equal(plainly('Command · python sleep.py'), 'Running python sleep.py')
  assert.equal(plainly('Command · Package it, run the checks'), 'Package it, run the checks')
})

test('a time of day is this computer\'s own, never UTC, and names another day', () => {
  const was = process.env.TZ
  const at = Date.parse('2026-12-29T00:55:00Z'), H = 3_600_000
  const plain = (ms: number, now = at): string => clockOf(ms, now).replace(/\s/g, ' ')
  try {
    process.env.TZ = 'Australia/Perth'
    assert.match(plain(at), /^0?8:55( am)?$/)
    assert.match(plain(at + 16 * H), /^0?0?(12)?:55( am)? tomorrow$/)
    assert.match(plain(at - 9 * H), /^(11|23):55( pm)? yesterday$/)
    assert.match(plain(at + 72 * H), /:55( am)? \S+$/)
    process.env.TZ = 'Australia/Sydney'
    assert.match(plain(at), /^11:55( am)?$/)
  } finally {
    if (was === undefined) delete process.env.TZ
    else process.env.TZ = was
  }
})
