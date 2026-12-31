// Gemini through Antigravity: each conversation has a transcript in ~/.gemini/<app>/brain/<id>, and a list beside it says
// in which folder it was held.
import * as path from 'node:path'

import { reportIn, roleOf } from '../vendor/agents'
import type { Agent, Call } from '../vendor/types'
import { Burn, tokensIn } from './burn'
import type { Guest, Stretch } from './guests'
import { GAP, Tail, describe, list, parse, short, spoken, stat } from './util'

const DAY = 86_400_000
const SILENT = 600_000
const APPS = ['antigravity-cli', 'antigravity', 'antigravity-ide']

export class Conversation {
  startedAt = 0
  lastAt = 0
  isOver = false
  prompt = ''
  said = ''
  model = ''
  count = 0
  calls: Call[] = []
  readonly burn = new Burn()
  /** The tasks before the present one. */
  readonly past: Stretch[] = []

  add(j: any): void {
    if (j === GAP) {
      this.burn.isPartial = true
      return
    }
    const at = Date.parse(j?.created_at ?? '') || this.lastAt
    if (j?.type === 'USER_INPUT' && this.startedAt) this.past.push({ from: this.startedAt, to: this.lastAt, ...(this.burn.tokens && { tokens: this.burn.tokens }) })
    this.lastAt = Math.max(this.lastAt, at)
    if (j?.type === 'USER_INPUT') {
      this.startedAt = at
      this.isOver = false
      this.said = ''
      this.count = 0
      this.calls = []
      this.burn.reset()
      this.prompt = short(spoken(String(j.content ?? '')), 900)
    }
    if (j?.type !== 'PLANNER_RESPONSE') return
    if (j.model) this.model = String(j.model)
    if (j.output_tokens !== undefined) this.burn.add(String(j.step_index ?? at), tokensIn(j.input_tokens, j.output_tokens, j.cache_read_tokens))
    if (typeof j.content === 'string' && j.content.trim()) this.said = j.content
    const tools: any[] = Array.isArray(j.tool_calls) ? j.tool_calls : []
    for (const t of tools) {
      this.count += 1
      const detail = describe((typeof t?.args === 'string' ? parse(t.args) : t?.args) ?? {})
      // Some arguments are quoted once more.
      this.calls = [...this.calls, { id: `${j.step_index}-${this.count}`, tool: String(t?.name ?? 'tool').replace(/_/g, ' '), detail: detail.replace(/^"|"$/g, ''), startedAt: at, endedAt: at, state: 'ok' as const }].slice(-3)
    }
    // An answer that calls no tool is the last one.
    this.isOver = tools.length === 0 && j.status === 'DONE' && Boolean(this.said)
  }
}

const decoded = (uri: string): string => {
  try {
    return decodeURIComponent(uri)
  } catch {
    return uri
  }
}

type Known = { talk: Conversation; tail: Tail; mtime: number }

export class Gemini {
  private readonly known = new Map<string, Known>()
  private readonly folders = new Map<string, string[]>()
  private readonly listed = new Map<string, number>()
  readonly took: number[] = []
  private readonly learned = new Set<string>()
  /** How many runs were begun in the last seven days. */
  week = 0
  constructor(private readonly home: string) {}

  /** In which folders each conversation was held; without the list that stays unknown. */
  private async readFolders(app: string): Promise<void> {
    const file = path.join(this.home, app, 'conversation_summaries.db')
    const at = Math.max((await stat(file))?.mtimeMs ?? 0, (await stat(`${file}-wal`))?.mtimeMs ?? 0)
    if (!at || this.listed.get(app) === at) return
    try {
      const { DatabaseSync } = await import('node:sqlite')
      const db = new DatabaseSync(file, { readOnly: true })
      try {
        for (const row of db.prepare('select conversation_id id, workspace_uris uris from conversation_summaries order by last_modified_time desc limit 200').all() as { id: string; uris: string }[]) {
          const uris = parse(row.uris)
          if (Array.isArray(uris)) this.folders.set(row.id, uris.map(u => decoded(String(u))))
        }
        // Only once it was read: a list that was busy is asked again.
        this.listed.set(app, at)
      } finally {
        db.close()
      }
    } catch {
      // Busy, or of another shape: the folders known so far do.
    }
  }

  /** Every conversation of the last day, the oldest first; one whose folder is not known has an empty list of them. */
  async read(): Promise<Guest[]> {
    const found: Guest[] = []
    let week = 0
    for (const app of APPS) {
      await this.readFolders(app)
      const brain = path.join(this.home, app, 'brain')
      for (const id of await list(brain)) {
        const file = path.join(brain, id, '.system_generated', 'logs', 'transcript.jsonl')
        const at = await stat(file)
        if (!at) continue
        if (Date.now() - at.mtimeMs < 7 * DAY) week += 1
        if (Date.now() - Math.max(at.mtimeMs, this.known.get(file)?.talk.lastAt ?? 0) > DAY) continue
        let k = this.known.get(file)
        if (!k) this.known.set(file, (k = { talk: new Conversation(), tail: new Tail(file, 3_000_000, true), mtime: 0 }))
        if (k.mtime !== at.mtimeMs || k.tail.position !== at.size || !k.talk.isOver) {
          for (const line of await k.tail.read()) k.talk.add(line)
          k.mtime = at.mtimeMs
        }
        if (!k.talk.startedAt) continue
        const agent = agentOf(k.talk, id, Math.max(at.mtimeMs, k.talk.lastAt))
        if (agent.state === 'fertig' && agent.endedAt && !this.learned.has(id)) {
          this.learned.add(id)
          this.took.push(agent.endedAt - agent.startedAt)
          if (this.took.length > 15) this.took.shift()
        }
        found.push({ agent, folders: this.folders.get(id) ?? [], ...(k.talk.past.length && { past: k.talk.past }) })
      }
    }
    this.week = week
    for (const [file, k] of this.known) if (Date.now() - Math.max(k.mtime, k.talk.lastAt) > DAY) this.known.delete(file)
    return found.sort((a, b) => a.agent.startedAt - b.agent.startedAt)
  }
}

const agentOf = (t: Conversation, id: string, mtime: number): Agent => {
  const isSilent = !t.isOver && Date.now() - mtime > SILENT
  const isEnded = t.isOver || isSilent
  const last = t.calls.at(-1)
  return {
    id: `gemini:${id}`,
    brand: 'gemini',
    description: short(t.prompt, 90) || 'Gemini',
    model: t.model,
    startedAt: t.startedAt,
    ...(isEnded && { endedAt: Math.max(t.lastAt, t.isOver ? Math.min(mtime, t.lastAt + 300_000) : t.lastAt) }),
    state: !isEnded ? 'läuft' : isSilent ? 'fehler' : 'fertig',
    last: last ? [last.tool, last.detail].filter(Boolean).join(' · ') : '',
    type: 'gemini',
    role: roleOf('', t.prompt.slice(0, 160), t.prompt),
    task: t.prompt,
    calls: t.count,
    recent: t.calls,
    ...(t.burn.tokens && { tokens: t.burn.tokens }),
    ...(isEnded && { report: short(reportIn(t.said), 160), answer: t.said.slice(0, 60_000) }),
  }
}
