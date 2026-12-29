// The agents, grouped under their LLM: the shape (or the mark) tells which LLM it is, the color which job it does.
import type { Look } from '../snapshot'
import { ROLE, BRAND, figureIn, isBusy, restText } from '../vendor/agents'
import { AMBER, GREEN, PAD, RED, fit, slab, svg, text, ticking, widthOf } from '../vendor/draw'
import type { Brand, Mood, Role, Row, Tokens } from '../vendor/types'
import { burnText } from './model'
import type { Back } from './model'

const ICON: Record<Role, string> = {
  chef: '<path d="M3.500 8l4.500 4L12 5l4 7 4.500-4-1.700 10.500H5.200z"/>',
  suche: '<circle cx="10.500" cy="10.500" r="6"/><path d="M15 15l5.500 5.500"/>',
  code: '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.500 5l-3 14"/>',
  test: '<path d="M9 3.500h6M10 3.500V9.500L4.800 18.500a1.400 1.400 0 0 0 1.200 2h12a1.400 1.400 0 0 0 1.200-2L14 9.500V3.500M7.500 15h9"/>',
  plan: '<path d="M4 6.500L5.500 8 8 5M4 13l1.500 1.500L8 11.500M4 19.500L5.500 21 8 18M12 6.500h8M12 13h8M12 19.500h8"/>',
  design: '<path d="M4 20l1.200-5L16 4.200 19.800 8 9 18.800zM13.500 6.700l3.800 3.800"/>',
  grafik: '<path d="M4 5h16v14H4zM4 16.500l5-5 4 4 2.500-2.500 4.500 4.500"/><circle cx="15" cy="9" r="1.250"/>',
  ton: '<path d="M4 10.500v3M8 7v10M12 4v16M16 8v8M20 10.500v3"/>',
  text: '<path d="M5 6h14M5 12h14M5 18h8"/>',
  daten: '<path d="M4 20h16M6.500 16.500V12M12 16.500V5M17.500 16.500V9"/>',
  spiel: '<path d="M7.500 8h9a4.500 4.500 0 0 1 4.500 4.500V14a3 3 0 0 1-5.500 1.500h-7A3 3 0 0 1 3 14v-1.500A4.500 4.500 0 0 1 7.500 8zM8.500 10.500v3M7 12h3M16 12h.01"/>',
  technik: '<path d="M4 8h8.500M17.500 8H20M4 16h2.500M11.500 16H20"/><circle cx="15" cy="8" r="2.500"/><circle cx="9" cy="16" r="2.500"/>',
  allround: '<path d="M12 4v3.500M12 16.500V20M4 12h3.500M16.500 12H20M6.500 6.500L9 9M15 15l2.500 2.500M17.500 6.500L15 9M9 15l-2.500 2.500"/>',
}
/** A plain mark for each LLM, 16 by 16. */
const MARK: Record<Brand, string> = {
  claude: `<g class="b-l" stroke-width="2" stroke-linecap="round">${[0, 45, 90, 135].map(a => `<path d="M8 1.500V14.500" transform="rotate(${a} 8 8)"/>`).join('')}</g>`,
  codex: '<path class="b-l" d="M8 1.300l5.800 3.350v6.700L8 14.700l-5.800-3.350v-6.700zM5.600 6.400L7.600 8l-2 1.600M8.800 10h2" stroke-width="1.500" stroke-linecap="round" stroke-linejoin="round"/>',
  gemini: '<path class="b" d="M8 .5C8.700 5 11 7.300 15.500 8 11 8.700 8.700 11 8 15.500 7.300 11 5 8.700.5 8 5 7.300 7.300 5 8 .5z"/>',
}
export const markOf = (x: number, y: number, k: number, brand: Brand, isAwake: boolean): string =>
  `<g transform="translate(${x} ${y}) scale(${k})"${isAwake ? '' : ' opacity=".5"'}>${MARK[brand].replaceAll('class="b', `class="${brand}`)}</g>`

