// The day so far: when Claude, Codex and Gemini were at work in each project, and with how many tokens. Claude's part
// comes from every conversation written to today, also those that are closed; the others' from the runs already read.
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import type { Brand } from '../vendor/types'
import { freshOf, tokensIn } from './burn'
import type { Guest } from './guests'
import { folderIn } from './helpers'
import { isInside, list, parse, stat } from './util'

export type Span = [from: number, to: number]
export type Lane = { name: string; tokens: number; spans: Partial<Record<Brand, Span[]>>; isPartial?: true }
export type Today = { from: number; at: number; lanes: Lane[] }
/** A project's name, and the folder that tells of it. */
export type Root = { name: string; folder: string }

const MIN = 60_000
/** After so long without a word it was not at work, unless a call was running. */
const QUIET = 5 * MIN
const CHUNK = 4_000_000
const ASKS = /^(AskUserQuestion|ExitPlanMode)$/

export const midnightOf = (at: number): number => new Date(at).setHours(0, 0, 0, 0)

/** Overlapping and nearly touching spans made one. */
export const union = (all: Span[], gap = MIN): Span[] => {
  const out: Span[] = []
  for (const [from, to] of [...all].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1)
    if (last && from - last[1] <= gap) last[1] = Math.max(last[1], to)
    else out.push([from, to])
  }
  return out
}

/** One conversation's part of today. */
export class Trace {
  readonly spans: Span[] = []
  readonly places = new Map<string, number>()
  cwd = ''
  private isWaiting = false
  constructor(private readonly from: number, private readonly count: (id: string, fresh: number) => void) {}

  add(j: any): void {
    if (j?.type !== 'user' && j?.type !== 'assistant') return
    const at = Date.parse(j.timestamp ?? '')
    if (!(at >= this.from)) return
    if (typeof j.cwd === 'string') this.cwd ||= j.cwd
    const content: any[] = Array.isArray(j.message?.content) ? j.message.content : []
    const isResult = content.some(x => x?.type === 'tool_result')
    const last = this.spans.at(-1)
    // What is said to it begins a new stretch; the answer to a call goes on with the one it was made in.
    const goesOn = last && (j.type === 'assistant' || isResult) && !this.isWaiting && (isResult || at - last[1] <= QUIET)
    if (goesOn) last[1] = Math.max(last[1], at)
    else this.spans.push([at, at])
    this.isWaiting = false
    if (j.type !== 'assistant') return
    const u = j.message?.usage
    if (u) this.count(String(j.message.id ?? j.uuid ?? at), freshOf(tokensIn((u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), u.output_tokens, 0)))
    for (const x of content) {
      if (x?.type !== 'tool_use') continue
      if (ASKS.test(String(x.name))) this.isWaiting = true
      const file = /^(Edit|Write|NotebookEdit)$/.test(x.name) ? String(x.input?.file_path ?? x.input?.notebook_path ?? '') : ''
      const place = file ? file.replace(/[\\/][^\\/]*$/, '') : typeof x.input?.command === 'string' ? folderIn(x.input.command) : ''
      if (place && (this.places.has(place) || this.places.size < 200)) this.places.set(place, (this.places.get(place) ?? 0) + 1)
    }
  }
}

/** Where today begins in a file whose lines are in order of time, near enough: these files grow to a hundred megabytes. */
const startOf = async (file: fs.FileHandle, size: number, from: number): Promise<number> => {
  let [lo, hi] = [0, size]
  const piece = Buffer.alloc(262_144)
  while (hi - lo > 1_000_000) {
    const mid = Math.floor((lo + hi) / 2)
    let when = NaN
    for (let at = mid; at < hi && Number.isNaN(when); at += piece.length - 64) {
      const { bytesRead } = await file.read(piece, 0, piece.length, at)
      when = Date.parse(/"timestamp":"([^"]{20,30})"/.exec(piece.toString('latin1', 0, bytesRead))?.[1] ?? '')
    }
    if (when < from) lo = mid
    else hi = mid
  }
  return lo
}

type Known = { trace: Trace; at: number; rest: Buffer }

export class Day {
  private from = 0
  private readonly files = new Map<string, Known>()
  /** Which conversation an answer was counted for: a copied chat repeats the answers of the first. */
  private readonly answers = new Map<string, { file: string; fresh: number }>()
  constructor(private readonly home: string) {}

