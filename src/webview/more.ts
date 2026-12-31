// The cards beyond the original's: every open window with how its job stands, and the day so far.
import type { Lane, Span, Today } from '../sources/day'
import type { WindowRow } from '../snapshot'
import { BRAND } from '../vendor/agents'
import { AMBER, GREEN, HEAD_H, PAD, RED, cardHead, check, fit, ring, slab, svg, text, until, widthOf } from '../vendor/draw'
import type { Brand } from '../vendor/types'
import { clockOf, countText } from './model'

export const WINDOW_H = 40
const RANK = { ask: 0, done: 1, work: 2, idle: 3 } as const
export const sortedWindows = (rows: WindowRow[]): WindowRow[] => [...rows].sort((a, b) => RANK[a.state] - RANK[b.state] || a.name.localeCompare(b.name))

export const windowsTold = (rows: WindowRow[]): string => {
  const n = (state: WindowRow['state']): number => rows.filter(r => r.state === state).length
  const [ask, done, work] = [n('ask'), n('done'), n('work')]
  return [ask && `${ask} ${ask === 1 ? 'needs' : 'need'} you`, done && `${done} finished`, work && `${work} working`].filter(Boolean).join(', ') || 'nothing running'
}

/** What stands at a window's right end: since when it is done, or how long it still needs. */
export const windowTime = (r: WindowRow, at: number): string => {
  if (r.state === 'ask') return r.at ? until(at - r.at) : ''
  if (r.state === 'work') return r.eta === undefined ? '' : r.eta > at ? `${until(r.eta - at)} left` : 'running over'
  return r.at ? clockOf(r.at, at) : ''
}

export const windowSvg = (W: number, r: WindowRow, at: number): string => {
  const x = PAD + 6
  const cls = r.state === 'ask' ? 'wait' : r.state === 'done' ? (r.end?.isFailed ? 'bad' : 'ok') : r.state === 'work' ? 'ok' : 'm'
  const mark =
    r.state === 'ask' ? `<circle class="wait pulse" cx="${x}" cy="19" r="4"/>`
    : r.state === 'done' ? (r.end?.isFailed ? `<path class="bad-l" d="M${x - 4} 15l8 8M${x + 4} 15l-8 8" stroke-width="2" stroke-linecap="round"/>` : check(x, 19, 'ok', 1.15, 2.2))
    : r.state === 'work' ? ring(x, 19, 0, 'ok', true)
    : `<circle class="m" cx="${x}" cy="19" r="2.500" opacity=".5"/>`
  const from = PAD + 24
  const right = windowTime(r, at)
  const rightW = right ? widthOf(right, 12) + 12 : 0
  const own = r.isHere && widthOf(r.name, 13) + widthOf('this window', 11) + 14 < W - PAD - from - rightW
  const said = r.state === 'done' && r.end?.isFailed ? `Stopped with an error: ${r.text}` : r.state === 'idle' && r.at ? `Finished: ${r.text}` : r.text
  return svg(W, WINDOW_H, { ok: GREEN, wait: AMBER, bad: RED }, `${slab(W, WINDOW_H)}${mark}
${text(from, 16, fit(r.name, 13, W - PAD - from - rightW), { size: 13, weight: 600, cls: r.state === 'idle' ? 's' : 't' })}${own ? text(from + widthOf(r.name, 13) * 1.04 + 8, 16, 'this window', { size: 11, cls: 'm' }) : ''}${right ? text(W - PAD, 16, right, { size: 12, cls: cls === 'm' ? 'm' : r.state === 'work' ? 's' : cls, weight: r.state === 'ask' || r.state === 'done' ? 600 : 400, end: true }) : ''}
${text(from, 32, fit(said, 12, W - PAD - from), { size: 12, cls: r.state === 'ask' ? 'wait' : r.state === 'idle' ? 'm' : 's' })}`)
}

// --- the day so far --------------------------------------------------------------

