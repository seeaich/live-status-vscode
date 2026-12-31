// The cards that differ from the original: the three LLMs with their usage, where the project is at, and what waits for
// the person.
import type { Look, Project, ProviderLimits, Waiting } from '../snapshot'
import { BRAND, headOf } from '../vendor/agents'
import { AMBER, BAR, CLAY, GREEN, HEAD_H, HEAD, LIMIT_COLOR, PAD, cardHead, chip, chipWidth, fit, fold, forecastOf, limitRows, pair, ring, slab, svg, text, until, widthOf, wrap } from '../vendor/draw'
import type { Forecast } from '../vendor/draw'
import { percentText } from '../vendor/lang'
import { percentOf } from '../vendor/roadmap'
import type { Brand, Roadmap, Stretch } from '../vendor/types'
import { markOf } from './crew'
import { since } from './model'
import type { Tile } from './model'

const LABEL_H = 20
const ROW_H = 30

/** The limit that runs out first, over all tools; or that all of them last. */
const outlook = (all: ProviderLimits[], at: number): Forecast | null => {
  const known = all.flatMap(p => {
    const f = forecastOf(p.limits, at)
    return f ? [{ ...f, brand: p.brand }] : []
  })
  const first = known.filter(f => f.ms !== undefined).sort((a, b) => a.ms! - b.ms!)[0]
  if (first) return { ...first, text: `${BRAND[first.brand].name} ${first.text}`, short: `${BRAND[first.brand].name} ${first.short}` }
  return known[0] ?? null
}

const TILE_GAP = 8
const TILE_H = 107
/** The room above the boxes, for the title and the switch. */
const TOP = 34
const SHORT: Record<string, string> = { five_hour: '5 h', seven_day: 'Week' }
/** From here on the age of the numbers is told, and from there on that they no longer hold. */
const AGED = 600_000
const OLD = 1_800_000
const ageOf = (p: ProviderLimits, at: number): string => (p.at !== undefined && at - p.at > AGED ? since(at - p.at) : '')
/** Gemini's numbers come from the Usage Monitor alone: without it running they stay as they are. */
export const needsMonitor = (p: ProviderLimits, at: number): boolean => Boolean(p.isMonitors) && (!p.limits.length || (p.at !== undefined && at - p.at > OLD))
const OPEN_IT = ['open Usage Monitor', 'open the monitor', 'open monitor']

/** What a tile says of its tool: at work here, at work in another project, or at rest and since when. */
export const stateOf = (t: Tile, at: number): string =>
  t.isAsking ? 'needs you' : t.here ? `${t.here} working` : t.elsewhere.length ? `in ${(t.elsewhere[0] ?? '').replace(/^\d{4}-\d\d-\d\d-/, '') || 'another project'}` : t.lastAt === undefined ? 'idle' : `idle ${since(at - t.lastAt).replace(' ago', '').replace('just now', 'now')}`

/** The first of these that has the room, or else the last, cut. */
export const firstFit = (all: string[], size: number, room: number): string => all.find(s => widthOf(s, size) <= room * 1.03) ?? fit(all.at(-1) ?? '', size, room * 1.03)

/** A plan's bar is grey until it runs low; then amber and red say so. */
const toneOf = (level: 'low' | 'mid' | 'high', calm: string): string => (level === 'low' ? calm : level)
const barSvg = (x: number, y: number, w: number, h: number, percent: number, cls: string): string =>
  `<rect class="tr" x="${x}" y="${y}" width="${w.toFixed(1)}" height="${h}" rx="${h / 2}"/>${percent ? `<rect class="${cls}" x="${x}" y="${y}" width="${Math.max(h, (w * Math.min(100, percent)) / 100).toFixed(1)}" height="${h}" rx="${h / 2}"/>` : ''}`

