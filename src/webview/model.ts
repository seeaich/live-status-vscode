// From a snapshot to what the panel lists: who is at work, what is done, what is to come. Pure, so that it can be tested.
import { isAtWork } from '../snapshot'
import { freshOf as freshIn } from '../sources/burn'
import type { Session, Snapshot } from '../snapshot'
import { isBusy, isLingering, restText, rowsOf, suggestionsIn, workOf } from '../vendor/agents'
import type { Work } from '../vendor/agents'
import { modelName } from '../vendor/draw'
import type { Agent, Brand, Row, Status, Tokens } from '../vendor/types'

/** How many of a tool are at work here, whether one of them waits for the person, and where else it is at work. */
export type Tile = { here: number; isAsking: boolean; elsewhere: string[]; lastAt?: number }
export type Crew = { rows: Row[]; hidden: number; work: Work; using: Set<Brand>; idle: number; count: string; shown: Session[]; asking: number; tiles: Record<Brand, Tile>; burnt: Record<Brand, Tokens> }
const MOST = 10
const REST: Status = { phase: 'bereit', prompt: '', turnStartedAt: 0, calls: 0, outcome: '' }

// What a tool is called in a program, and what a person would call it.
const ACTS: [RegExp, string][] = [
  [/^(?:command|run command|exec\w*|shell|bash)$/i, 'Running'],
  [/^(?:reads?|read file|view file|view|read many files)$/i, 'Reading'],
  [/^(?:writes?|edits?|write (?:to )?file|replace file content|multi replace file content|apply patch)$/i, 'Editing'],
  [/^(?:searches|grep search|codebase search|looks for files|find by name|glob|search files)$/i, 'Searching the files'],
  [/^(?:list dir|list directory|list permissions)$/i, 'Looking through the folder'],
  [/^(?:web search|search web|google web search)$/i, 'Searching the web'],
  [/^(?:web page|read url content|web fetch)$/i, 'Reading a web page'],
  [/^(?:subagent|agent)$/i, 'Handing over to an agent'],
  [/^loads tools$/i, 'Getting its tools ready'],
]
/** "run command · python x.py" in plain words: "Running python x.py". */
export const plainly = (doing: string): string => {
  const [tool = '', ...rest] = doing.split(' · ')
  const act = ACTS.find(([name]) => name.test(tool.trim()))?.[1]
  if (!act) return rest.length ? `${tool}: ${rest.join(' ')}` : doing
  const what = rest.map((x, i) => (i ? x : x.replace(/^cd\s+(?:"[^"]*"|\S+?)\s*(?:&&|;)\s*/, ''))).filter(Boolean).join(' ')
  // A wait says how long it is, not what it is made of.
  const wait = act === 'Running' && /^sleep (\d+)\b/.exec(what)
  if (wait) return Number(wait[1]) < 60 ? 'Waiting a moment' : `Waiting up to ${Math.round(Number(wait[1]) / 60)} min, then checking`
  // Claude's own words for a command are a sentence already: "Run the tests".
  if (act === 'Running' && /^[A-Z][a-z]+ [a-z]/.test(what)) return what
  // "Running x" and "Reading x" are sentences; after a longer phrase the rest stands by itself.
  return what ? `${act}${act.includes(' ') ? ': ' : ' '}${what}` : act
}

export { freshIn }
/** 940, 1.2k, 412k, 1.2M. */
export const countText = (n: number): string => {
  if (n < 1000) return String(Math.round(n))
  const [v, unit] = n < 999_500 ? [n / 1000, 'k'] : [n / 1_000_000, 'M']
  return `${v < 9.95 ? v.toFixed(1).replace('.0', '') : Math.round(v)}${unit}`
}
export const burnText = (t: Tokens | undefined): string => (freshIn(t) ? `${countText(freshIn(t))}${t!.isPartial ? '+' : ''}` : '')
/** The same in a sentence, for a closer look. */
export const burnTold = (t: Tokens | undefined): string =>
  !freshIn(t) ? '' : `${t!.isPartial ? 'At least ' : ''}${countText(freshIn(t))} tokens: ${countText(t!.read)} read, ${countText(t!.written)} written.${t!.cached ? ` Another ${countText(t!.cached)} re-read from cache, which counts for far less.` : ''}`
const added = (all: (Tokens | undefined)[]): Tokens =>
  all.reduce<Tokens>((n, t) => (t ? { read: n.read + t.read, written: n.written + t.written, cached: n.cached + t.cached, ...((n.isPartial || t.isPartial) && { isPartial: true as const }) } : n), { read: 0, written: 0, cached: 0 })

/** When to come back: once every conversation at work here has said when it will be done, the last of them. */
export type Back = { text: string; rest: string; note: string; isLate: boolean }
/** On this computer's own clock and time zone, with the day once it is another one. */
export const clockOf = (at: number, now: number): string => {
  const days = Math.round((new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 86_400_000)
  const day = days === 0 ? '' : days === 1 ? ' tomorrow' : days === -1 ? ' yesterday' : ` ${new Date(at).toLocaleDateString([], { weekday: 'long' })}`
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/[AP]M/, x => x.toLowerCase()) + day
}
export const backOf = (shown: Session[], asking: number, now: number, clock = clockOf): Back | null => {
  const busy = shown.filter(isAtWork)
  const said = busy.flatMap(x => (x.status.eta ? [x.status.eta] : [])).sort((a, b) => b.at + b.ms - a.at - a.ms)
  const last = said[0]
  // What waits for the person is said elsewhere, and louder.
  if (asking || !last) return null
  const end = last.at + last.ms
  const rest = restText({ ms: end - now }).replace('≈ ', '')
  if (end <= now) return { text: 'Running over', rest, note: `was due ${clock(end, now)}`, isLate: true }
  // Far off, a time to the minute would promise too much.
  const step = end - now > 600_000 ? 300_000 : 60_000
  // With a chat that gave none the words themselves say so: the note is the first to go where it is narrow.
  const silent = busy.length - said.length
  return { text: `${silent ? `${said.length} of ${busy.length} back` : 'Back around'} ${clock(Math.ceil(end / step) * step, now)}`, rest, note: silent ? `${silent} ${silent === 1 ? 'chat' : 'chats'} gave no time` : last.left, isLate: false }
}

export const since = (ms: number): string => {
  const min = Math.max(0, Math.floor(ms / 60_000))
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : min < 2880 ? `${Math.floor(min / 60)} h ago` : `${Math.floor(min / 1440)} d ago`
}

export const crewOf = (s: Snapshot, at: number): Crew => {
  const busy = s.sessions.filter(isAtWork)
  const shown = busy.length ? busy : s.sessions.slice(0, 1)
  const isTeam = s.sessions.length > 1 || s.isEverywhere
  const models = new Map(agentsOf(s).map(a => [a.id, a.model]))
  const modelOf = (id: string): string => modelName(models.get(id) ?? '')
  // The tag beside it names the tool already.
  const bare = (name: string): string => name.replace(/^(?:Claude|Codex|Gemini) ?/, '')
  // What it is all for stands first, what it does this second beneath.
  const ofAgent = (r: Row): Row => ({ ...r, brand: r.brand ?? 'claude', name: bare(r.name), model: modelOf(r.id), ...(r.mood === 'fragt' ? { doing: 'Needs your OK', note: r.note } : { doing: r.note || plainly(r.doing), note: r.note ? plainly(r.doing) : '' }) })
  const rows: Row[] = shown.flatMap(x =>
    rowsOf(x.status, x.steps, x.running, x.agents, s.typical, at).map(found => {
      if (found.id !== 'chef') return ofAgent(found)
      const { phase, outcome, prompt, turnEndedAt } = x.status
      const title = s.isEverywhere ? `${x.folder}: ${x.title}` : x.title
      const own = { id: x.id, brand: 'claude' as const, model: modelName(x.model), ...(x.tokens && { tokens: x.tokens }), name: (isTeam && title) || 'Project lead' }
      if (found.mood === 'schläft')
        return { ...found, ...own, doing: turnEndedAt ? `${outcome === 'abgebrochen' ? 'Stopped' : outcome === 'API-Fehler' ? 'Failed' : 'Finished'} ${since(at - turnEndedAt)}` : 'Ready', note: prompt && `“${prompt}”` }
      if (found.mood === 'fragt') return { ...found, ...own, doing: 'Needs your OK' }
      if (phase === 'wartet') return { ...found, ...own, mood: 'kaffee', doing: x.background?.[0]?.what ?? (prompt || 'Waiting'), note: x.background ? `Running in the background${x.background.length > 1 ? `, with ${x.background.length - 1} more` : ''}` : 'Waiting for background work' }
      if (outcome) return { ...found, ...own, mood: 'kaffee', doing: prompt || 'Waiting', note: 'No connection to Claude, trying again', ticks: Math.max(0, at - x.status.turnStartedAt) }
      const hasStep = x.steps.some(p => p.status === 'in_progress')
      return { ...found, ...own, ...(hasStep || !prompt ? { note: hasStep ? plainly(found.note) : '', doing: hasStep ? found.doing : plainly(found.doing) } : { doing: prompt, note: plainly(found.doing) }) }
    }),
  )
  if (!shown.length && !s.guests.some(g => g.state === 'läuft')) rows.push({ id: 'nobody', role: 'chef', brand: 'claude', mood: 'schläft', name: 'No conversation open here', doing: 'Start one, it shows by itself', note: '', clock: '', rest: {} })
  rows.push(...rowsOf(REST, [], [], s.guests, s.typical, at).slice(1).map(ofAgent))

  const works = [...shown.map(x => workOf(x.agents, x.steps, x.status.phase !== 'bereit', at)), workOf(s.guests, [], false, at)]
  const waiting = rows.filter(r => r.mood === 'fragt').length
  const atWork = rows.filter(isBusy).length - waiting
  const work: Work = { done: works.flatMap(w => w.done), next: works.flatMap(w => w.next), bar: works.flatMap(w => w.bar) }
  // A step has its number for a name, and two conversations both have a first one.
  work.next = work.next.map((x, i) => ({ ...x, id: `next-${i}` }))
  // As many parts in hand as there are figures at work, so that the bar and the words beside it say the same. With
  // nothing to tick off there is nothing to measure.
  const RANK = { ok: 0, bad: 1, now: 2, tr: 3 }
  const settled = work.bar.filter(x => x !== 'now')
  work.bar = settled.length ? [...settled, ...Array<'now'>(atWork + waiting).fill('now')].sort((a, b) => RANK[a] - RANK[b]) : []

  const failed = work.bar.filter(x => x === 'bad').length
  const finished = work.bar.filter(x => x === 'ok').length
  const count = [atWork && `${atWork} at work`, waiting && `${waiting} waiting`, finished && `${finished} done`, failed && `${failed} failed`, work.next.length && `${work.next.length} open`].filter(Boolean).join(', ') || 'nobody at work'
  // With more than fit, those that wait for the person stay, then those at work; the order is kept.
  const rank = (r: Row): number => (r.mood === 'fragt' ? 0 : isBusy(r) ? 1 : 2)
  const kept = new Set([...rows].sort((a, b) => rank(a) - rank(b)).slice(0, MOST))
  const using = new Set<Brand>()
  if (shown.some(x => (x.status.phase !== 'bereit' && x.status.phase !== 'freigabe') || x.agents.some(a => a.state === 'läuft'))) using.add('claude')
  for (const g of s.guests) if (g.state === 'läuft' && g.brand) using.add(g.brand)
  const tileOf = (brand: Brand): Tile => {
    const own = rows.filter(r => r.brand === brand && isBusy(r))
    return { here: own.length, isAsking: own.some(r => r.mood === 'fragt'), elsewhere: s.elsewhere.filter(x => x.brand === brand).map(x => x.folder), ...(s.lastAt[brand] !== undefined && { lastAt: s.lastAt[brand] }) }
  }
  const current = (all: Agent[]): (Tokens | undefined)[] => all.filter(a => !a.isPast || a.state === 'läuft').map(a => a.tokens)
  const guestsOf = (brand: Brand): Tokens => added(current(s.guests.filter(g => g.brand === brand)))
  const burnt = { claude: added(shown.flatMap(x => [x.tokens, ...current(x.agents)])), codex: guestsOf('codex'), gemini: guestsOf('gemini') }
  return { rows: rows.filter(r => kept.has(r)), burnt, asking: waiting, hidden: Math.max(0, rows.length - MOST), work, using, idle: s.sessions.length - shown.length, count, shown, tiles: { claude: tileOf('claude'), codex: tileOf('codex'), gemini: tileOf('gemini') } }
}

export const agentsOf = (s: Snapshot): Agent[] => [...s.sessions.flatMap(x => x.agents), ...s.guests]

export type Idea = { id: string; text: string; from: string }
export const ideasOf = (s: Snapshot, shown: Session[], nameOf: (a: Agent) => string): Idea[] =>
  [...shown.flatMap(x => x.agents), ...s.guests]
    .filter(a => !a.isPast && a.state === 'fertig')
    .flatMap(a => suggestionsIn(a.answer ?? '').map(text => ({ id: `${a.id}|${text}`, text, from: `${nameOf(a)}, ${a.description}` })))
    .filter((x, i, all) => all.findIndex(y => y.text === x.text) === i)
    .slice(-12)

export { isLingering }