export const BACK_H = 30
/** When to come back, right under the card's name. */
export const backSvg = (W: number, b: Back): string => {
  const cls = b.isLate ? 'wait' : 'ok'
  const from = PAD + 21 + widthOf(b.text, 13) * 1.03 + 9
  const room = W - PAD - from - widthOf(b.rest, 12) * 1.03 - 10
  return svg(W, BACK_H, { ok: GREEN, wait: AMBER }, `${slab(W, BACK_H)}<circle class="${cls}-l" cx="${PAD + 7}" cy="11.500" r="6" stroke-width="1.500"/><path class="${cls}-l" d="M${PAD + 7} 8.200v3.500l2.300 1.500" stroke-width="1.500" stroke-linecap="round" stroke-linejoin="round"/>
${text(PAD + 21, 16, b.text, { size: 13, weight: 600 })}${b.note && room > 60 ? text(from, 16, fit(b.note, 12, room), { size: 12, cls: 'm' }) : ''}${text(W - PAD, 16, b.rest, { size: 12, cls: b.isLate ? 'wait' : 's', end: true })}`)
}

/** The first group stands right under the card's name, the others under a line. */
export const groupHeight = (isFirst: boolean): number => (isFirst ? 23 : 31)
/** The head of a group: whose agents these are, how many, what they used together, and with which model where they all have the same. */
export const groupSvg = (W: number, brand: Brand, count: number, model: string, isFirst: boolean, burnt?: Tokens): string => {
  const name = BRAND[brand].name
  const from = PAD + 21 + widthOf(name, 12) + 7 + (count > 1 ? widthOf(String(count), 12) + 9 : 0)
  const total = burnText(burnt)
  const said = fit(model, 11, W / 2)
  const room = W - PAD - (said ? widthOf(said, 11) + 10 : 0) - from
  const burn = [`${total} tokens`, total].find(x => total && widthOf(x, 11) <= room) ?? ''
  const H = groupHeight(isFirst)
  const y = H - 8
  return svg(W, H, { [brand]: BRAND[brand].color }, `${slab(W, H)}${isFirst ? '' : `<path class="ln" d="M${PAD} 3.500H${W - PAD}" stroke-width="1"/>`}${markOf(PAD, y - 11.5, 0.875, brand, true)}
${text(PAD + 21, y, name, { size: 12, weight: 600, cls: 's' })}${count > 1 ? text(PAD + 21 + widthOf(name, 12) + 7, y, String(count), { size: 12, cls: 'm' }) : ''}${burn ? text(from, y, burn, { size: 11, cls: 'm' }) : ''}${said ? text(W - PAD, y, said, { size: 11, cls: 'm', end: true }) : ''}`)
}

export const AGENT_H = 58
const BOX: Record<Look, { w: number; h: number; y: number }> = { figures: { w: 66, h: 50, y: 4 }, icons: { w: 38, h: 38, y: 5 } }
export const boxWidth = (look: Look): number => PAD + BOX[look].w + 11

/** The agent's own picture: a character in the color of its job, or its job's icon. */
export const agentBox = (look: Look, role: Role, mood: Mood, brand: Brand): string => {
  const { w, h, y } = BOX[look]
  const W = boxWidth(look)
  const isAsleep = mood === 'schläft'
  const badge = { fragt: 'wait', fertig: 'ok', fehler: 'bad' }[mood as string]
  const inner = look === 'figures'
    ? figureIn(role, mood, brand)
    : `<g class="a-l" transform="translate(${(w - 22) / 2} ${(h - 22) / 2}) scale(.917)" stroke-width="1.900" stroke-linecap="round" stroke-linejoin="round">${ICON[role]}</g>${badge ? `<circle class="card" cx="${w - 3}" cy="${h - 3}" r="7.500"/><circle class="${badge}${mood === 'fragt' ? ' pulse' : ''}" cx="${w - 3}" cy="${h - 3}" r="5"/>` : isAsleep ? '' : `<circle class="card" cx="${w - 3}" cy="${h - 3}" r="6.500"/><circle class="a pulse" cx="${w - 3}" cy="${h - 3}" r="4"/>`}`
  return svg(W, AGENT_H, { a: ROLE[role].color, wait: AMBER, ok: GREEN, bad: RED }, `${slab(W, AGENT_H, { right: false })}<g transform="translate(${PAD} ${y})"${isAsleep && look === 'icons' ? ' opacity=".5"' : ''}><rect class="a" width="${w}" height="${h}" rx="9" opacity=".17"/>${inner}</g>`)
}