/** The room between a box's edge and its words. */
const EDGE = 10
const tileSvg = (x: number, w: number, brand: Brand, t: Tile, p: ProviderLimits | undefined, at: number, look: Look): string => {
  const isOn = t.here > 0
  const inner = w - 2 * EDGE
  const k = 0.88
  const hasHead = w >= 88
  const state = stateOf(t, at)
  const rows = limitRows((p?.limits ?? []).filter(l => l.kind in SHORT), at)
  const kinds = (p?.limits ?? []).filter(l => l.kind in SHORT)
  const first = kinds.find(l => l.kind === 'five_hour' && l.resetsAt && Date.parse(l.resetsAt) > at)
  const left = first ? until(Date.parse(first.resetsAt!) - at) : ''
  const age = p ? ageOf(p, at) : ''
  const isStale = Boolean(p && needsMonitor(p, at))
  const foot = isStale ? OPEN_IT : age ? [`updated ${age}`, age, age.replace(' ago', '')] : left ? [`resets ${left}`, `↻ ${left}`, `↻ ${left.replace(' min', 'm')}`] : ['']
  const bars = rows
    .map((r, i) => {
      const y = 57 + i * 20
      return `${text(0, y, SHORT[kinds[i]!.kind]!, { size: 11, cls: 's' })}${text(inner, y, percentText(r.percent), { size: 11, weight: 600, cls: toneOf(r.level, 't'), end: true })}${barSvg(0, y + 4, inner, 3, r.percent, toneOf(r.level, 's'))}`
    })
    .join('')
  const told = rows.length ? `${bars}${text(0, 98, firstFit(foot, 11, inner), { size: 11, cls: isStale ? 'wait' : 'm' })}` : p?.runs ? `${text(0, 68, String(p.runs), { size: 20, weight: 600 })}${text(0, 84, firstFit([`${p.runs === 1 ? 'run' : 'runs'} this week`, 'this week'], 11, inner), { size: 11, cls: 's' })}${isStale ? text(0, 98, firstFit(OPEN_IT, 11, inner), { size: 11, cls: 'wait' }) : ''}` : text(0, 60, fit('no usage yet', 11, inner), { size: 11, cls: 'm' })
  // The boxes stay grey: the mark tells whose it is, and only what waits for the person has an edge.
  return `<g transform="translate(${x.toFixed(1)} ${TOP})"><rect class="card" width="${w.toFixed(1)}" height="${TILE_H}" rx="10"/>${t.isAsking ? `<rect class="wait-l" x=".75" y=".75" width="${(w - 1.5).toFixed(1)}" height="${TILE_H - 1.5}" rx="9.250" stroke-width="1.500"/>` : ''}
${!hasHead ? '' : look === 'icons' ? markOf(w - 10 - 16, 8, 1, brand, isOn) : headOf(w - 8 - 26 * k, 5, k, brand, isOn)}<g transform="translate(${EDGE} 0)">${text(0, 20, BRAND[brand].name, { size: 13, weight: 600 })}
${isOn ? `<circle class="${t.isAsking ? 'wait' : 'ok'} pulse" cx="3" cy="34.500" r="3"/>` : ''}${text(isOn ? 10 : 0, 38, firstFit(t.isAsking ? [state, 'asks you', 'asks'] : [state, state.replace('working', 'active').replace('idle ', '')], 11, isOn ? inner - 10 : inner), { size: 11, weight: isOn ? 600 : 400, cls: t.isAsking ? 'wait' : isOn ? 't' : 'm' })}${told}</g></g>`
}

/** One line, the three tiles, or the tiles with every window in full below. */
export type UsageSize = 'line' | 'tiles' | 'full'
const LINE_H = 38
/** Where the arrow stands that opens the one line again. */
export const FOLD_W = 26
export const unfoldSvg = (): string =>
  svg(FOLD_W, LINE_H, {}, fold(10, LINE_H / 2, false))

