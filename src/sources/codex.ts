// Codex writes every run to ~/.codex/sessions/<year>/<month>/<day>/rollout-*.jsonl as it goes, its plan limits included.
import * as path from 'node:path'

import type { ProviderLimits } from '../snapshot'
import { reportIn, roleOf } from '../vendor/agents'
import type { Agent, Call, Tokens } from '../vendor/types'
import { tokensIn } from './burn'
import type { Guest, Stretch } from './guests'
import { Tail, describe, list, parse, short, spoken, stat } from './util'

const DAY = 86_400_000
// A run that has written nothing for this long was cut off.
const SILENT = 900_000

const LAUNCHER = /(?:^|[\\/])(?:pwsh|powershell|bash|sh|zsh|cmd)(?:\.exe)?$/i

export class Run {
  cwd = ''
  model = ''
  startedAt = 0
  endedAt: number | undefined
  lastAt = 0
  prompt = ''
  said = ''
  doing = ''
  count = 0
  isFailed = false
  /** Whether a program started it; not known before its first line is read. */
  isHelper: boolean | undefined
  calls: Call[] = []
  limits: ProviderLimits | undefined
  /** The tasks before the present one. */
  readonly past: Stretch[] = []
  /** Codex counts for the whole conversation: where it stood as this task began, and where it stands now. */
  private before: Tokens | undefined
  private total: Tokens | undefined

  get tokens(): Tokens | undefined {
    const [t, b] = [this.total, this.before]
    return t && b && t !== b ? tokensIn(t.read - b.read, t.written - b.written, t.cached - b.cached) : undefined
  }

  add(j: any): void {
    const at = Date.parse(j?.timestamp ?? '') || this.lastAt
    this.lastAt = Math.max(this.lastAt, at)
    const p = j?.payload ?? {}
    if (j?.type === 'session_meta') {
      this.cwd = String(p.cwd ?? '')
      this.isHelper = p.source === 'exec'
    }
    if (j?.type === 'turn_context' && p.model) this.model = String(p.model)
    if (j?.type === 'response_item' && p.type === 'function_call' && p.name !== 'exec') this.did(String(p.name), describe(parse(p.arguments) ?? {}), at)
    if (j?.type !== 'event_msg') return
    if (p.type === 'task_started') {
      if (this.startedAt) this.past.push({ from: this.startedAt, to: this.endedAt ?? this.lastAt, ...(this.tokens && { tokens: this.tokens }) })
      this.startedAt = p.started_at ? p.started_at * 1000 : at
      this.endedAt = undefined
      this.isFailed = false
      this.count = 0
      this.calls = []
      this.doing = ''
      this.said = ''
      this.prompt = ''
      this.before = this.total
    }
    if (p.type === 'task_complete' || p.type === 'turn_aborted') {
      this.endedAt = p.completed_at ? p.completed_at * 1000 : at
      this.isFailed = p.type === 'turn_aborted'
      if (typeof p.last_agent_message === 'string' && p.last_agent_message) this.said = p.last_agent_message
    }
    if (p.type === 'token_count' && p.rate_limits) this.limits = limitsIn(p.rate_limits, at) ?? this.limits
    if (p.type === 'token_count' && p.info?.total_token_usage) {
      const now = countIn(p.info.total_token_usage)
      const last = countIn(p.info.last_token_usage)
      // With what came earlier not known, the first count tells it: all but its own answer.
      this.before ??= tokensIn(now.read - last.read, now.written - last.written, now.cached - last.cached)
      this.total = now
    }
    if (p.type === 'item_completed') this.item(p.item ?? {}, p.completed_at_ms ?? at, p.started_at_ms)
  }

  private item(item: any, at: number, from?: number): void {
    const texts = (Array.isArray(item.content) ? item.content : []).map((c: any) => String(c?.text ?? '')).join('\n')
    if (item.type === 'UserMessage' && spoken(texts)) this.prompt = short(spoken(texts), 900)
    if (item.type === 'AgentMessage' && texts.trim()) {
      this.said = texts
      this.doing = short(reportIn(texts), 90)
    }
    if (item.type === 'CommandExecution') {
      const words: string[] = Array.isArray(item.command) ? item.command.map(String) : [String(item.command ?? '')]
      // The shell around a command says nothing about it.
      const command = words.length > 1 && LAUNCHER.test(words[0] ?? '') ? (words.at(-1) ?? '') : words.join(' ')
      this.did('Bash', short(command, 90), at, from, item.exit_code)
    }
    if (item.type === 'McpToolCall') this.did(`mcp__${item.server}__${item.tool}`, describe(item.arguments ?? {}), at, from)
    if (item.type === 'FileChange') this.did('Edit', '', at, from)
    if (item.type === 'Extension') this.did('WebSearch', short(String(item.query ?? ''), 90), at, from)
  }

  private did(tool: string, detail: string, at: number, from = at, exit?: number): void {
    this.count += 1
    this.calls = [...this.calls, { id: `${at}-${this.count}`, tool, detail, startedAt: from, endedAt: at, state: exit ? ('fehler' as const) : ('ok' as const) }].slice(-3)
  }
}