/** The least room a name keeps beside the numbers. */
const NAME = 58
/** Its name, tokens and clock, what it is for, what it does right now and how long it still needs. */
export const agentWords = (W: number, d: Row, model: string): string => {
  const w = W - PAD
  const tone = { fertig: 'ok', fehler: 'bad', fragt: 'wait' }[d.mood as string]
  const rest = { fertig: 'done', fehler: 'stopped', fragt: '', schläft: '' }[d.mood as string] ?? (d.rest.ms === undefined ? '' : restText(d.rest))
  const share = d.rest.share
  const clockW = d.clock ? widthOf(d.clock, 11) + 10 : 0
  const full = d.name || 'Helper'
  const count = burnText(d.tokens)
  const burn = !count || w - clockW - widthOf(count, 11) - 10 < NAME ? '' : widthOf(full, 13) + widthOf(`${count} tokens`, 11) + 12 + clockW <= w ? `${count} tokens` : count
  const burnW = burn ? widthOf(burn, 11) + 10 : 0
  const name = fit(full, 13, w - clockW - burnW)
  const restW = rest ? widthOf(rest, 11) + 10 : 0
  const side = model && widthOf(name, 13) + widthOf(model, 11) + 14 + clockW + burnW <= w ? model : ''
  const bar = !isBusy(d) || d.mood === 'fragt' ? '' : `<rect class="tr" y="51" width="${w}" height="2.500" rx="1.250"/>${share === undefined ? `<clipPath id="b"><rect y="51" width="${w}" height="2.500" rx="1.250"/></clipPath><g clip-path="url(#b)"><rect class="a glide" y="51" width="${Math.round(w * 0.3)}" height="2.500" rx="1.250"/></g>` : `<rect class="a" y="51" width="${Math.max(2.5, w * Math.min(1, share)).toFixed(1)}" height="2.500" rx="1.250"/>`}`
  return svg(W, AGENT_H, { a: ROLE[d.role].color, ok: GREEN, bad: RED, wait: AMBER },
    `<style>.glide{animation:gl 2s ease-in-out infinite}@keyframes gl{from{transform:translateX(-${Math.round(w * 0.3)}px)}to{transform:translateX(${w}px)}}@media (prefers-reduced-motion:reduce){.glide{animation:none}}</style>${slab(W, AGENT_H, { left: false })}
${text(0, 14.5, name, { size: 13, weight: 600 })}${burn ? text(w - clockW, 14.5, burn, { size: 11, cls: 's', end: true }) : ''}${side ? text(w - clockW - burnW, 14.5, side, { size: 11, cls: 'm', end: true }) : ''}${d.ticks === undefined ? text(w, 14.5, d.clock, { size: 11, cls: 'm', end: true }) : ticking(w, 14.5, d.ticks, { size: 11, cls: 'm', end: true })}
${text(0, 30, fit(d.doing, 12, w * 1.03), { size: 12, cls: d.mood === 'fragt' ? 'wait' : 't', weight: d.mood === 'fragt' ? 600 : 400 })}
${text(0, 45, fit(d.note, 12, (w - restW) * 1.03), { size: 12, cls: 'm' })}${rest ? text(w, 45, rest, { size: 11, weight: tone ? 600 : 400, cls: tone ?? 'm', end: true }) : ''}${bar}`)
}