/** The switch beside the title: one small picture for each size, the present one lit. */
export const SIZES: { size: UsageSize; label: string }[] = [
  { size: 'line', label: 'One line' },
  { size: 'tiles', label: 'Three boxes' },
  { size: 'full', label: 'Every limit' },
]
export const SWITCH_X = PAD + 40
export const SWITCH_W = 24
export const SWITCH_H = 34
const ICON: Record<UsageSize, string> = {
  line: '<rect x="6" y="17" width="12" height="3" rx="1.500"/>',
  tiles: '<rect x="5.500" y="14" width="3.500" height="9" rx="1"/><rect x="10.250" y="14" width="3.500" height="9" rx="1"/><rect x="15" y="14" width="3.500" height="9" rx="1"/>',
  full: '<rect x="6" y="13" width="12" height="2.200" rx="1.100"/><rect x="6" y="17.400" width="12" height="2.200" rx="1.100"/><rect x="6" y="21.800" width="12" height="2.200" rx="1.100"/>',
}
export const switchSvg = (size: UsageSize, isOn: boolean): string =>
  svg(SWITCH_W, SWITCH_H, {}, `${isOn ? '<rect class="m" x="1" y="9" width="22" height="19" rx="5" opacity=".26"/>' : ''}<g class="${isOn ? 't' : 'm'}">${ICON[size]}</g>`)

/** A tool in the one line: its name (or its mark, where the names have no room), whether it is at work, and the window of its plan that is used the most. */
const cellSvg = (x: number, w: number, brand: Brand, t: Tile, p: ProviderLimits | undefined, at: number, hasName: boolean): string => {
  const most = limitRows((p?.limits ?? []).filter(l => l.kind in SHORT), at).sort((a, b) => b.percent - a.percent)[0]
  const value = most ? percentText(most.percent) : ''
  const isOn = t.here > 0
  return `<g transform="translate(${x.toFixed(1)} 0)"><circle class="${t.isAsking ? 'wait' : isOn ? 'ok' : 'm'}${isOn ? ' pulse' : ''}" cx="3" cy="17" r="3"${isOn ? '' : ' opacity=".5"'}/>${hasName ? text(11, 21, BRAND[brand].name, { size: 12, weight: 600, cls: isOn ? 't' : 's' }) : markOf(11, 11, 0.75, brand, isOn)}${value ? text(w, 21, value, { size: 12, weight: 600, cls: toneOf(most!.level, 't'), end: true }) : ''}${most ? barSvg(0, 25.5, w, 2.5, most.percent, toneOf(most.level, 's')) : ''}</g>`
}

