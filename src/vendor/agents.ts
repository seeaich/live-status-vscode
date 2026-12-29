// From Claude Live Status by Cyberbot (MIT, see licenses/claude-live-status.txt). Adapted for VS Code.
// The agents: who is at work, on what, and how long they still need.
// Pure functions. A figure's markup holds no clock, so it stays the same from second to
// second and its animation runs on undisturbed; everything that changes is in `rowSvg`.
import type { Eta, Agent, Brand, Call, Item, Mood, Role, Row, Status, Step } from './types'
import { AMBER, BAR_H, CLAY as HANDS_ON, GREEN, HEAD_H, PAD, RED, TEXT_X, cardHead, fit, fold, inked, labelOf, isDark, nameOf, rail, segments, slab, station, svg, text, time, widthOf, wrap } from './draw'
import type { Pair } from './draw'
import { hexOf, mix, rgbIn } from '../theme'
import { tr } from './lang'
import type { Both } from './lang'

export const ROLE: Record<Role, { name: Both; color: Pair }> = {
  chef: { name: ['Claude Project lead', 'Claude Projektleiter'], color: ['#475569', '#e3e8ef'] },
  suche: { name: ['Researcher', 'Rechercheur'], color: ['#0b7c86', '#4fd3de'] },
  code: { name: ['Programmer', 'Programmierer'], color: ['#4a55c9', '#97a3ff'] },
  test: { name: ['Tester', 'Tester'], color: ['#4d7c0f', '#a5d95c'] },
  plan: { name: ['Planner', 'Planer'], color: ['#b0306a', '#ff93bb'] },
  design: { name: ['Designer', 'Designer'], color: ['#9333b8', '#e08df5'] },
  grafik: { name: ['Graphic artist', 'Grafiker'], color: ['#8a6a00', '#e6c84f'] },
  ton: { name: ['Sound engineer', 'Tontechniker'], color: ['#6b5bb5', '#b9a7f0'] },
  text: { name: ['Writer', 'Texter'], color: ['#7a5a48', '#d3b8a4'] },
  daten: { name: ['Data analyst', 'Datenanalyst'], color: ['#0369a1', '#5fbcf5'] },
  spiel: { name: ['Game developer', 'Spieleentwickler'], color: ['#b3264b', '#ff8a9b'] },
  technik: { name: ['Technician', 'Techniker'], color: ['#5d6470', '#aab2bf'] },
  allround: { name: ['Assistant', 'Assistent'], color: ['#52706a', '#a3c4bb'] },
}
export const roleName = (role: Role): string => tr(...ROLE[role].name)

// --- what an agent works on ------------------------------------------------

const at = (words: string): RegExp => new RegExp(`(?<!\\p{L})(?:${words})`, 'giu')
const WORDS: [Role, RegExp][] = [
  ['spiel', at('game|spiel|unreal|blueprint|unity|godot|roblox|gameplay|npc')],
  ['grafik', at('grafik|graphic|logo|icon|svg|illustr|zeichn|textur|sprite|foto|draw|picture|bild(?!schirm)|image')],
  ['ton', at('ton\\b|töne|audio|sound|musik|music|klang|klänge|geräusch|sprachaufnahme')],
  ['design', at('design|ui\\b|ux\\b|css|layout|farb|colou?r|animation|styl|oberfläche|frontend')],
  ['test', at('test|review|prüf|verif|audit|check|valid|sicherheit|security|qualität')],
  ['plan', at('plan|architek|konzept|strateg|roadmap')],
  ['daten', at('daten|data\\b|csv|excel|sql|statisti|auswert|chart|diagramm|tabelle|table')],
  ['text', at('doku|docs?\\b|readme|text|übersetz|translat|bericht|zusammenfass|summar|artikel|changelog')],
  ['technik', at('deploy|server|install|build|docker|git\\b|setup|konfig|config|pipeline|hook')],
  ['suche', at('such|search|find|recherch|research|explor|web|fetch|quelle|lies|read\\b|untersuch|investigat')],
  ['code', at('implement|refactor|code|bug|fix|feature|funktion|function|programmier|skript|script|api\\b|modul')],
]
const TYPES: Record<string, Role> = {
  Explore: 'suche',
  'web-fetch': 'suche',
  'claude-code-guide': 'suche',
  Plan: 'plan',
  'statusline-setup': 'technik',
}

/** The subject of an agent: its type where that says it, else the words of its task, the short title counting most. */
export const roleOf = (type: string, description: string, prompt: string): Role => {
  const known = TYPES[type]
  if (known) return known
  const start = prompt.slice(0, 800)
  let best: Role = 'allround'
  let most = 0
  for (const [role, words] of WORDS) {
    const score = (`${type} ${description}`.match(words)?.length ?? 0) * 4 + Math.min(3, start.match(words)?.length ?? 0)
    if (score > most) [best, most] = [role, score]
  }
  return best
}

export const BRAND: Record<Brand, { name: string; color: Pair }> = {
  claude: { name: 'Claude', color: ['#c4572f', '#f0906b'] },
  codex: { name: 'Codex', color: ['#52606f', '#cdd6e4'] },
  gemini: { name: 'Gemini', color: ['#3f63d6', '#8fb0ff'] },
}
const isGuest = (brand: Brand | undefined): brand is 'codex' | 'gemini' => brand === 'codex' || brand === 'gemini'

/** What an agent is called: its trade, with a number from the second of a kind on. A guest's tool comes first. */
export const nameOfAgent = (a: Agent): string => {
  const nr = (a.nr ?? 1) > 1 ? ` ${a.nr}` : ''
  if (isGuest(a.brand)) return `${BRAND[a.brand].name}${a.role && a.role !== 'allround' ? ` ${roleName(a.role)}` : ''}${nr}`
  return `${BRAND.claude.name} ${roleName(a.role ?? 'allround')}${nr}`
}

/** The next free number for an agent of this trade in the current task. */
export const nextNr = (agents: Agent[], { id, role, brand }: Pick<Agent, 'id' | 'role' | 'brand'>): number =>
  Math.max(0, ...agents.filter(a => a.id !== id && !a.isPast && a.role === role && a.brand === brand).map(a => a.nr ?? 1)) + 1