/** Codex counts what it went over again as read; here the two stand apart, as the others tell them. */
const countIn = (u: any): Tokens => tokensIn((u?.input_tokens ?? 0) - (u?.cached_input_tokens ?? 0), u?.output_tokens, u?.cached_input_tokens)

/** The plan's windows as Codex reports them. */
export const limitsIn = (raw: any, at: number): ProviderLimits | undefined => {
  const limits = [raw?.primary, raw?.secondary].flatMap((w: any) =>
    typeof w?.used_percent !== 'number'
      ? []
      : [{
          kind: w.window_minutes === 300 ? 'five_hour' : w.window_minutes === 10080 ? 'seven_day' : `${Math.round((w.window_minutes ?? 0) / 60)}_hours`,
          percentUsed: w.used_percent,
          ...(w.resets_at > 0 && w.resets_at < 1e11 && { resetsAt: new Date(w.resets_at * 1000).toISOString() }),
        }],
  )
  return limits.length ? { brand: 'codex', limits, at } : undefined
}

export class Codex {
  private readonly runs = new Map<string, { run: Run; tail: Tail; mtime: number }>()
  limits: ProviderLimits | null = null
  readonly took: number[] = []
  private readonly learned = new Set<string>()
  constructor(private readonly home: string) {}

  /** The files written to in the last days; a long conversation stays in the folder of the day it began. */
  private async files(): Promise<{ file: string; mtime: number; size: number }[]> {
    const found: { file: string; mtime: number; size: number }[] = []
    for (let i = 0; i < 8; i++) {
      const d = new Date(Date.now() - i * DAY)
      const folder = path.join(this.home, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'))
      for (const f of await list(folder)) {
        if (!f.startsWith('rollout-') || !f.endsWith('.jsonl')) continue
        const file = path.join(folder, f)
        const at = await stat(file)
        if (at) found.push({ file, mtime: Math.max(at.mtimeMs, this.runs.get(file)?.run.lastAt ?? 0), size: at.size })
      }
    }
    return found.sort((a, b) => b.mtime - a.mtime)
  }

  /** Every run of the last day, the oldest first. */
  async read(): Promise<Guest[]> {
    const files = await this.files()
    const found: Guest[] = []
    for (const [i, { file, mtime, size }] of files.entries()) {
      // The newest file has the limits as they last were, however old it is.
      if (i > 0 && Date.now() - mtime > DAY) break
      let known = this.runs.get(file)
      if (!known) this.runs.set(file, (known = { run: new Run(), tail: new Tail(file, 3_000_000, true), mtime: 0 }))
      // The time of a file Codex still has open stands still: a run that goes on is read whatever it says.
      const isOpen = known.run.endedAt === undefined
      if (known.mtime !== mtime || known.tail.position !== size || isOpen) {
        for (const line of await known.tail.read()) known.run.add(line)
        known.mtime = mtime
      }
      const { run } = known
      if (run.limits && (run.limits.at ?? 0) > (this.limits?.at ?? 0)) this.limits = run.limits
      if (!run.startedAt || Date.now() - mtime > DAY) continue
      if (run.endedAt && !run.isFailed && !this.learned.has(`${file}${run.endedAt}`)) {
        this.learned.add(`${file}${run.endedAt}`)
        this.took.push(run.endedAt - run.startedAt)
        if (this.took.length > 15) this.took.shift()
      }
      found.push({ agent: agentOf(run, file, Math.max(mtime, run.lastAt)), folders: run.cwd ? [run.cwd] : [], ...(run.past.length && { past: run.past }), ...(run.isHelper !== undefined && { isHelper: run.isHelper }) })
    }
    // What is a day old is forgotten.
    for (const [file, { run, mtime }] of this.runs) if (Date.now() - Math.max(run.lastAt, mtime) > DAY && file !== files[0]?.file) this.runs.delete(file)
    return found.reverse()
  }
}

const agentOf = (run: Run, file: string, mtime: number): Agent => {
  const isSilent = run.endedAt === undefined && Date.now() - mtime > SILENT
  const endedAt = run.endedAt ?? (isSilent ? run.lastAt : undefined)
  const last = run.calls.at(-1)
  return {
    id: `codex:${path.basename(file, '.jsonl').slice(-36)}`,
    brand: 'codex',
    description: short(run.prompt, 90) || 'Codex',
    model: run.model,
    startedAt: run.startedAt,
    ...(endedAt !== undefined && { endedAt }),
    state: endedAt === undefined ? 'läuft' : run.isFailed || isSilent ? 'fehler' : 'fertig',
    last: last?.detail ?? '',
    doing: run.doing,
    type: 'codex',
    role: roleOf('', run.prompt.slice(0, 160), run.prompt),
    task: run.prompt,
    calls: run.count,
    recent: run.calls,
    ...(run.tokens && { tokens: run.tokens }),
    ...(endedAt !== undefined && { report: short(reportIn(run.said), 160), answer: run.said.slice(0, 60_000) }),
  }
}