/** The three LLMs side by side: who is at work, and how much of each plan is used. */
export const llmCard = (W: number, all: ProviderLimits[], tiles: Record<Brand, Tile>, at: number, look: UsageSize, art: Look = 'icons'): { source: string; height: number; alt: string } => {
  const forecast = outlook(all, at)
  const bar = W - 2 * PAD
  const brands = (['claude', 'codex', 'gemini'] as const).filter(b => b === 'claude' || tiles[b].here || tiles[b].elsewhere.length || tiles[b].lastAt || all.some(p => p.brand === b))
  const tileW = (W - TILE_GAP * (brands.length - 1)) / brands.length
  const isWide = look === 'full'
  const body = brands.map((b, i) => tileSvg(i * (tileW + TILE_GAP), tileW, b, tiles[b], all.find(p => p.brand === b), at, art))
  const alt = brands.map(b => `${BRAND[b].name}: ${stateOf(tiles[b], at)}${limitRows(all.find(p => p.brand === b)?.limits ?? [], at).map(r => `, ${r.name} ${percentText(r.percent)}`).join('')}${all.some(p => p.brand === b && needsMonitor(p, at)) ? ', open the Usage Monitor for fresh numbers' : ''}`)
  const colors = { ...LIMIT_COLOR, ok: GREEN, wait: AMBER, claude: BRAND.claude.color, codex: BRAND.codex.color, gemini: BRAND.gemini.color }
  const said = `LLMs. ${alt.join('. ')}${forecast ? `. ${forecast.text}` : ''}`
  if (look === 'line') {
    const cell = (W - FOLD_W - 24 - 18 * (brands.length - 1)) / brands.length
    // Either all have their names or none, so that they read alike.
    const hasNames = brands.every(b => widthOf(BRAND[b].name, 12) * 1.05 + widthOf('100%', 12) + 17 <= cell)
    const cells = brands.map((b, i) => cellSvg(FOLD_W + 4 + i * (cell + 18), cell, b, tiles[b], all.find(p => p.brand === b), at, hasNames))
    return { height: LINE_H, alt: said, source: svg(W, LINE_H, colors, `${slab(W, LINE_H, { top: true, bottom: true })}${cells.join('')}`) }
  }
  let y = TOP + TILE_H
  if (isWide) {
    y += TILE_GAP
    const from = y
    y += 7
    for (const p of all) {
      const { name } = BRAND[p.brand]
      const isStale = needsMonitor(p, at)
      const age = p.note ?? (ageOf(p, at) && `updated ${ageOf(p, at)}`)
      const room = bar - widthOf(name, 13) - 14
      const note = isStale ? firstFit([`${age}, open the Usage Monitor`, 'open the Usage Monitor'], 11, room) : age
      body.push(`${text(PAD, y + 15, name, { size: 13, weight: 600 })}${note ? text(W - PAD, y + 15, fit(note, 11, room), { size: 11, cls: isStale ? 'wait' : 'm', end: true }) : ''}`)
      y += LABEL_H
      for (const r of limitRows(p.limits, at)) {
        const value = percentText(r.percent)
        const name = PAD + widthOf(r.name, 12) * 1.05 + 8
        body.push(`${text(PAD, y + 14, r.name, { size: 12 })}${text(name, y + 14, fit(r.note, 12, W - PAD - name - widthOf(value, 12) - 10), { size: 12, cls: 'm' })}${text(W - PAD, y + 14, value, { size: 12, weight: 600, cls: toneOf(r.level, 't'), end: true })}${barSvg(PAD, y + 20, bar, 4, r.percent, toneOf(r.level, 's'))}`)
        y += ROW_H
      }
      y += 5
    }
    if (forecast) {
      wrap(forecast.text, 12, bar * 0.95, 2).forEach(l => {
        body.push(text(PAD, y + 11, l, { size: 12, weight: forecast.level === 'low' ? 400 : 600, cls: toneOf(forecast.level, 's') }))
        y += 17
      })
      y += 5
    }
    body.unshift(`<rect class="card" y="${from}" width="${W}" height="${y - from}" rx="10"/>`)
  }
  const room = W - PAD - 6 - (SWITCH_X + SIZES.length * SWITCH_W + 8)
  // Beside the switch there is room for the gist: "Gemini week: full in 20 h".
  const brief = (forecast?.short ?? '').replace(/^(\S+) (\w)/, (_, b, c) => `${b} ${c.toLowerCase()}`).replace(/≈ (\d+ [dh]) .*/, '$1').replace('≈ ', '')
  const verdict = !forecast ? '' : forecast.level === 'low' ? (widthOf('usage on track', 12) <= room ? 'usage on track' : '') : firstFit([brief, brief.replace(/^[^:]*: /, '')], 12, room)
  return {
    height: y,
    alt: said,
    source: svg(W, y, colors, `${text(PAD, 23.5, 'LLMs', { size: HEAD, weight: 600 })}${verdict && forecast ? text(W - PAD - 6, 23.5, verdict, { size: 12, weight: forecast.level === 'low' ? 400 : 600, cls: toneOf(forecast.level, 's'), end: true }) : ''}${body.join('')}`),
  }
}

