// The panel. Every card is made of drawings laid edge to edge; a drawing is only replaced when it changed, so that the
// figures move on undisturbed.
import type { FromPanel, Prefs, Snapshot, ToPanel } from '../snapshot'
import { FOOT_H, ITEM_H, PILL_H, footSvg, headSvg, ideaSvg, isBusy, isLingering, itemSvg, nameOfAgent, noteSvg, pillSvg, roleName, rowAlt, stateText, stepSvg } from '../vendor/agents'
import type { Line } from '../vendor/agents'
import { FONT, HEAD, HEAD_H, PAD, REDRAW, measureWith, modelName, nameOf, setTheme, slab, svg, time, widthOf } from '../vendor/draw'
import { GAP, shareOut } from '../vendor/layout'
import { CARDS, SHIFT_W, moved, orderIn, shiftArrows } from '../vendor/order'
import { wayAlt, wayCard } from '../vendor/roadmap'
import type { Call, CardId } from '../vendor/types'
import { BELL_W, FOLD_W, LOOK_W, SIZES, SWITCH_H, SWITCH_W, SWITCH_X, askCard, bellSvg, firstFit, llmCard, lookSvg, projectCard, switchSvg, unfoldSvg } from './cards'
import type { UsageSize } from './cards'
import { WINDOW_H, sortedWindows, todayCard, windowSvg, windowTime, windowsTold } from './more'
import { AGENT_H, BACK_H, backSvg, agentBox, agentWords, boxWidth, groupHeight, groupSvg } from './crew'
import { agentsOf, backOf, burnText, burnTold, crewOf, freshIn, ideasOf } from './model'

declare const acquireVsCodeApi: () => { postMessage(m: FromPanel): void; getState(): any; setState(s: unknown): void }
const vscode = acquireVsCodeApi()
const root = document.getElementById('panel')!

const pen = document.createElement('canvas').getContext('2d')
if (pen) {
  pen.font = `600 100px ${FONT}`
  measureWith(ch => pen.measureText(ch).width / 100)
}

let snapshot: Snapshot | null = null
let prefs: Prefs = { order: CARDS, isLoud: false, look: 'icons' }
const kept = vscode.getState() ?? {}
let isNextWide: boolean = kept.isNextWide ?? false
let selected: string = kept.selected ?? ''
let isWorkWide: boolean = kept.isWorkWide ?? false
let isWayWide: boolean = kept.isWayWide ?? false
const sizeIn = (x: unknown): UsageSize => SIZES.find(s => s.size === x)?.size ?? 'tiles'
let usage: UsageSize = sizeIn(kept.usage)
/** The larger size last used, to which the one line opens. */
let opened: UsageSize = kept.opened === 'full' ? 'full' : 'tiles'
let isIdeasWide: boolean = kept.isIdeasWide ?? false
let picked = new Set<string>()
let discarded = new Set<string>(kept.discarded ?? [])
let leafed = ''
let drawnAt = 0
const sizes = new Map<string, { width: number; height: number }>()
const remember = (): void => {
  discarded = new Set([...discarded].slice(-60))
  vscode.setState({ isNextWide, selected, isWorkWide, isWayWide, usage, opened, isIdeasWide, discarded: [...discarded] })
}

/** One piece of a card. */
type Piece = { key: string; svg?: string; picture?: string; alt: string; w: number; h: number; press?: () => void; label?: string; isShift?: boolean; at?: { right?: number; left?: number; top: number } }
type Line_ = { key: string; pieces: Piece[] }
type Card = { id: CardId; height: number; lines: Line_[]; over?: Piece[] }

// --- drawing on the page, keeping what is the same -------------------------------

const elements = new Map<string, HTMLElement>()
const actions = new Map<string, () => void>()
let used = new Set<string>()