const BRANDS = ['claude', 'codex', 'gemini'] as const
const LANE_H = 46
const MOST = 5
export const lasting = (ms: number): string => {
  const min = Math.round(ms / 60_000)
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`
}
/** How long somebody was at work, however many at once. */
const lengthOf = (spans: Span[]): number => {
  let [sum, end] = [0, 0]
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    sum += Math.max(0, to - Math.max(from, end))
    end = Math.max(end, to)
  }
  return sum
}
const spansOf = (lanes: Lane[]): Span[] => lanes.flatMap(l => BRANDS.flatMap(b => l.spans[b] ?? []))

export const todayCard = (W: number, today: Today, at: number): { source: string; height: number; alt: string } => {
  const w = W - 2 * PAD
  const { lanes } = today
  const all = spansOf(lanes)
  const sum = lanes.reduce((n, l) => n + l.tokens, 0)
  const isPartial = lanes.some(l => l.isPartial)
  const tokens = `${countText(sum)}${isPartial ? '+' : ''}`
  const worked = lasting(lengthOf(all))
  const colors = { claude: BRAND.claude.color, codex: BRAND.codex.color, gemini: BRAND.gemini.color }
  if (!all.length) {
    const H = HEAD_H + 24
    return { height: H, alt: 'Today: nothing yet', source: svg(W, H, colors, `${slab(W, H, { top: true, bottom: true })}${cardHead(W - PAD - 6, 'Today', '', '', 's')}${text(PAD, HEAD_H + 10, 'Nothing yet.', { size: 12, cls: 'm' })}`) }
  }
  const told = [`${worked} of work, ${tokens} tokens`, `${worked}, ${tokens} tokens`, `${worked}, ${tokens}`].find(s => widthOf(s, 12) <= w - 72) ?? worked
  const HOUR = 3_600_000
  // From the full hour in which it began, so that the axis reads as a clock.
  const from = new Date(Math.min(...all.map(s => s[0]))).setMinutes(0, 0, 0)
  const whole = Math.max(HOUR, at - from)
  const x = (t: number): number => PAD + (w * Math.max(0, Math.min(whole, t - from))) / whole
  const body = [cardHead(W - PAD - 6, 'Today', told, '', 's')]
  let y = HEAD_H
  for (const l of lanes.slice(0, MOST)) {
    const count = `${countText(l.tokens)}${l.isPartial ? '+' : ''}`
    body.push(text(PAD, y + 12, fit(l.name, 13, w - widthOf(count, 12) - 12), { size: 13, weight: 600 }), text(W - PAD, y + 12, count, { size: 12, cls: 's', end: true }), `<rect class="tr" x="${PAD}" y="${y + 18}" width="${w}" height="20" rx="4" opacity=".55"/>`)
    // Each tool keeps its own height, so that those at work at once are seen beneath each other.
    BRANDS.forEach((b, i) => {
      for (const [s, e] of l.spans[b] ?? []) body.push(`<rect class="${b}" x="${Math.min(x(s), W - PAD - 2).toFixed(1)}" y="${y + 20.5 + i * 5.5}" width="${Math.max(2, x(e) - x(s)).toFixed(1)}" height="4" rx="1.500"/>`)
    })
    y += LANE_H
  }
  const hour = (t: number): string => new Date(t).toLocaleTimeString([], { hour: 'numeric' }).replace(/[AP]M/, a => a.toLowerCase())
  const step = [1, 2, 3, 4, 6, 12].find(h => (w * h * HOUR) / whole >= 58) ?? 12
  for (let t = from; x(t) < W - PAD - 52 && t <= at; t += step * HOUR) body.push(text(Number(x(t).toFixed(1)), y + 6, hour(t), { size: 11, cls: 'm' }))
  body.push(text(W - PAD, y + 6, 'now', { size: 11, cls: 'm', end: true }))
  y += 24
  let at_ = PAD
  const used: Brand[] = BRANDS.filter(b => lanes.some(l => l.spans[b]?.length))
  for (const b of used) {
    body.push(`<rect class="${b}" x="${at_.toFixed(1)}" y="${y - 7}" width="8" height="8" rx="2"/>`, text(at_ + 13, y + 1, BRAND[b].name, { size: 11, cls: 's' }))
    at_ += widthOf(BRAND[b].name, 11) + 30
  }
  const more = lanes.length - MOST
  if (more > 0) body.push(text(W - PAD, y + 1, `${more} more ${more === 1 ? 'project' : 'projects'}`, { size: 11, cls: 'm', end: true }))
  y += 13
  return {
    height: y,
    alt: `Today: ${worked} of work, ${tokens} tokens. ${lanes.slice(0, MOST).map(l => `${l.name}: ${lasting(lengthOf(spansOf([l])))}, ${countText(l.tokens)} tokens`).join('. ')}`,
    source: svg(W, y, colors, `${slab(W, y, { top: true, bottom: true })}${body.join('')}`),
  }
}