/** Where the project is at: its name, how far, its own two sentences, what is under way and what comes next. */
export const projectCard = (W: number, r: Roadmap, p: Project | null, at: number, isWide: boolean, isRoomy: boolean): { source: string; height: number; alt: string } => {
  const w = W - 2 * PAD
  const percent = percentText(percentOf(r))
  const done = r.stretches.filter(s => s.state === 'fertig').length
  const body: string[] = [cardHead(W - PAD - 6, fit(p?.name || r.goal || 'Project', HEAD, w - widthOf(percent, 13) - 36), '', percent, 's', isWide)]
  // Each part fills as far as its own steps are done, so that the bar shows the same share as the number.
  // More parts than can be told apart are drawn as one bar.
  const isWhole = r.stretches.length > w / 4
  if (isWhole) body.push(`<rect class="tr" x="${PAD}" y="${HEAD_H}" width="${w}" height="${BAR}" rx="${BAR / 2}"/><rect class="ok" x="${PAD}" y="${HEAD_H}" width="${((w * percentOf(r)) / 100).toFixed(1)}" height="${BAR}" rx="${BAR / 2}"/>`)
  const n = Math.max(1, r.stretches.length)
  const gap = n > 20 ? 1 : 3
  const part = (w - gap * (n - 1)) / n
  const shareOf = (s: Stretch): number => (s.state === 'fertig' ? 1 : s.state === 'läuft' && s.steps.length ? s.steps.filter(x => x.isDone).length / s.steps.length : 0)
  if (!isWhole) r.stretches.forEach((s, i) => {
    const x = PAD + i * (part + gap)
    const rx = Math.min(BAR / 2, part / 2).toFixed(1)
    const fill = part * shareOf(s)
    body.push(`<rect class="tr" x="${x.toFixed(1)}" y="${HEAD_H}" width="${part.toFixed(1)}" height="${BAR}" rx="${rx}"/>${s.state === 'läuft' ? `<rect class="now" x="${x.toFixed(1)}" y="${HEAD_H}" width="${part.toFixed(1)}" height="${BAR}" rx="${rx}" opacity=".25"/>` : ''}${fill > 0 ? `<rect class="${s.state === 'fertig' ? 'ok' : 'now'}" x="${x.toFixed(1)}" y="${HEAD_H}" width="${Math.max(2, fill).toFixed(1)}" height="${BAR}" rx="${rx}"/>` : ''}`)
  })
  let y = HEAD_H + BAR + 16
  const told = `${done} of ${r.stretches.length} phases done`
  const age = p ? `updated ${since(at - p.at)}` : ''
  body.push(text(PAD, y, told, { size: 11, cls: 'm' }), age && widthOf(told, 11) + widthOf(age, 11) + 14 <= w ? text(W - PAD, y, age, { size: 11, cls: 'm', end: true }) : '')
  y += 8
  const say = wrap(p?.say ?? '', 13, w * 1.02, isRoomy ? 4 : 3).filter(Boolean)
  for (const l of say) {
    y += 17
    body.push(text(PAD, y - 2, l, { size: 13 }))
  }
  if (say.length) y += 6
  const near = [...r.stretches].sort((a, b) => Number(b.isNear ?? false) - Number(a.isNear ?? false)).filter(s => s.state === 'läuft' || s.state === 'abnahme')
  const line = (mark: string, title: string, note: string, right: string, cls: string, isCalm = false): void => {
    const rightW = right ? chipWidth(right) + 10 : 0
    const name = fit(title, 13, (w - 18 - rightW) * 1.02)
    const from = PAD + 18 + widthOf(name, 13) + 7
    const room = W - PAD - rightW - from
    body.push(`${mark}${isCalm ? text(PAD + 18, y + 15, name, { size: 13, cls: 's' }) : pair(PAD + 18, y + 15, [name, 't'], [note && room > 46 ? fit(note, 12, room) : '', 's', 12, 400], 13, 7)}${right ? (cls === 'wait' ? chip(W - PAD, y + 2, right, cls) : text(W - PAD, y + 15, right, { size: 12, cls: isCalm ? 'm' : 's', end: true })) : ''}`)
    y += 21
  }
  if (!isWide) {
    for (const s of near.slice(0, isRoomy ? 3 : 2)) {
      const cls = s.state === 'abnahme' ? 'wait' : 'now'
      const step = s.steps.find(x => x.isNow) ?? s.steps.find(x => !x.isDone)
      const through = s.steps.filter(x => x.isDone).length
      line(ring(PAD + 6, y + 10.5, s.steps.length ? through / s.steps.length : 0, cls, s === near[0]), s.name, step?.name ?? '', s.state === 'abnahme' ? 'waits for you' : s.steps.length ? `${through} of ${s.steps.length}` : '', cls)
    }
    if (!near.length && p?.now) line(ring(PAD + 6, y + 10.5, 0, 'ok', true), p.now, '', '', 'ok')
    const next = p?.next || r.stretches.find(s => s.state === 'offen')?.name || ''
    if (next) line(ring(PAD + 6, y + 10.5, 0, 'now'), next, '', 'next', 'now', true)
    y += 7
  } else y += 4
  return {
    height: Math.round(y),
    alt: `${p?.name || r.goal || 'Project'}, ${percent} done, ${done} of ${r.stretches.length} phases. ${p?.say ?? ''} ${near[0] ? `Now: ${near[0].name}.` : ''} ${p?.next ? `Next: ${p.next}` : ''}`,
    source: svg(W, Math.round(y), { ok: GREEN, now: CLAY, wait: AMBER }, `${slab(W, Math.round(y), { top: true, bottom: !isWide })}${body.join('')}`),
  }
}