  private async readFile(file: string, size: number): Promise<void> {
    let known = this.files.get(file)
    if (known && known.at === size) return
    const handle = await fs.open(file, 'r').catch(() => null)
    if (!handle) return
    try {
      const isFirst = !known || size < known.at
      if (isFirst) {
        const trace = new Trace(this.from, (id, fresh) => {
          const was = this.answers.get(id)
          if (!was || was.file === file) this.answers.set(id, { file, fresh })
        })
        this.files.set(file, (known = { trace, at: await startOf(handle, size, this.from), rest: Buffer.alloc(0) }))
      }
      let isCut = isFirst && known!.at > 0
      while (known!.at < size) {
        const chunk = Buffer.alloc(Math.min(CHUNK, size - known!.at))
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, known!.at)
        if (!bytesRead) break
        known!.at += bytesRead
        let all = Buffer.concat([known!.rest, chunk.subarray(0, bytesRead)])
        if (isCut) {
          const end = all.indexOf(10)
          if (end < 0) continue
          all = all.subarray(end + 1)
          isCut = false
        }
        const last = all.lastIndexOf(10)
        known!.rest = Buffer.from(all.subarray(last + 1))
        for (const line of all.toString('utf8', 0, last + 1).split('\n')) if (line) known!.trace.add(parse(line))
      }
    } finally {
      await handle.close()
    }
  }

  private async claudeFiles(): Promise<{ file: string; size: number }[]> {
    const found: { file: string; size: number }[] = []
    const take = async (file: string): Promise<void> => {
      const at = await stat(file)
      if (at && at.mtimeMs >= this.from) found.push({ file, size: at.size })
    }
    const projects = path.join(this.home, 'projects')
    for (const d of await list(projects)) {
      const folder = path.join(projects, d)
      for (const f of await list(folder)) {
        if (f.endsWith('.jsonl')) await take(path.join(folder, f))
        else if (/^[\da-f-]{36}$/.test(f)) {
          const agents = path.join(folder, f, 'subagents')
          for (const a of await list(agents)) if (/^agent-\w+\.jsonl$/.test(a)) await take(path.join(agents, a))
        }
      }
    }
    return found
  }

  async read(roots: Root[], runs: Guest[], now = Date.now()): Promise<Today> {
    const from = midnightOf(now)
    if (from !== this.from) {
      this.from = from
      this.files.clear()
      this.answers.clear()
    }
    for (const { file, size } of await this.claudeFiles()) await this.readFile(file, size)

    const lanes = new Map<string, Lane>()
    const laneOf = (name: string): Lane => {
      let lane = lanes.get(name)
      if (!lane) lanes.set(name, (lane = { name, tokens: 0, spans: {} }))
      return lane
    }
    const add = (lane: Lane, brand: Brand, spans: Span[]): void => {
      lane.spans[brand] = union([...(lane.spans[brand] ?? []), ...spans])
    }
    const plain = (folder: string): string => path.win32.basename(folder.replace(/[\\/]_helper(?:[\\/].*)?$/i, '')).replace(/^\d{4}-\d\d-\d\d-/, '') || 'Elsewhere'
    const rootOf = (folder: string): string | undefined => roots.find(r => isInside(folder, r.folder))?.name

    const spent = new Map<string, number>()
    for (const { file, fresh } of this.answers.values()) spent.set(file, (spent.get(file) ?? 0) + fresh)
    for (const [file, { trace }] of this.files) {
      if (!trace.spans.length) continue
      // A chat held elsewhere that worked on an open project is that project's.
      const worked = [...trace.places].sort((a, b) => b[1] - a[1]).map(([p]) => rootOf(p)).find(Boolean)
      const lane = laneOf(rootOf(trace.cwd) ?? worked ?? plain(trace.cwd))
      add(lane, 'claude', trace.spans)
      lane.tokens += spent.get(file) ?? 0
    }
    for (const { agent: a, folders, past = [] } of runs) {
      if (!a.brand) continue
      const all = [...past, { from: a.startedAt, to: a.endedAt ?? now, tokens: a.tokens }].filter(x => x.to >= from)
      if (!all.length) continue
      const lane = laneOf(folders.map(rootOf).find(Boolean) ?? plain(folders[0] ?? ''))
      add(lane, a.brand, all.map((x): Span => [Math.max(from, x.from), x.to]))
      for (const x of all) lane.tokens += freshOf(x.tokens)
      if (all.some(x => x.tokens?.isPartial)) lane.isPartial = true
    }
    return { from, at: now, lanes: [...lanes.values()].sort((a, b) => b.tokens - a.tokens) }
  }
}

/** The same reading for every window: the one that finds it old does the work, the others take it over. */
export class SharedDay {
  private readonly day: Day
  private isReading = false
  today: Today | null = null
  constructor(home: string, private readonly file: string) {
    this.day = new Day(home)
  }
  async refresh(roots: Root[], runs: Guest[], now = Date.now()): Promise<void> {
    if (this.isReading || (this.today && now - this.today.at < MIN)) return
    this.isReading = true
    try {
      const kept = parse(await fs.readFile(this.file, 'utf8').catch(() => null))
      if (kept && now - kept.at < 1.5 * MIN && kept.from === midnightOf(now) && Array.isArray(kept.lanes) && kept.at > (this.today?.at ?? 0)) {
        this.today = kept
        return
      }
      this.today = await this.day.read(roots, runs, now)
      await fs.mkdir(path.dirname(this.file), { recursive: true })
      await fs.writeFile(this.file, JSON.stringify(this.today))
    } finally {
      this.isReading = false
    }
  }
}