const element = (key: string, tag: string, parent: HTMLElement, place: number): HTMLElement => {
  used.add(key)
  let e = elements.get(key)
  if (!e || e.tagName.toLowerCase() !== tag) {
    e?.remove()
    e = document.createElement(tag)
    elements.set(key, e)
    if (tag === 'button') {
      e.setAttribute('type', 'button')
      e.addEventListener('click', () => actions.get(key)?.())
    }
  }
  if (parent.children[place] !== e) parent.insertBefore(e, parent.children[place] ?? null)
  return e
}
const set = (e: HTMLElement, name: string, value: string): void => {
  if (e.getAttribute(name) !== value) e.setAttribute(name, value)
}

const sources = new WeakMap<HTMLElement, string>()
const drawPiece = (p: Piece, parent: HTMLElement, place: number): void => {
  const holder = p.press ? element(`b:${p.key}`, 'button', parent, place) : element(`d:${p.key}`, 'div', parent, place)
  holder.className = p.isShift ? 'piece over shift' : p.at ? 'piece over' : 'piece'
  holder.style.width = `${p.w}px`
  holder.style.height = `${p.h}px`
  if (p.at) {
    holder.style.top = `${p.at.top}px`
    holder.style.right = p.at.right === undefined ? '' : `${p.at.right}px`
    holder.style.left = p.at.left === undefined ? '' : `${p.at.left}px`
  }
  if (p.press) {
    actions.set(`b:${p.key}`, p.press)
    set(holder, 'aria-label', p.label ?? p.alt)
    set(holder, 'title', p.label ?? '')
  }
  const img = element(`i:${p.key}`, 'img', holder, 0) as HTMLImageElement
  img.draggable = false
  set(img, 'alt', p.press ? '' : p.alt)
  const source = p.picture ?? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(p.svg ?? '')}`
  if (sources.get(img) !== source) {
    sources.set(img, source)
    img.src = source
  }
  img.className = p.picture ? 'photo' : ''
}

const drawCards = (cards: Card[]): void => {
  const focus = [...elements].find(([, e]) => e === document.activeElement)?.[0]
  used = new Set()
  actions.clear()
  cards.forEach((card, i) => {
    const box = element(`c:${card.id}`, 'section', root, i)
    box.className = 'card'
    box.style.height = `${card.height}px`
    card.lines.forEach((line, j) => {
      const row = element(`l:${line.key}`, 'div', box, j)
      row.className = 'line'
      line.pieces.forEach((p, k) => drawPiece(p, row, k))
    })
    ;(card.over ?? []).forEach((p, k) => drawPiece(p, box, card.lines.length + k))
  })
  for (const [key, e] of elements)
    if (!used.has(key)) {
      e.remove()
      elements.delete(key)
    }
  // Moving an element takes the focus from it.
  if (focus && elements.get(focus) !== document.activeElement) elements.get(focus)?.focus()
}

// --- what the cards say ------------------------------------------------------------

const MARK: Record<Call['state'], string> = { läuft: '●', ok: '✓', fehler: '✗', abgelehnt: '⊘' }

const draw = (): void => {
  if (!snapshot) return
  const s = snapshot
  const at = Date.now()
  const art = prefs.look
  drawnAt = at
  const W = Math.max(220, Math.min(720, Math.floor(root.clientWidth)))
  const redraw = (): void => {
    remember()
    draw()
  }
  const { rows, hidden, work, idle, count, shown, tiles, asking, burnt } = crewOf(s, at)
  const all = agentsOf(s)

  // Usage limits
  const limits = llmCard(W, s.limits, tiles, at, usage, art)
  const show = (size: UsageSize): void => {
    usage = size
    if (size !== 'line') opened = size
    redraw()
  }
  const ask = s.waiting && askCard(W, s.waiting)

  // What a click on a figure tells
  const noteOf = (id: string): { lines: Line_[]; height: number } => {
    const session = s.sessions.find(x => x.id === id)
    const agent = all.find(a => a.id === id)
    if (!session && !agent) return { lines: [], height: 0 }
    const calls = (session ? session.recent : agent?.recent) ?? []
    const model = modelName(session?.model ?? agent?.model ?? '')
    const tokens = session ? session.tokens : agent?.tokens
    const made = session ? session.status.calls : (agent?.calls ?? 0)
    const lines: Line[] = [
      { text: (session ? session.status.prompt : agent?.task) || 'No task text known.', most: 8 },
      { text: [model, `${made} ${made === 1 ? 'call' : 'calls'}`].filter(Boolean).join(', '), look: 'dim' },
      ...(burnTold(tokens) ? [{ text: burnTold(tokens), look: 'dim' as const, most: 3 }] : []),
      ...(agent?.report ? [{ text: `Result: ${agent.report}`, most: 8 }] : []),
      ...[...calls].reverse().map((c): Line => ({
        text: `${[MARK[c.state], nameOf(c.tool), c.detail].filter(Boolean).join(' ')}${c.endedAt !== undefined ? `, ${time(c.endedAt - c.startedAt)}` : ''}`,
        look: ({ läuft: 'now', ok: 'dim', fehler: 'bad', abgelehnt: 'wait' } as const)[c.state],
      })),
    ]
    const note = noteSvg(W, lines)
    const label = session ? 'Open conversation' : agent?.answer ? 'Open report' : ''
    return {
      height: note.height + (label ? PILL_H : 0),
      lines: [
        { key: `note-${id}`, pieces: [{ key: `note-${id}`, svg: note.source, alt: lines.map(l => l.text).join('. '), w: W, h: note.height }] },
        ...(label ? [{ key: `view-${id}`, pieces: [{ key: `view-${id}`, svg: pillSvg(W, label), alt: label, label, w: W, h: PILL_H, press: () => vscode.postMessage({ type: session ? 'open-session' : 'open-report', id }) }] }] : []),
      ],
    }
  }
  const look = (id: string) => () => {
    selected = selected === id ? '' : id
    redraw()
  }

  // Suggestions
  const ideas = ideasOf(s, shown, nameOfAgent).filter(x => !discarded.has(x.id))
  picked = new Set([...picked].filter(id => ideas.some(x => x.id === id)))
  const offered = ideas.map(x => ({ ...x, isPicked: picked.has(x.id), ...ideaSvg(W, { ...x, isPicked: picked.has(x.id) }) }))
  const ideasHeight = !offered.length ? 0 : !isIdeasWide ? HEAD_H + FOOT_H : HEAD_H + offered.reduce((n, x) => n + x.height, 0) + PILL_H + FOOT_H

  // How the height is shared out
  const ticked = work.done.filter(x => x.state === 'fertig').length
  const missed = work.done.filter(x => x.state !== 'fertig')
  const behind = isWorkWide ? work.done.slice(-30) : missed
  const groups = (['claude', 'codex', 'gemini'] as const).flatMap(brand => {
    const own = rows.filter(r => (r.brand ?? 'claude') === brand)
    const models = [...new Set(own.map(r => r.model).filter(Boolean))]
    // Told where it is more than what the lines beneath say one by one.
    const total = own.some(r => freshIn(r.tokens) === freshIn(burnt[brand])) ? undefined : burnt[brand]
    return own.length ? [{ brand, own, total, model: models.length === 1 ? models[0]! : '' }] : []
  })
  const working = rows.filter(r => isBusy(r) && r.mood !== 'fragt').length + hidden
  const said = [working && `${working} working`, asking && `${asking} waiting for you`, idle && `${idle} idle`].filter(Boolean).join(', ') || 'nobody at work'
  const brief = firstFit([said, said.replace(' for you', ''), asking ? `${asking} waiting` : `${working} working`], 12, W - LOOK_W - BELL_W - PAD - widthOf('Agents', HEAD) * 1.02 - 9)
  const isNoted = rows.some(d => d.id === selected) || behind.some(x => x.agentId !== undefined && x.agentId === selected)
  const noted = isNoted ? noteOf(selected).height : 0
  const next = isNextWide ? work.next.slice(0, 30) : []
  const folds = (work.next.length ? 1 : 0) + (ticked ? 1 : 0)
  const back = backOf(shown, asking, at)
  const fixed = HEAD_H + (back ? BACK_H : 0) + groups.reduce((n, _, i) => n + groupHeight(i === 0), 0) + rows.length * AGENT_H + (folds || behind.length ? 6 : 0) + (folds + behind.length + next.length + (hidden ? 1 : 0)) * ITEM_H + FOOT_H + noted

  const pictures = s.pictures
  const index = Math.max(0, pictures.findIndex(p => p.path === leafed))
  const picture = pictures[index]
  const size = picture && sizes.get(picture.uri)
  const full = picture ? Math.round(size ? Math.min(W * 0.625, (W * size.height) / size.width) : W * 0.5625) : 0
  const whole = s.roadmap && isWayWide ? wayCard(W, s.roadmap, 'all', true) : null
  const ways = s.roadmap ? (isWayWide ? [true] : [true, false]).map(isRoomy => projectCard(W, s.roadmap!, s.project, at, isWayWide, isRoomy)) : []
  const wholeHeight = whole?.height ?? 0
  const windows = s.windows.length > 1 ? sortedWindows(s.windows) : []
  const windowsHeight = windows.length ? HEAD_H + windows.length * WINDOW_H + FOOT_H : 0
  const today = s.today && todayCard(W, s.today, at)
  const heights = [windowsHeight, today?.height ?? 0, limits.height, ask?.height ?? 0, fixed, ideasHeight].filter(h => h > 0)
  const others = heights.reduce((n, h) => n + h, 0) + GAP * (heights.length + (picture ? 1 : 0) + (ways.length ? 1 : 0) + 1)
  const room = window.innerHeight
  const share = isWayWide ? { picture: full, way: 0 } : shareOut(room - others, full, ways.map(c => c.height))
  const way = ways[share.way]

  // Agents
  const one = (key: string, svg: string, h: number, alt: string, press?: () => void, label?: string): Line_ => ({ key, pieces: [{ key, svg, alt, w: W, h, ...(press && { press, label: label ?? alt }) }] })
  const other = art === 'icons' ? 'figures' : 'icons'
  const agentLines: Line_[] = [
    {
      key: 'agents-head',
      pieces: [
        { key: 'agents-head', svg: headSvg(W - LOOK_W - BELL_W, 'Agents', '', { note: brief, isOpen: true }), alt: `Agents: ${said}. ${count}`, w: W - LOOK_W - BELL_W, h: HEAD_H },
        { key: 'look', svg: lookSvg(other), alt: '', label: other === 'figures' ? 'Show characters' : 'Show icons', w: LOOK_W, h: HEAD_H, press: () => vscode.postMessage({ type: 'look', look: other }) },
        { key: 'bell', svg: bellSvg(prefs.isLoud), alt: '', label: prefs.isLoud ? 'Turn the tone off' : 'Turn the tone on', w: BELL_W, h: HEAD_H, press: () => vscode.postMessage({ type: 'chime' }) },
      ],
    },
  ]
  if (back) agentLines.push(one('back', backSvg(W, back), BACK_H, [back.text, back.rest, back.note].filter(Boolean).join(', ')))
  const boxW = boxWidth(art)
  groups.forEach(({ brand, own, model, total }, i) => {
    agentLines.push(one(`group-${brand}`, groupSvg(W, brand, own.length, model, i === 0, total), groupHeight(i === 0), `${brand}: ${own.length}${total ? `, ${burnText(total)} tokens together` : ''}`))
    for (const d of own) {
      const press = d.id === 'nobody' ? undefined : look(d.id)
      const told = `${rowAlt(d)}${burnText(d.tokens) ? `, ${burnText(d.tokens)} tokens` : ''}`
      agentLines.push({
        key: `row-${d.id}`,
        pieces: [
          { key: `figure-${d.id}`, svg: agentBox(art, d.role, d.mood, brand), alt: roleName(d.role), w: boxW, h: AGENT_H, ...(press && { press, label: `${told}. Details` }) },
          { key: `words-${d.id}`, svg: agentWords(W - boxW, d, model ? '' : (d.model ?? '')), alt: told, w: W - boxW, h: AGENT_H, ...(press && { press, label: told }) },
        ],
      })
      if (d.id === selected) agentLines.push(...noteOf(d.id).lines)
    }
  })
  if (hidden) agentLines.push(one('hidden', itemSvg(W, { title: `${hidden} more`, state: 'offen' }), ITEM_H, `${hidden} more`))
  if (folds || behind.length) agentLines.push(one('gap', svg(W, 6, {}, slab(W, 6)), 6, ''))
  if (work.next.length)
    agentLines.push(
      one('next', itemSvg(W, { title: `${work.next.length} to do`, state: 'offen', isOpen: isNextWide }), ITEM_H, `${work.next.length} to do`, () => {
        isNextWide = !isNextWide
        redraw()
      }, isNextWide ? 'Hide what is to do' : 'Show what is to do'),
      ...next.map(x => one(x.id, stepSvg(W, x.title), ITEM_H, `${x.title}: ${stateText(x.state)}`)),
    )
  if (ticked)
    agentLines.push(
      one('done', itemSvg(W, { title: `${ticked} done`, state: 'fertig', isOpen: isWorkWide }), ITEM_H, `${ticked} done`, () => {
        isWorkWide = !isWorkWide
        redraw()
      }, isWorkWide ? 'Hide what is done' : 'Show all that is done'),
    )
  behind.forEach((x, i) => {
    const { agentId } = x
    const count = burnText(all.find(y => y.id === agentId)?.tokens)
    const right = [count && (W < 300 ? count : `${count} tokens`), x.clock].filter(Boolean).join(', ')
    agentLines.push(one(`done-${x.id}-${i}`, x.state === 'fertig' ? stepSvg(W, x.title, right) : itemSvg(W, { ...x, right }), ITEM_H, `${x.title}: ${stateText(x.state)}`, agentId === undefined ? undefined : look(agentId), `${x.title}: details`))
    if (agentId !== undefined && agentId === selected) agentLines.push(...noteOf(agentId).lines)
  })
  agentLines.push(one('agents-foot', footSvg(W), FOOT_H, ''))

  const TAKE_W = 160
  const cards: Record<CardId, Card | null> = {
    windows: windows.length
      ? {
          id: 'windows',
          height: windowsHeight,
          lines: [
            one('windows-head', headSvg(W, 'Windows', '', { note: firstFit([windowsTold(windows), windowsTold(windows).split(',')[0]!], 12, W - 2 * PAD - 10 - widthOf('Windows', HEAD) * 1.02 - 9) }), HEAD_H, `Windows: ${windowsTold(windows)}`),
            ...windows.map(r => {
              const told = [r.name, { ask: '', done: r.end?.isFailed ? 'stopped with an error' : 'finished', work: 'working', idle: 'idle' }[r.state], r.text, windowTime(r, at)].filter(Boolean).join(', ')
              return one(`window-${r.id}`, windowSvg(W, r, at), WINDOW_H, told, r.isHere || !r.canOpen ? undefined : () => vscode.postMessage({ type: 'open-window', id: r.id }), `${told}. Go to this window`)
            }),
            one('windows-foot', footSvg(W), FOOT_H, ''),
          ],
        }
      : null,
    today: today && { id: 'today', height: today.height, lines: [one('today', today.source, today.height, today.alt)] },
    limits: { id: 'limits', height: limits.height, lines: [one('limits', limits.source, limits.height, limits.alt, () => {
      show(usage === 'line' ? opened : usage === 'tiles' ? 'full' : 'tiles')
    }, `${limits.alt}. ${usage === 'full' ? 'Show less' : usage === 'line' ? 'Show more' : 'Show every limit and its reset'}`)],
      over: usage === 'line'
        ? [{ key: 'unfold', svg: unfoldSvg(), alt: '', label: 'Show more', w: FOLD_W, h: limits.height, at: { left: 0, top: 0 }, press: () => show(opened) }]
        : SIZES.map(({ size, label }, i): Piece => ({ key: `size-${size}`, svg: switchSvg(size, size === usage), alt: '', label: `${label}${size === usage ? ' (showing)' : ''}`, w: SWITCH_W, h: SWITCH_H, at: { left: SWITCH_X + i * SWITCH_W, top: 0 }, press: () => show(size) })),
    },
    ask: s.waiting && ask && { id: 'ask', height: ask.height, lines: [one('ask', ask.source, ask.height, `${s.waiting.title}: ${s.waiting.text}`, () => vscode.postMessage({ type: 'waiting', title: s.waiting!.title, text: s.waiting!.text }), `${s.waiting.title}: ${s.waiting.text}. ${s.waiting.button}`)] },
    agents: { id: 'agents', height: fixed, lines: agentLines },
    ideas: offered.length
      ? {
          id: 'ideas',
          height: ideasHeight,
          lines: [
            one('ideas-head', headSvg(W, 'Suggestions', '', { note: `${ideas.length} from the agents`, isUnfolded: isIdeasWide }), HEAD_H, `${ideas.length} suggestions from the agents`, () => {
              isIdeasWide = !isIdeasWide
              redraw()
            }, isIdeasWide ? 'Hide the suggestions' : 'Review the suggestions'),
            ...(isIdeasWide ? [...offered.map(x =>
              one(`idea-${x.id}`, x.source, x.height, `${x.text} ${x.from}`, () => {
                if (!picked.delete(x.id)) picked.add(x.id)
                draw()
              }, `${x.isPicked ? 'Chosen' : 'Choose'}: ${x.text}`),
            ),
            {
              key: 'ideas-buttons',
              pieces: [
                {
                  key: 'ideas-clear', alt: 'Discard', label: 'Discard all', w: picked.size ? W - TAKE_W : W, h: PILL_H,
                  svg: pillSvg(picked.size ? W - TAKE_W : W, 'Discard', { right: picked.size === 0 }),
                  press: () => {
                    for (const x of ideas) discarded.add(x.id)
                    redraw()
                  },
                },
                ...(picked.size
                  ? [{
                      key: 'ideas-take', alt: 'Copy for Claude', label: 'Copy the chosen ones for Claude', w: TAKE_W, h: PILL_H,
                      svg: pillSvg(TAKE_W, 'Copy for Claude', { isMain: true, isEnd: true, left: false }),
                      press: () => {
                        const taken = ideas.filter(x => picked.has(x.id))
                        vscode.postMessage({ type: 'suggestions', texts: taken.map(x => x.text) })
                        for (const x of taken) discarded.add(x.id)
                        redraw()
                      },
                    }]
                  : []),
              ],
            } as Line_] : []),
            one('ideas-foot', footSvg(W), FOOT_H, ''),
          ],
        }
      : null,
    photo: picture
      ? {
          id: 'photo',
          height: share.picture,
          lines: [{ key: 'photo', pieces: [{ key: 'photo', picture: picture.uri, alt: 'Project picture', label: `Open ${picture.path.split(/[\\/]/).slice(-2).join('/')}`, w: W, h: share.picture, press: () => vscode.postMessage({ type: 'open-picture', path: picture.path }) }] }],
          over: [
            ...(pictures.length > 1 ? [{ key: 'photo-count', alt: `Picture ${index + 1} of ${pictures.length}`, w: 52, h: 20, at: { right: 8, top: share.picture - 28 }, svg: `<svg xmlns="http://www.w3.org/2000/svg" width="52" height="20" font-family="'Segoe UI',sans-serif" font-size="11" text-anchor="middle"><rect width="52" height="20" rx="10" fill="#141413" fill-opacity=".72"/><text x="26" y="14" fill="#fff">${index + 1} / ${pictures.length}</text></svg>` }] : []),
            ...([-1, 1] as const).flatMap((by): Piece[] => {
              const to = pictures[index + by]
              if (!to) return []
              return [{
                key: `photo-${by}`, alt: '', label: by < 0 ? 'Newer picture' : 'Older picture', w: 46, h: 46, at: { [by < 0 ? 'left' : 'right']: 0, top: Math.round(share.picture / 2 - 23) },
                svg: `<svg xmlns="http://www.w3.org/2000/svg" width="46" height="46"><g transform="translate(8 8)"><circle cx="15" cy="15" r="14.500" fill="#141413" fill-opacity=".62"/><path d="${by < 0 ? 'M17 9.500l-5.500 5.500 5.500 5.500' : 'M13 9.500l5.500 5.500-5.500 5.500'}" fill="none" stroke="#fff" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/></g></svg>`,
                press: () => {
                  leafed = index + by === 0 ? '' : to.path
                  draw()
                },
              }]
            }),
          ],
        }
      : null,
    way: s.roadmap && way
      ? { id: 'way', height: way.height + wholeHeight, lines: [one('way', way.source, way.height, way.alt, () => {
          isWayWide = !isWayWide
          redraw()
        }, `${way.alt} ${isWayWide ? 'Show less' : 'Show all phases'}`), ...(whole ? [one('whole', whole.source, whole.height, wayAlt(s.roadmap))] : [])] }
      : null,
  }
  const order = orderIn(prefs.order)
  const ids = order.filter(id => cards[id])
  const NAMES: Record<CardId, string> = { limits: 'LLMs and usage', ask: 'Waiting for you', agents: 'Agents', ideas: 'Suggestions', photo: 'Project picture', way: 'Project', windows: 'Windows', today: 'Today' }
  drawCards(
    ids.map((id, i) => {
      const card = cards[id]!
      let top = 0
      const arrows = shiftArrows(id, card.height, i, ids.length).map(({ by, height, source }): Piece => {
        const p = {
          key: `shift-${id}-${by}`, svg: source, alt: '', label: `${NAMES[id]}: move ${by < 0 ? 'up' : 'down'}`, w: SHIFT_W, h: height, isShift: true, at: { right: 0, top },
          press: () => {
            prefs = { ...prefs, order: moved(order, ids, id, ids.indexOf(id) + by) }
            vscode.postMessage({ type: 'order', order: prefs.order })
            draw()
          },
        }
        top += height
        return p
      })
      return { ...card, over: [...(card.over ?? []), ...arrows] }
    }),
  )

  // A picture's own size is known once it has loaded.
  if (picture && !size) {
    const probe = new Image()
    probe.onload = () => {
      sizes.set(picture.uri, { width: probe.naturalWidth || 16, height: probe.naturalHeight || 9 })
      draw()
    }
    probe.onerror = () => sizes.set(picture.uri, { width: 16, height: 9 })
    probe.src = picture.uri
  }
}

window.addEventListener('message', (e: MessageEvent<ToPanel>) => {
  if (e.data?.type !== 'snapshot') return
  if (e.data.snapshot.pictures[0]?.path !== snapshot?.pictures[0]?.path) leafed = ''
  snapshot = e.data.snapshot
  for (const uri of sizes.keys()) if (!snapshot.pictures.some(p => p.uri === uri)) sizes.delete(uri)
  prefs = e.data.prefs
  const look = getComputedStyle(document.documentElement)
  setTheme(e.data.isDark, look.getPropertyValue('--vscode-sideBar-background'), look.getPropertyValue('--vscode-foreground'))
  draw()
})
let width = 0
let height = 0
new ResizeObserver(() => {
  if (root.clientWidth === width && window.innerHeight === height) return
  width = root.clientWidth
  height = window.innerHeight
  draw()
}).observe(document.documentElement)
// The clocks run by themselves for a while; what no clock says, such as the time left, is drawn anew now and then.
setInterval(() => {
  if (!snapshot || document.hidden) return
  const now = Date.now()
  const { using, rows } = crewOf(snapshot, now)
  const hasCelebrated = agentsOf(snapshot).some(a => isLingering(a, drawnAt) && !isLingering(a, now))
  if (hasCelebrated || now - drawnAt >= (using.size || rows.some(r => r.ticks !== undefined) ? REDRAW : 60_000)) draw()
}, 1000)
vscode.postMessage({ type: 'ready' })