// --- what an agent says of itself ------------------------------------------

/** The newest progress line in what an agent wrote so far. */
export const progressIn = (said: string): { percent: number; doing: string } | undefined => {
  const last = [...said.matchAll(/^[^\p{L}\n]*STATUS[^\p{L}\d\n]*(\d{1,3})\s*%[ \t]*[|:–—-]?[ \t]*(.*)$/gmu)].at(-1)
  if (!last) return undefined
  return { percent: Math.max(0, Math.min(99, Number(last[1]))), doing: (last[2] ?? '').replace(/[*`]+/g, '').trim() }
}

// `SUGGESTION:` or `VORSCHLAG:`, and what an agent makes of it in its own words: `Verbesserungsvorschlag 1:`.
const SUGGESTS = /^[^\p{L}\n]*(?:\p{L}*VORSCHLAG|(?:improvement )?SUGGESTION)(?:[ \t]*\d+)?[*`]*[ \t]*:/iu

/** The first sentence of a report that says something: no heading, no progress line. */
export const reportIn = (answer: string): string =>
  // An answer made for a program says nothing by its first line.
  /^\s*(?:```\w*\s*)?[{[]\s*["{[\]}\d]/.test(answer) ? tr('Report is ready', 'Bericht liegt vor') : (answer.split('\n').find(l => /\p{L}{2}/u.test(l) && !/^\s*#|^[^\p{L}]*STATUS/u.test(l) && !SUGGESTS.test(l)) ?? '')
    .replace(/^\s*(?:[-*•>]|\d+\.)\s+/, '')
    .replace(/[*`]+/g, '')
    .trim()

export const suggestionsIn = (answer: string): string[] =>
  answer
    .split('\n')
    .filter(l => SUGGESTS.test(l))
    .map(l => l.replace(SUGGESTS, '').replace(/^[*`\s]+|[*`\s]+$/g, ''))
    .filter(Boolean)
    .slice(0, 5)

// --- how long it still takes -----------------------------------------------

export const median = (list: number[]): number | undefined => {
  const sorted = [...list].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

export type Rest = Row['rest']

/** From its own word on when it will be done. */
export const restOfEta = (startedAt: number, eta: Eta, now: number): Rest => {
  const end = eta.at + eta.ms
  const from = Math.min(startedAt, eta.at)
  return { ms: end - now, share: Math.max(0, Math.min(0.95, (now - from) / (end - from))) }
}

/**
 * An estimate. An agent's own percentage, from 20 % on, is carried forward at the pace so far; early on, how long agents
 * of its type usually took counts for more. With neither there is none.
 */
export const restOf = (a: Agent, now: number, typical: number | undefined): Rest => {
  if (a.eta) return restOfEta(a.startedAt, a.eta, now)
  const elapsed = Math.max(0, now - a.startedAt)
  const share = (a.percent ?? 0) / 100
  const own = share >= 0.2 && a.percentAt !== undefined ? Math.max(1, a.percentAt - a.startedAt) / share : undefined
  const total = own !== undefined && typical !== undefined ? own * share + typical * (1 - share) : (own ?? typical)
  if (total === undefined) return a.percent === undefined ? {} : { share }
  return { ms: total - elapsed, share: Math.max(share, Math.min(0.95, elapsed / total)) }
}

/** The main conversation's, from its plan: the steps left, at the pace of the ones this turn finished. */
export const restOfPlan = (s: Status, steps: Step[], now: number): Rest => {
  if (!steps.length) return {}
  const done = steps.filter(x => x.status === 'completed').length
  const share = done / steps.length
  const finished = done - (s.stepsBefore ?? 0)
  if (finished < 1 || s.stepAt === undefined || done === steps.length) return { share }
  const pace = (s.stepAt - s.turnStartedAt) / finished
  return { ms: pace * (steps.length - done) - (now - s.stepAt), share }
}

export const restText = ({ ms }: Rest): string => {
  if (ms === undefined) return tr('time left unknown', 'Restzeit noch offen')
  if (ms <= 0 && ms > -60_000) return tr('over the estimate', 'länger als geschätzt')
  if (ms > 0 && ms < 10_000) return tr('almost done', 'gleich fertig')
  const far = Math.abs(ms)
  const about =
    far < 90_000 && ms > 0 ? `${Math.round(ms / 10_000) * 10} s` : far < 5_400_000 ? `${Math.round(far / 60_000)} ${tr('min', 'Min.')}` : `${Math.round(far / 3_600_000)} ${tr('h', 'Std.')}`
  if (ms <= 0) return tr(`${about} over`, `${about} länger`)
  return tr(`≈ ${about} left`, `noch ≈ ${about}`)
}

// How the last turn ended, as the state keeps it.
const OUTCOME: Record<string, Both> = {
  fertig: ['finished', 'fertig'],
  abgebrochen: ['stopped', 'abgebrochen'],
  abgelehnt: ['declined', 'abgelehnt'],
  'API-Fehler': ['failed: API error', 'API-Fehler'],
}
const outcomeText = (outcome: string): string => {
  const known = OUTCOME[outcome]
  return known ? tr(...known) : outcome
}

/** The state of a step, in a word. */
export const stateText = (state: Item['state']): string =>
  state === 'fertig' ? tr('done', 'fertig') : state === 'fehler' ? tr('failed', 'fehler') : tr('open', 'offen')

// --- who is at work -------------------------------------------------------------

/** How long a finished agent stays to celebrate. */
export const LINGER = 8000
/** A tool that runs this long is time for a coffee. */
export const COFFEE = 20_000

export const isBusy = (d: Row): boolean => d.mood !== 'fertig' && d.mood !== 'fehler' && d.mood !== 'schläft'

export const isLingering = (a: Agent, now: number): boolean => a.endedAt !== undefined && now - a.endedAt < LINGER

/** The main conversation, always; then every agent at work, and whoever has just finished. */
export const rowsOf = (
  s: Status,
  steps: Step[],
  running: Call[],
  agents: Agent[],
  typical: Record<string, number[]>,
  now: number,
): Row[] => {
  const rows: Row[] = []
  // Between two calls it is the model that works: they think.
  const moodAt = (call: Call | undefined): Mood => (!call ? 'denkt' : now - call.startedAt >= COFFEE ? 'kaffee' : 'arbeitet')
  const isAsked = (id: string | undefined): boolean => s.phase === 'freigabe' && s.askedBy === id
  const isInTurn = s.turnStartedAt > 0 && s.turnEndedAt === undefined
  if (isInTurn || isAsked(undefined)) {
    const current = running.find(c => c.agentId === undefined)
    const tool = current ? [nameOf(current.tool), current.detail].filter(Boolean).join(' · ') : s.phase === 'freigabe' ? tr('Waiting for an agent', 'Wartet auf einen Agenten') : labelOf(s.phase)
    // In plain words where the plan has them; the tool in hand then stands beside.
    const step = steps.find(x => x.status === 'in_progress')?.content
    const asks = isAsked(undefined) && `${labelOf('freigabe')}: ${tr('please decide in the chat', 'bitte im Chat entscheiden')}`
    rows.push({
      id: 'chef',
      role: 'chef',
      mood: isAsked(undefined) ? 'fragt' : s.phase === 'schreibt' ? 'arbeitet' : moodAt(current),
      name: roleName('chef'),
      doing: asks || step || tool,
      note: asks ? step || s.prompt : step ? tool : s.prompt,
      clock: time(now - s.turnStartedAt),
      ticks: now - s.turnStartedAt,
      rest: s.eta ? restOfEta(s.turnStartedAt, s.eta, now) : restOfPlan(s, steps, now),
    })
  } else {
    rows.push({
      id: 'chef',
      role: 'chef',
      mood: 'schläft',
      name: roleName('chef'),
      doing: `${labelOf('bereit')} · ${s.outcome ? `${tr('Last task', 'Letzter Auftrag')} ${outcomeText(s.outcome)}` : tr('Just start typing', 'Schreib einfach los')}`,
      note: '',
      clock: s.turnEndedAt === undefined ? '' : time(s.turnEndedAt - s.turnStartedAt),
      rest: {},
    })
  }
  for (const a of agents) {
    const isRunning = a.state === 'läuft'
    if (!isRunning && !isLingering(a, now)) continue
    rows.push({
      id: a.id,
      role: a.role ?? 'allround',
      ...(a.brand && { brand: a.brand }),
      ...(a.tokens && { tokens: a.tokens }),
      mood: isAsked(a.id) && isRunning ? 'fragt' : isRunning ? moodAt(running.find(c => c.agentId === a.id)) : a.state === 'fertig' ? 'fertig' : 'fehler',
      name: nameOfAgent(a),
      note: a.description,
      doing: isAsked(a.id) && isRunning
        ? tr('Needs your approval', 'Braucht deine Freigabe')
        : isRunning
          ? a.doing || a.last || tr('Just getting started', 'Legt gerade los')
          : a.state === 'fertig'
            ? a.report || tr('Done!', 'Fertig!')
            : tr('Did not work out', 'Hat nicht geklappt'),
      clock: time((a.endedAt ?? Math.max(now, a.startedAt)) - a.startedAt),
      ...(isRunning && { ticks: Math.max(0, now - a.startedAt) }),
      rest: isRunning ? restOf(a, now, median(typical[a.type ?? ''] ?? [])) : { share: a.state === 'fertig' ? 1 : 0 },
    })
  }
  return rows
}

/** When each step was begun and finished, carried from one state of the plan to the next. */
export const stampSteps = (before: Step[], after: Step[], now: number): Step[] =>
  after.map(({ content, status }) => {
    const old = before.find(x => x.content === content)
    const startedAt = old?.startedAt ?? (status === 'in_progress' ? now : undefined)
    if (status !== 'completed') return { content, status, ...(startedAt !== undefined && { startedAt }) }
    return {
      content,
      status,
      endedAt: old?.endedAt ?? now,
      ...(startedAt !== undefined && { startedAt }),
      ...(old?.isPast && { isPast: true as const }),
    }
  })

export type Work = { done: Item[]; next: Item[]; bar: ('ok' | 'bad' | 'now' | 'tr')[] }

/** The current task beyond those at work: what is through, in the order it happened, and what is still to come. */
export const workOf = (agents: Agent[], steps: Step[], isMainAtWork: boolean, now: number): Work => {
  const clockOf = (x: { startedAt?: number; endedAt?: number }): string =>
    x.startedAt === undefined || x.endedAt === undefined ? '' : time(x.endedAt - x.startedAt)
  const team = agents.filter(x => x.state === 'läuft' || !x.isPast)
  const list = steps.map((x, i) => ({ ...x, id: `step-${i}` })).filter(x => !x.isPast)
  const ended = [
    ...team.flatMap(x => (x.state === 'läuft' ? [] : [{ at: x.endedAt ?? 0, isShown: !isLingering(x, now), item: { id: x.id, title: `${nameOfAgent(x)}: ${x.description}`, state: x.state, clock: clockOf(x), agentId: x.id } }])),
    ...list.flatMap(x => (x.status !== 'completed' ? [] : [{ at: x.endedAt ?? 0, isShown: true, item: { id: x.id, title: x.content, state: 'fertig' as const, clock: clockOf(x) } }])),
  ].sort((x, z) => x.at - z.at)
  // The step in hand is what Claude's own line says; with Claude at rest it is open like the others.
  const next = list.filter(x => x.status === 'pending' || (x.status === 'in_progress' && !isMainAtWork))
  const atWork = team.filter(x => x.state === 'läuft').length + (isMainAtWork ? list.filter(x => x.status === 'in_progress').length : 0)
  return {
    done: ended.filter(x => x.isShown).map(x => x.item),
    next: next.map(x => ({ id: x.id, title: x.content, state: 'offen', clock: '' })),
    bar: [...ended.map(x => (x.item.state === 'fertig' ? ('ok' as const) : ('bad' as const))), ...Array<'now'>(atWork).fill('now'), ...next.map(() => 'tr' as const)],
  }
}

// --- the figure ------------------------------------------------------------

const TILE_W = 74
const TILE_H = 54
const TILE_Y = 2
/** The piece of the card that holds a figure, and how high a row with one is. */
export const FIGURE_W = PAD + TILE_W + 10
export const ROW_H = TILE_H + 2 * TILE_Y

/** Whether the line runs on above and beneath a piece. */
export type Link = { up: boolean; down: boolean }
const NO_LINK: Link = { up: false, down: false }

const CLAY = '#d97757'
const HAND = '#bf5f3e'
const INK = '#1f1e1d'
const PAPER = '#f4f1ea'

// One pixel of the art is one and a half on screen.
const r = (x: number, y: number, w: number, h: number, fill: string, cls = ''): string =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${cls ? ` class="${cls}"` : ''}/>`
// Paper has an edge, or it is lost on a light tile.
const sheet = (x: number, y: number, w: number, h: number): string => r(x - 0.5, y - 0.5, w + 1, h + 1, '#9aa8a0') + r(x, y, w, h, PAPER)
const g = (cls: string, inner: string): string => `<g class="${cls}">${inner}</g>`

const screen = (inner: string): string =>
  `${r(35, 14, 14, 10, '#3a3f4a')}${r(36, 15, 12, 8, '#171a21')}${inner}${r(33, 24, 17, 1, '#8d94a3')}`

// What each wears. The head's top edge is at y 11, its middle at x 22.
const WEARS: Record<Role, string> = {
  chef: `${r(16, 8, 12, 3, '#f2bd4b')}${r(16, 5, 2, 3, '#f2bd4b')}${r(21, 5, 2, 3, '#f2bd4b')}${r(26, 5, 2, 3, '#f2bd4b')}${r(21, 9, 2, 1, '#c8323c')}`,
  suche: `${r(15, 8, 14, 3, '#8a6646')}${r(17, 6, 10, 2, '#a9805b')}${r(11, 10, 5, 1, '#6e4f35')}${r(28, 10, 5, 1, '#6e4f35')}${r(21, 5, 2, 1, '#6e4f35')}`,
  code: `${r(13, 9, 18, 2, '#7d8799')}${r(10, 11, 3, 6, '#7d8799')}${r(31, 11, 3, 6, '#7d8799')}${r(10, 13, 1, 2, '#6aabf1', 'blip')}${r(33, 13, 1, 2, '#6aabf1', 'blip')}`,
  test: `${r(12, 15, 2, 2, '#3a3f4a')}${r(30, 15, 2, 2, '#3a3f4a')}${r(20, 15, 4, 1, '#3a3f4a')}${[14, 24].map(x => `<rect x="${x - 0.5}" y="13.500" width="7" height="6" fill="#bfe6ff" fill-opacity=".45" stroke="#3a3f4a" stroke-width="1"/>`).join('')}${r(12, 21, 6, 4, '#ffffff')}${r(26, 21, 6, 4, '#ffffff')}`,
  plan: `${r(14, 8, 16, 3, '#f2bd4b')}${r(17, 6, 10, 2, '#f2bd4b')}${r(21, 5, 2, 6, '#ffd97a')}${r(12, 10, 20, 1, '#d99c22')}`,
  grafik: `${r(13, 8, 17, 3, '#b3364f')}${r(11, 9, 4, 2, '#b3364f')}${r(16, 7, 11, 1, '#b3364f')}${r(21, 5, 1, 2, '#b3364f')}`,
  design: `${r(12, 20, 20, 2, '#d768ab')}${r(12, 21.5, 20, 0.5, '#a8437f')}${r(15, 22, 3, 4, '#d768ab')}${r(15, 25, 3, 1, '#a8437f')}${r(13, 9, 12, 2, '#6e4f35')}${r(15, 8, 13, 1, '#6e4f35')}${r(24, 7, 5, 2, '#6e4f35')}<path d="M31 14l3.500-7" stroke="#f2bd4b" stroke-width="1.600"/><path d="M31 14l-.7 1.500" stroke="#1f1e1d" stroke-width="1.200"/>`,
  ton: `${r(13, 8, 18, 2, '#f2bd4b')}${r(12, 9, 2, 5, '#f2bd4b')}${r(30, 9, 2, 5, '#f2bd4b')}${r(9, 13, 4, 6, '#3a3f4a')}${r(31, 13, 4, 6, '#3a3f4a')}${r(8, 14, 1, 4, '#f2bd4b')}${r(35, 14, 1, 4, '#f2bd4b')}`,
  text: `${r(14, 9, 16, 2, '#4a429e')}${r(11, 8, 22, 1, '#5d54c4')}${r(16, 7, 12, 1, '#5d54c4')}${g('sway', r(31, 9, 1, 4, '#f2bd4b') + r(30.5, 13, 2, 1, '#f2bd4b'))}`,
  daten: `${r(12, 10, 20, 2, '#2f8560')}${r(9, 11, 6, 1, '#8fd0b1')}${r(14, 9, 16, 1, '#1f5f44')}`,
  spiel: `${r(15, 8, 7, 3, '#c8323c')}${r(22, 8, 7, 3, '#6aabf1')}${r(17, 7, 10, 1, '#f2bd4b')}${r(21.5, 5, 1, 2, '#5d6470')}${g('prop', r(16, 4, 12, 1, '#8fd0b1'))}`,
  technik: `${r(14, 8, 16, 3, '#c8323c')}${r(17, 7, 10, 1, '#c8323c')}${r(8, 10, 8, 1, '#8f2028')}${r(20, 8, 4, 2, PAPER)}`,
  allround: `${r(21.5, 8, 1, 3, '#2f8560')}${g('sway', r(18, 6, 4, 2, '#5fcb98') + r(22, 5, 4, 2, '#2f8560'))}`,
}

// What stands beside each, its foot at y 25.
const WORKS: Record<Role, string> = {
  chef: `${r(38, 18, 7, 7, '#2472c8')}${r(45, 19, 2, 1, '#2472c8')}${r(46, 20, 1, 2, '#2472c8')}${r(45, 22, 2, 1, '#2472c8')}${r(38, 18, 7, 1, '#6e4f35')}${r(40, 21, 3, 2, '#f2bd4b')}${g('steam', r(39, 14, 1, 2, '#b3b1ab') + r(43, 13, 1, 2, '#b3b1ab'))}${g('steam late', r(41, 14, 1, 2, '#b3b1ab'))}`,
  suche: `${sheet(36, 20, 13, 5)}${r(37, 21, 9, 1, '#9aa8a0')}${r(37, 23, 11, 1, '#9aa8a0')}<g class="scan"><circle cx="40" cy="19" r="4" fill="#bfe6ff" fill-opacity=".75" stroke="#3a3f4a" stroke-width="1.500"/>${r(43, 22, 1.5, 3, '#8a6646')}</g>`,
  code: screen(`${r(37, 16, 7, 1, '#74b3f2', 'type')}${r(38, 18, 8, 1, '#8fd0b1', 'type t2')}${r(38, 20, 5, 1, '#f2bd4b', 'type t3')}${r(37, 22, 2, 1, PAPER, 'blip')}`),
  test: `${r(41, 13, 4, 5, '#cfe5ee')}${r(40, 12, 6, 1, '#9fb8c4')}<path d="M41 18h4l4 7H37z" fill="#cfe5ee"/><path d="M39.700 20.500h6.600l2.200 4.500H37.500z" fill="#5fcb98"/>${r(41, 22, 1, 1, '#dff3ea', 'bubble')}${r(44, 22, 1, 1, '#dff3ea', 'bubble late')}${r(42.5, 21, 1.5, 1.5, '#5fcb98', 'bubble t3')}`,
  plan: `${r(34, 13, 15, 12, '#2f6db3')}${r(34, 13, 15, 1, '#5b95d6')}<path class="draw" d="M36.500 23v-5l5-3 5 3v5zM40 23v-3h3v3" fill="none" stroke="#eaf3ff" stroke-width=".9"/>`,
  grafik: `<path d="M37 25l3-14M48 25l-3-14" stroke="#8a6646" stroke-width="1.200"/>${sheet(35, 11, 14, 11)}${r(37, 13, 4, 3, '#ec92c5', 'pop')}${r(42, 14, 5, 3, '#74b3f2', 'pop t2')}${r(38, 17, 6, 3, '#f2bd4b', 'pop t3')}${g('brush', r(33, 15, 5, 1, '#8a6646') + r(37.5, 14.5, 2, 2, '#c8323c'))}`,
  design: screen(`${r(37, 16, 10, 1.5, '#ec92c5', 'pop')}${r(37, 18.5, 4, 4, '#74b3f2', 'pop t2')}${r(42, 18.5, 5, 1.5, '#f2bd4b', 'pop t3')}${r(42, 21, 5, 1.5, '#5fcb98', 'pop')}`),
  ton: `${r(38, 12, 10, 13, '#3a3f4a')}<circle cx="43" cy="20.500" r="3.400" fill="#171a21"/><circle class="blip" cx="43" cy="20.500" r="1.800" fill="#e0a56a"/><circle cx="43" cy="14.800" r="1.700" fill="#171a21"/>${g('steam', r(37, 5, 1, 5, '#e0a56a') + r(35, 9, 2.5, 2, '#e0a56a') + r(38, 5, 2, 1, '#e0a56a'))}${g('steam late', r(45, 4, 1, 5, '#e0a56a') + r(43, 8, 2.5, 2, '#e0a56a'))}`,
  text: `${sheet(35, 14, 13, 11)}${r(37, 16, 9, 1, '#8b8983', 'type')}${r(37, 18, 8, 1, '#8b8983', 'type t2')}${r(37, 20, 9, 1, '#8b8983', 'type t3')}${g('scan', '<path d="M39 21l5-9 2 1-5 9z" fill="#aba4ff"/>' + r(38.5, 21, 1, 1.500, INK))}`,
  daten: screen(`${r(37, 17, 2, 6, '#74b3f2', 'bar')}${r(40, 18, 2, 5, '#5fcb98', 'bar t2')}${r(43, 16, 2, 7, '#f2bd4b', 'bar t3')}${r(46, 19, 1, 4, '#ec92c5', 'bar')}`),
  spiel: screen(`${r(37, 17, 1, 3, PAPER, 'padl')}${r(46, 18, 1, 3, PAPER, 'padl late')}${r(39, 18, 1.5, 1.5, '#f2bd4b', 'ball')}`),
  technik: `<g class="gear"><path d="M41 12h3v2.200l2 .8 1.600-1.500 2 2-1.500 1.600.8 2H51v3h-2.100l-.8 2 1.500 1.600-2 2-1.600-1.500-2 .8V29h-3v-2l-2-.8-1.600 1.500-2-2 1.500-1.600-.8-2H34v-3h2.100l.8-2-1.500-1.600 2-2L39 15l2-.8z" transform="translate(8.500 3.900) scale(.8)" fill="#8d94a3"/><circle cx="42.500" cy="20.300" r="2" fill="#3a3f4a"/></g>`,
  allround: screen(`${r(37, 16, 9, 1, '#f0906b', 'type')}${r(37, 18, 7, 1, '#aab2bf', 'type t2')}${r(37, 20, 8, 1, '#aab2bf', 'type t3')}`),
}

const EYES: Record<Mood, string> = {
  arbeitet: g('eye', r(16, 15, 2, 3, INK) + r(26, 15, 2, 3, INK)),
  // Looking up at the thought.
  denkt: g('eye', r(15, 13, 2, 3, INK) + r(25, 13, 2, 3, INK)),
  kaffee: r(15, 16, 4, 1, INK) + r(25, 16, 4, 1, INK),
  fragt: g('eye', r(16, 14, 2, 4, INK) + r(26, 14, 2, 4, INK)),
  fertig: [15, 25].map(x => r(x, 16, 1, 1.5, INK) + r(x + 1, 15, 2, 1, INK) + r(x + 3, 16, 1, 1.5, INK)).join(''),
  fehler: [15.5, 25.5].map(x => `<path d="M${x} 15l3 3M${x + 3} 15l-3 3" stroke="${INK}" stroke-width="1"/>`).join(''),
  schläft: r(15, 17, 4, 1, INK) + r(25, 17, 4, 1, INK),
}

const NIGHTCAP = `${r(14, 8, 16, 3, '#5d54c4')}${r(18, 6, 12, 2, '#5d54c4')}${r(27, 5, 6, 2, '#5d54c4')}${r(32, 6, 3, 3, PAPER)}${r(13, 10, 18, 1, PAPER)}`

const CONFETTI = ([[6, 4, '#f2bd4b'], [12, 2, '#74b3f2'], [31, 3, '#ec92c5'], [37, 5, '#5fcb98'], [45, 3, '#f2bd4b'], [48, 8, '#74b3f2']] as const)
  .map(([x, y, fill], i) => r(x, y, 1.5, 1.5, fill, `fall t${(i % 3) + 1}`))
  .join('')

const MOTION = `
.bob{animation:bob 1.200s steps(1) infinite}.hop{animation:hop .7s ease-in-out infinite}.rest{animation:rest 4s ease-in-out infinite}
.tapa,.tapb{animation:tap .44s steps(1) infinite}.tapb{animation-delay:-.22s}.wave{animation:tap .5s steps(1) infinite}
.eye{transform-box:fill-box;transform-origin:50% 60%;animation:eye 4.300s steps(1) infinite}
.sway{transform-box:fill-box;transform-origin:50% 100%;animation:sway 1.800s ease-in-out infinite}
.blip{animation:blip 1s steps(1) infinite}.steam{animation:steam 2.400s linear infinite}.scan{animation:scan 3s ease-in-out infinite}
.type{transform-box:fill-box;transform-origin:0 50%;animation:type 3s steps(8) infinite}
.bar{transform-box:fill-box;transform-origin:50% 100%;animation:bar 1.800s ease-in-out infinite}
.bubble{animation:bubble 1.800s linear infinite}.draw{stroke-dasharray:40;animation:draw 4s linear infinite}
.pop{transform-box:fill-box;transform-origin:50% 50%;animation:pop 3.600s ease-in-out infinite}.brush{animation:brush 1.800s ease-in-out infinite}
.prop{transform-box:fill-box;transform-origin:50% 50%;animation:prop .3s steps(2) infinite}
.padl{animation:padl 1.200s ease-in-out infinite}.ball{animation:ball 1.200s linear infinite}
.gear{transform-origin:42.500px 20.300px;animation:gear 4s linear infinite}.fall{animation:fall 1.400s linear infinite}.zz{animation:zz 3.600s linear infinite}
.off{opacity:.45}.sip{animation:sip 3.600s ease-in-out infinite}.ask{animation:hop .9s ease-in-out infinite}
.late{animation-delay:-.6s}.t2{animation-delay:-1.100s}.t3{animation-delay:-.5s}
@keyframes bob{50%{transform:translateY(-1px)}}@keyframes hop{50%{transform:translateY(-4px)}}@keyframes rest{50%{transform:translateY(.8px)}}
@keyframes sip{0%,55%,100%{transform:translateY(3px)}70%,85%{transform:none}}@keyframes tap{50%{transform:translateY(-1.500px)}}@keyframes eye{94%{transform:scaleY(.25)}98%{transform:none}}
@keyframes sway{0%,100%{transform:rotate(-7deg)}50%{transform:rotate(7deg)}}@keyframes blip{50%{opacity:.15}}
@keyframes steam{0%{opacity:0;transform:translateY(2px)}40%{opacity:.8}100%{opacity:0;transform:translateY(-4px)}}
@keyframes scan{0%,100%{transform:translateX(-1px)}50%{transform:translateX(5px)}}
@keyframes type{0%{transform:scaleX(0)}55%,100%{transform:none}}@keyframes bar{0%,100%{transform:scaleY(.35)}50%{transform:none}}
@keyframes bubble{0%{opacity:0;transform:translateY(2px)}30%{opacity:1}100%{opacity:0;transform:translateY(-12px)}}
@keyframes draw{0%{stroke-dashoffset:40}70%,100%{stroke-dashoffset:0}}@keyframes pop{0%,100%{transform:scale(.2)}40%,70%{transform:none}}
@keyframes brush{0%,100%{transform:none}50%{transform:translate(6px,3px)}}@keyframes prop{50%{transform:scaleX(.3)}}
@keyframes padl{50%{transform:translateY(2px)}}@keyframes ball{0%,100%{transform:none}50%{transform:translate(5.500px,2px)}}
@keyframes gear{to{transform:rotate(360deg)}}@keyframes fall{0%{transform:translateY(-3px);opacity:1}100%{transform:translateY(22px);opacity:0}}
@keyframes zz{0%{opacity:0;transform:translate(0,3px)}30%{opacity:1}100%{opacity:0;transform:translate(4px,-6px)}}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}`

// The guests have bodies of their own: Codex is a pale robot with a screen for a face, Gemini a stepped blue star.
const BODY: Record<'codex' | 'gemini', { skin: string; hand: string; draw: string }> = {
  codex: {
    skin: '#d5dce8',
    hand: '#9aa6b8',
    draw: `${r(21, 6, 2, 3, '#9aa6b8')}${r(20, 4, 4, 2, '#5ad1c4', 'blip')}${r(13, 9, 18, 17, '#d5dce8')}${r(12, 11, 20, 13, '#d5dce8')}${r(14, 12, 16, 9, '#1d2430')}${r(17, 23, 3, 1, '#9aa6b8')}${r(24, 23, 3, 1, '#9aa6b8')}`,
  },
  gemini: {
    skin: '#6f8ff5',
    hand: '#4f68cf',
    draw: `${r(21, 2, 2, 4, '#b4ccff')}${r(20, 5, 4, 3, '#a0bdff')}${r(18, 8, 8, 3, '#8fafff')}${r(14, 11, 16, 3, '#7f9efb')}${r(9, 14, 26, 5, '#6f8ff5')}${r(12, 19, 20, 3, '#7685f2')}${r(14, 22, 16, 4, '#7f7aee')}`,
  },
}
// On the robot's dark screen the eyes glow.
const eyesOf = (mood: Mood, brand: Brand): string => (brand === 'codex' ? EYES[mood].replaceAll(INK, '#7ff0e2') : EYES[mood])

/** The pale robot is a shade darker where the ground is light, or it is lost there. */
const onGround = (s: string): string => (isDark() ? s : s.replaceAll('#d5dce8', '#a7b4c7').replaceAll('#9aa6b8', '#75839a'))

/** Only its body, small, for a tile: awake at work, nightcap on at rest. It is 26 by 26 at `k` = 1. */
export const headOf = (x: number, y: number, k: number, brand: Brand, isAwake: boolean): string => {
  const guest = isGuest(brand) ? BODY[brand] : undefined
  const skin = onGround(guest?.skin ?? CLAY)
  const body = `${onGround(guest?.draw ?? r(12, 11, 20, 14, CLAY))}${eyesOf(isAwake ? 'arbeitet' : 'schläft', brand)}${isAwake ? '' : NIGHTCAP}${r(9, 17, 3, 4, skin)}${r(32, 17, 3, 4, skin)}`
  return `<style>${MOTION}</style><g transform="translate(${x} ${y}) scale(${k}) translate(-9 -5)"><g${isAwake ? ' class="bob"' : ' opacity=".55"'}>${[14, 17, 25, 28].map(l => r(l, 25, 2, 5, skin)).join('')}${body}</g></g>`
}

/** One Clawd, dressed for the subject, as a station on the line. The same for as long as role, mood and place stay. */
export const figureIn = (role: Role, mood: Mood, brand: Brand = 'claude'): string => {
  const own = rgbIn(inked(ROLE[role].color))!
  const shade = (share: number): string => hexOf(mix(own, share < 0 ? [20, 22, 30] : [255, 255, 255], Math.abs(share)))
  // The bodies keep their shape and their shading; only the color is the job's.
  const DYE: Record<string, string> = { '#d5dce8': shade(0), '#9aa6b8': shade(-0.3), '#b4ccff': shade(0.45), '#a0bdff': shade(0.34), '#8fafff': shade(0.22), '#7f9efb': shade(0.1), '#6f8ff5': shade(0), '#7685f2': shade(-0.08), '#7f7aee': shade(-0.18), '#4f68cf': shade(-0.35), [CLAY]: shade(0), [HAND]: shade(-0.3) }
  const dyed = (x: string): string => x.replace(/#[0-9a-f]{6}/g, c => DYE[c] ?? c)
  const guest = isGuest(brand) ? BODY[brand] : undefined
  const skin = dyed(guest?.skin ?? CLAY)
  const isUp = mood === 'fertig'
  const isTapping = mood === 'arbeitet'
  const arm = (x: number, cls: string): string =>
    isUp ? r(x, 10, 3, 5, skin, 'wave') : r(x, 17, 3, 4, skin, cls)
  const move = { arbeitet: 'bob', denkt: 'rest', kaffee: 'rest', fragt: 'bob', fertig: 'hop', fehler: '', schläft: 'rest' }[mood]
  const extra =
    mood === 'fertig'
      ? `${CONFETTI}${g('wave', sheet(35, 7, 7, 5) + r(35, 7, 7, 1, '#c8323c') + r(38, 8, 1, 1, '#c8323c'))}`
      : mood === 'denkt'
        ? `${r(3, 4, 9, 6, '#ffffff')}${r(2, 5, 11, 4, '#ffffff')}${r(10, 11, 2, 1.5, '#ffffff')}${[4, 7, 10].map((x, i) => r(x - 0.5, 6.500, 1.500, 1.500, '#6a5fd8', `blip t${i + 1}`)).join('')}`
        : mood === 'kaffee'
          ? g('sip', `${r(19, 17, 6, 5, PAPER)}${r(25, 18, 2, 1, PAPER)}${r(26, 19, 1, 1, PAPER)}${r(25, 20, 2, 1, PAPER)}${r(19, 17, 6, 1, '#6e4f35')}${r(17, 19, 2, 3, guest?.hand ?? HAND)}`) + g('steam', r(20, 6, 1, 2, '#b3b1ab') + r(23, 7, 1, 2, '#b3b1ab'))
      : mood === 'fragt'
        ? g('ask', r(4, 5, 2, 6, '#f2bd4b') + r(4, 12, 2, 2, '#f2bd4b'))
        : mood === 'fehler'
          ? r(31, 12, 1.5, 3, '#6aabf1', 'fall')
          : mood === 'schläft'
            ? `<g fill="#aba4ff" font-family="monospace" font-weight="700"><text class="zz" x="36" y="13" font-size="7">z</text><text class="zz t2" x="40" y="9" font-size="5">z</text></g>`
            : ''
  return `<style>${MOTION}</style><g transform="translate(-3.500 1) scale(1.42)"><ellipse cx="24" cy="31" rx="19" ry="1.200" fill="#000" opacity=".12"/>
${[14, 17, 25, 28].map(x => r(x, 25, 2, 6, skin)).join('')}
${mood === 'schläft' ? '' : g(mood === 'fehler' ? 'off' : '', `<g transform="translate(0 6)">${WORKS[role]}</g>`)}
${g(move, `${dyed(guest?.draw ?? r(12, 11, 20, 14, CLAY))}${eyesOf(mood, brand)}${mood === 'schläft' ? NIGHTCAP : guest ? '' : WEARS[role]}${arm(9, isTapping ? 'tapa' : '')}${arm(32, isTapping ? 'tapb' : '')}`)}
${dyed(extra)}</g>`
}

// --- the words beside it ---------------------------------------------------

export const ITEM_H = 26

/** One step as a station: ticked off, crossed out or still open, and at its right how long it took or what a click does. */
export const itemSvg = (W: number, { title, state, right = '', isOpen }: { title: string; state: Item['state']; right?: string; isOpen?: boolean }, link: Link = NO_LINK): string => {
  const cy = ITEM_H / 2
  return svg(
    W,
    ITEM_H,
    { ok: GREEN, bad: RED },
    `${slab(W, ITEM_H)}${link.up ? rail(0, cy - 9) : ''}${link.down ? rail(cy + 9, ITEM_H) : ''}${station(state === 'fertig' ? 'ok' : state === 'fehler' ? 'bad' : 'to', cy)}
${text(TEXT_X, cy + 4.5, fit(title, 13, W - PAD - TEXT_X - (right ? widthOf(right, 12) + 10 : 0)), { size: 13, cls: 's' })}${right ? text(W - PAD, cy + 4.5, right, { size: 11, cls: 'm', end: true }) : ''}${isOpen === undefined ? '' : fold(TEXT_X + widthOf(title, 13) + 5, cy, isOpen)}`,
  )
}

/** One of a list that was opened, under the line that opened it. */
export const stepSvg = (W: number, title: string, right = ''): string =>
  svg(W, ITEM_H, {}, `${slab(W, ITEM_H)}${text(TEXT_X, ITEM_H / 2 + 4.5, fit(title, 12, W - PAD - TEXT_X - (right ? widthOf(right, 11) + 10 : 0)), { size: 12, cls: 'm' })}${right ? text(W - PAD, ITEM_H / 2 + 4.5, right, { size: 11, cls: 'm', end: true }) : ''}`)

/** The top of a card made of pieces: its name, a few words beside it, and a number at its right. With `isOpen` a button's piece follows. */
export const headSvg = (W: number, title: string, right: string, { note = '', isOpen = false, isUnfolded }: { note?: string; isOpen?: boolean; isUnfolded?: boolean } = {}): string =>
  svg(W, HEAD_H, {}, `${slab(W, HEAD_H, { top: true, right: !isOpen })}${cardHead(W - (isOpen ? 4 : PAD), title, note, right, 's', isUnfolded)}`)

/** Beneath the top: the bar, and the count in words where the top has no room for it. Nothing at all with neither. */
export const tallyHeight = (bar: Work['bar'], count: string): number => (bar.length ? BAR_H : 0) + (count ? 20 : 0)
/** One segment for each piece of the current task: through, failed, at work or still to come; and the same in words. */
export const tallySvg = (W: number, bar: Work['bar'], count: string): string => {
  const H = tallyHeight(bar, count)
  return svg(W, H, { ok: GREEN, bad: RED, now: HANDS_ON }, `${slab(W, H)}${bar.length ? segments(W, 0, bar) : ''}${count ? text(PAD, H - 9, fit(count, 12, W - 2 * PAD), { size: 12, cls: 's' }) : ''}`)
}

export const FOOT_H = 8
/** The lower end of a card made of pieces. */
export const footSvg = (W: number): string => svg(W, FOOT_H, {}, slab(W, FOOT_H, { bottom: true }))

const NOTE_Y = 4
export type Line = { text: string; look?: 'strong' | 'dim' | 'ok' | 'bad' | 'wait' | 'now'; most?: number }
/** What a click on a figure tells, on a tile of its own beside the line. */
export const noteSvg = (W: number, lines: Line[], link: Link = NO_LINK): { source: string; height: number } => {
  const w = W - PAD - TEXT_X
  // A little under the figure it belongs to.
  let y = NOTE_Y
  const body = lines.flatMap(({ text: s, look, most = 1 }) => {
    const size = look === 'dim' ? 11 : 12
    return wrap(s, size, w - 20, most).map(l => {
      y += 17
      return text(TEXT_X + 10, y + 5, l, { size, cls: { strong: 't', dim: 'm', ok: 'ok', bad: 'bad', wait: 'wait', now: 'now' }[look ?? 'strong'] })
    })
  })
  const H = y + 22
  return {
    height: H,
    source: svg(W, H, { ok: GREEN, bad: RED, wait: AMBER, now: HANDS_ON }, `${slab(W, H)}${link.down ? rail(0, H) : ''}<rect class="tr" x="${TEXT_X}" y="${NOTE_Y}" width="${w}" height="${H - 8 - NOTE_Y}" rx="7" opacity=".5"/>${body.join('')}`),
  }
}

export const PILL_H = 35
/** A button within a card: a quiet one on grey, or the main one in color, at the left or the right end. */
export const pillSvg = (W: number, label: string, look: { isMain?: boolean; isEnd?: boolean; left?: boolean; right?: boolean; link?: Link } = {}): string => {
  const { isMain = false, isEnd = false, left = true, right = true, link = NO_LINK } = look
  const w = widthOf(label, 13) * 1.08 + 26
  // In line with the words, or at the edge where there is no room for that.
  const x = isEnd ? W - PAD - w : !left ? 0 : TEXT_X + w + 6 > W ? PAD : TEXT_X
  return svg(
    W,
    PILL_H,
    { a: HANDS_ON },
    `${slab(W, PILL_H, { left, right })}${link.down ? rail(0, PILL_H) : ''}<rect class="${isMain ? 'a' : 'tr'}" x="${x.toFixed(1)}" y="1" width="${w.toFixed(1)}" height="28" rx="6"/>${text(x + w / 2, 19.5, label, { size: 13, weight: 600, cls: isMain ? 'tick-t' : 't', extra: ' text-anchor="middle"' })}`,
  )
}

/** A suggestion as a station that can be ticked. */
export const ideaSvg = (W: number, idea: { text: string; from: string; isPicked: boolean }): { source: string; height: number } => {
  const lines = wrap(idea.text, 13, W - PAD - TEXT_X, 6)
  const H = 4 + lines.length * 17 + 16 + 6
  return {
    height: H,
    source: svg(
      W,
      H,
      { ok: GREEN },
      `${slab(W, H)}${station(idea.isPicked ? 'ok' : 'to', 13)}${lines.map((l, i) => text(TEXT_X, 17.5 + i * 17, l, { size: 13, cls: idea.isPicked ? 't' : 's' })).join('')}${text(TEXT_X, 17.5 + lines.length * 17 - 1, fit(idea.from, 11, W - PAD - TEXT_X), { size: 11, cls: 'm' })}`,
    ),
  }
}

export const rowAlt = (d: Row): string =>
  [`${[BRAND[d.brand ?? 'claude'].name, d.name, d.model].filter(Boolean).join(' ')}: ${d.doing}`, d.note, isBusy(d) && d.mood !== 'fragt' && restText(d.rest)].filter(Boolean).join('. ')