const ASK_H = 45
const MOST_ASKED = 4
/** What waits for the person, each thing on its own line where there are several. */
export const askCard = (W: number, w: Waiting): { source: string; height: number } => {
  const button = Math.round(widthOf(w.button, 13) + 26)
  const all = w.items?.length ? w.items : [w.text]
  const total = w.total ?? all.length
  const told = total > MOST_ASKED ? [...all.slice(0, MOST_ASKED - 1), `and ${total - MOST_ASKED + 1} more`] : all
  const H = ASK_H + (told.length - 1) * 16
  const room = W - 2 * PAD - 16 - button
  return {
    height: H,
    source: svg(
      W,
      H,
      { a: AMBER },
      `${slab(W, H, { top: true, bottom: true })}
${text(PAD, 18.5, fit(w.title, 13, room), { size: 13, weight: 600, cls: 'a' })}${told.map((l, i) => text(PAD, 35 + i * 16, fit(l, 12, i === 0 || H < 60 ? room : W - 2 * PAD), { size: 12, cls: 's' })).join('')}
<rect x="${W - PAD - 6 - button}" y="8.500" width="${button}" height="28" rx="6" fill="#f3c14f"/><text x="${W - PAD - 6 - button / 2}" y="27" fill="#1f1e1d" font-size="13" font-weight="600" text-anchor="middle">${w.button}</text>`,
    ),
  }
}

const BELL = 'M10 3.200a4.600 4.600 0 0 0-4.600 4.600c0 3.900-1.700 5.200-1.700 5.200h12.600s-1.700-1.300-1.700-5.200A4.600 4.600 0 0 0 10 3.200zM8.400 15.600a1.800 1.800 0 0 0 3.200 0'
export const BELL_W = 44
export const bellSvg = (isOn: boolean): string =>
  svg(BELL_W, 34, isOn ? { a: CLAY } : {}, `${slab(BELL_W, 34, { top: true, left: false })}<g class="${isOn ? 'a' : 'm'}-l" transform="translate(5 9)" stroke-width="1.500" stroke-linecap="round" stroke-linejoin="round"><path d="${BELL}"/>${isOn ? '' : '<path d="M3.500 3.500l13 13"/>'}</g>`)

/** The switch between the two looks shows the one it changes to: a little face, or an icon in its box. */
export const LOOK_W = 30
export const lookSvg = (next: Look): string =>
  svg(LOOK_W, 34, {}, `${slab(LOOK_W, 34, { top: true, left: false, right: false })}<g transform="translate(5 9)">${next === 'figures'
    ? '<path class="m-l" d="M10 5V2.500" stroke-width="1.500" stroke-linecap="round"/><rect class="m-l" x="3" y="5" width="14" height="11.500" rx="3" stroke-width="1.500"/><circle class="m" cx="7.500" cy="10.500" r="1.300"/><circle class="m" cx="12.500" cy="10.500" r="1.300"/>'
    : '<rect class="m-l" x="2.500" y="3" width="15" height="14" rx="3.500" stroke-width="1.500"/><path class="m-l" d="M8 7.500L5.500 10 8 12.500M12 7.500l2.500 2.500-2.500 2.500" stroke-width="1.500" stroke-linecap="round" stroke-linejoin="round"/>'}</g>`)
