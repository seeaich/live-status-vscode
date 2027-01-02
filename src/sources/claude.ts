// Claude Code's own files: which sessions are open, and what each of them and its agents are doing.
import * as path from 'node:path'

import type { Session } from '../snapshot'
import { nextNr, progressIn, reportIn, roleOf, stampSteps } from '../vendor/agents'
import { isBookkeeping, nameOf } from '../vendor/draw'
import type { Agent, Call, Eta, Step } from '../vendor/types'
import { Burn, tokensIn } from './burn'
import { folderIn, helpersIn } from './helpers'
import type { HelperCall } from './helpers'
import { GAP, Tail, withoutEta, describe, isAlive, isInside, list, parse, readEnd, readText, short, spoken, stat } from './util'

const TIME = /(?:about |around |~|≈)?[ \t]*(\d{1,4}(?:\.\d)?)(?:[ \t]*(?:-|–|to)[ \t]*(\d{1,4}))?[ \t]*(minutes?|mins?|m|hours?|hrs?|h)\b/.source
const SAID = [
  // In a call's description, `Run the tests [ETA 25 min: tests, then the export]`: what is written there is kept word for word.
  new RegExp(`\\[ETA:?[ \\t]*${TIME}[ \\t]*[:|,]?[ \\t]*([^\\]]*)\\]`, 'gi'),
  // On a line of its own, `ETA: 25 min | tests, then the export`; Claude Code does not keep every one of these.
  new RegExp(`^[ \\t>*_\`-]*ETA:[*_ \\t]*${TIME}[*_\`]*[ \\t]*(?:\\|[ \\t]*(.*))?$`, 'gim'),
]
/** When it says it will be done, the last word on it where there are several. */
export const etaIn = (text: string, at: number): Eta | undefined => {
  const found = SAID.flatMap(r => [...text.matchAll(r)]).sort((x, y) => x.index - y.index).at(-1)
  if (!found) return undefined
  // Of a range the later end: whoever comes back then finds it done.
  const ms = Number(found[2] ?? found[1]) * (/^h/i.test(found[3]!) ? 3_600_000 : 60_000)
  return ms > 0 && ms <= 86_400_000 ? { at, ms, left: short(found[4] ?? '', 90) } : undefined
}

/** A command that runs until it is stopped, such as a development server: nobody waits for it to finish. */
const STAYS = /\b(?:serve|runserver|uvicorn|gunicorn|\w+\.server|server\.(?:js|mjs|ts|py)|nodemon|flask run|next dev|(?:npm|pnpm|yarn|bun) (?:run )?(?:dev|start|preview|watch))\b|(?:^|[;&|]\s*)(?:npx )?vite\s*(?:$|[;&|>]|--(?!help))|\s--watch\b|\btail -[fF]\b/
/** The last line Claude Code writes under the output of a command in the background. */
const ENDED = /\[(?:exited with code -?\d+|killed)\]\s*$/

/** A command that goes on by itself, also after the turn. `file` is where its output goes. */
type Background = { task: string; file: string; what: string; startedAt: number }

const ASKS = /^(AskUserQuestion|ExitPlanMode)$/

/** What one conversation's file says so far: the main one's, or an agent's. */
export class Talk {
  title = ''
  model = ''
  prompt = ''
  said = ''
  handedIn = ''
  firstAt = 0
  lastAt = 0
  /** When the person last wrote. */
  taskAt = 0
  turnAt = 0
  turnEndedAt: number | undefined
  outcome = ''
  count = 0
  steps: Step[] = []
  stepsBefore = 0
  stepAt: number | undefined
  calls: Call[] = []
  percent: number | undefined
  percentAt: number | undefined
  doing = ''
  eta: Eta | undefined
  /** The first and the last time it gave for the present job, and how often it gave one. */
  guess: { first: Eta; last: Eta; count: number; isAsked?: true } | undefined
  helpers: HelperCall[] = []
  /** Where it changed files or ran commands, and when last: a conversation can work on a project it was not opened in. */
  readonly places = new Map<string, number>()
  /** Where a call that is not answered yet would do its work: one that is declined was never there. */
  private readonly going = new Map<string, string>()
  /** The last request did not get through, and is tried again. */
  isCutOff = false
  /** Agents and commands in the background that reported back, by the call that started them. */
  readonly over = new Map<string, { at: number; isOk: boolean }>()

  readonly background = new Map<string, Background>()
  /** When the last command in the background was over. */
  backgroundEndedAt = 0
  private readonly stays = new Set<string>()

  readonly burn = new Burn()

  /** An agent's file is one job from beginning to end; a conversation goes from one to the next. */
  constructor(readonly id: string, private readonly isAgent = false) {}

  private begin(at: number): void {
    this.turnAt = at
    this.turnEndedAt = undefined
    this.count = 0
    this.outcome = ''
    this.stepAt = undefined
    this.stepsBefore = this.steps.filter(x => x.status === 'completed').length
    // Of an earlier turn's calls none still runs.
    this.calls = this.calls.filter(c => c.state !== 'läuft')
  }

  private end(at: number, outcome: string): void {
    if (this.turnEndedAt !== undefined || !this.turnAt) return
    this.turnEndedAt = at
    this.outcome = outcome
    this.calls = this.calls.map(c => (c.state === 'läuft' ? { ...c, state: outcome === 'fertig' ? ('ok' as const) : ('fehler' as const), endedAt: at } : c))
  }

  private plan(next: Step[], at: number): void {
    const count = (l: Step[]): number => l.filter(x => x.status === 'completed').length
    if (count(next) !== count(this.steps)) this.stepAt = at
    this.steps = stampSteps(this.steps, next, at)
  }

  backgroundEnds(id: string, at: number): void {
    if (this.background.delete(id)) this.backgroundEndedAt = Math.max(this.backgroundEndedAt, at)
  }

  private helperEnds(id: string, at: number, isOk: boolean): void {
    this.helpers = this.helpers.map(h => (h.call === id && h.endedAt === undefined ? { ...h, endedAt: at, ...(!isOk && { isFailed: true }) } : h))
  }

  /** `<task-notification>`: something in the background is over. */
  private notified(text: string, at: number): void {
    for (const [, body = ''] of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
      const id = /<tool-use-id>(\w+)<\/tool-use-id>/.exec(body)?.[1]
      const status = /<status>(\w+)<\/status>/.exec(body)?.[1]
      if (!id || !status || !/completed|failed|killed|stopped/.test(status)) continue
      if (!this.over.has(id)) this.over.set(id, { at, isOk: status === 'completed' })
      this.helperEnds(id, at, status === 'completed')
      this.backgroundEnds(id, at)
    }
  }

  add(j: any): void {
    if (j === GAP) {
      this.burn.isPartial = true
      return
    }
    const at = Date.parse(j?.timestamp ?? '') || this.lastAt
    if (j?.type === 'ai-title' || j?.type === 'custom-title') this.title = short(String(j.aiTitle ?? j.customTitle ?? ''), 90) || this.title
    // In a long conversation the prompt itself can lie before the part that is read.
    if (j?.type === 'last-prompt' && !this.taskAt && typeof j.lastPrompt === 'string') this.prompt = short(spoken(j.lastPrompt), 280) || this.prompt
    if (j?.type === 'queue-operation' && typeof j.content === 'string') this.notified(j.content, at)
    if (j?.type === 'attachment' && typeof j.attachment?.prompt === 'string') this.notified(j.attachment.prompt, at)
    if (j?.type === 'system' && j.subtype === 'api_error') this.isCutOff = true
    if (j?.type === 'assistant' || (j?.type === 'system' && j.subtype === 'stop_hook_summary')) this.isCutOff = false
    if (j?.type === 'system' && (j.subtype === 'turn_duration' || j.subtype === 'stop_hook_summary')) this.end(at, 'fertig')
    if (j?.type !== 'user' && j?.type !== 'assistant') return
    if (at) {
      this.firstAt ||= at
      this.lastAt = Math.max(this.lastAt, at)
    }
    const content: any[] = typeof j.message?.content === 'string' ? [{ type: 'text', text: j.message.content }] : Array.isArray(j.message?.content) ? j.message.content : []
    if (j.type === 'user') this.heard(j, content, at)
    else this.answered(j, content, at)
  }

  private heard(j: any, content: any[], at: number): void {
    const results = content.filter(x => x?.type === 'tool_result')
    for (const x of results) {
      const id = String(x.tool_use_id)
      const isRefused = j.permissionDecision?.decision === 'reject'
      const state = isRefused ? 'abgelehnt' : x.is_error ? 'fehler' : 'ok'
      const call = this.calls.find(c => c.id === id)
      this.calls = this.calls.map(c => (c.id === id && c.state === 'läuft' ? { ...c, state, endedAt: at } : c))
      const place = this.going.get(id)
      this.going.delete(id)
      if (place && !isRefused && !(x.is_error && call?.tool !== 'Bash' && call?.tool !== 'PowerShell')) {
        this.places.delete(place)
        this.places.set(place, at)
        for (const old of this.places.keys()) if (this.places.size > 60) this.places.delete(old)
      }
      const result = j.toolUseResult
      if (result?.backgroundTaskId && !this.over.has(id) && !this.stays.has(id))
        this.background.set(id, { task: String(result.backgroundTaskId), file: String(result.backgroundOutputPath ?? ''), what: call?.detail || 'Command', startedAt: call?.startedAt ?? at })
      if (!result?.backgroundTaskId && !result?.isAsync) {
        this.helperEnds(id, at, state === 'ok')
        if (call?.tool === 'Agent' && !this.over.has(id)) this.over.set(id, { at, isOk: state === 'ok' })
      }
      // The task tools say in their result which number a new task got.
      const made = result?.task
      if (call?.tool === 'TaskCreate' && made?.id !== undefined) this.taskIds.set(String(made.id), short(String(made.subject ?? ''), 120))
    }
    if (results.length) return
    const text = content.filter(x => x?.type === 'text').map(x => String(x.text ?? '')).join('\n')
    if (text.includes('<task-notification>')) this.notified(text, at)
    if (/^\s*\[Request interrupted by user/.test(text)) return this.end(at, 'abgebrochen')
    if (j.turnCompanion || !text.trim()) return
    const origin = j.origin?.kind
    const isPersons = !j.isMeta && !j.isCompactSummary && (origin === undefined || origin === 'human') && !/^\s*<(task-notification|agent-message|local-command)/.test(text)
    if (j.isMeta && origin === undefined) return
    const isNew = this.turnEndedAt !== undefined || !this.turnAt
    if (isNew) this.begin(at)
    if (!isPersons) return
    if (isNew && !this.isAgent) {
      this.burn.reset()
      this.eta = undefined
      this.guess = undefined
    }
    const words = short(spoken(text), 280)
    if (words) this.prompt = words
    this.taskAt = at
    if (this.steps.every(x => x.status === 'completed')) this.steps = []
    else this.steps = this.steps.map(x => (x.status === 'completed' ? { ...x, isPast: true as const } : x))
  }

  private readonly taskIds = new Map<string, string>()

  private answered(j: any, content: any[], at: number): void {
    if (typeof j.message?.model === 'string' && !j.message.model.startsWith('<')) this.model = j.message.model
    const used = j.message?.usage
    if (used) this.burn.add(String(j.message.id ?? j.uuid ?? at), tokensIn((used.input_tokens ?? 0) + (used.cache_creation_input_tokens ?? 0), used.output_tokens, used.cache_read_input_tokens))
    if (this.turnEndedAt !== undefined && content.some(x => x?.type === 'tool_use')) this.begin(at)
    for (const x of content) {
      if (x?.type === 'text' && String(x.text ?? '').trim()) {
        this.said = String(x.text)
        this.guessed(etaIn(this.said, at))
        const told = progressIn(this.said)
        if (told) {
          if (told.percent !== this.percent) this.percentAt = at
          this.percent = told.percent
          this.doing = short(told.doing, 90)
        }
      }
      if (x?.type === 'tool_use') this.used(String(x.id), String(x.name), (x.input ?? {}) as Record<string, unknown>, at)
    }
    const why = j.message?.stop_reason
    if (why === 'end_turn' || why === 'stop_sequence') this.end(at, j.isApiErrorMessage ? 'API-Fehler' : 'fertig')
    if (why === 'refusal') this.end(at, 'abgelehnt')
  }

  private guessed(eta: Eta | undefined): void {
    if (!eta) return
    this.eta = eta
    this.guess = { ...(this.guess ?? { first: eta }), last: eta, count: (this.guess?.count ?? 0) + 1 }
  }

  private used(id: string, tool: string, input: Record<string, unknown>, at: number): void {
    if (this.calls.some(c => c.id === id)) return
    if (typeof input.description === 'string') this.guessed(etaIn(input.description, at))
    if (this.guess && ASKS.test(tool)) this.guess.isAsked = true
    this.calls = [...this.calls, { id, tool, detail: describe(input), startedAt: at, state: 'läuft' as const }].slice(-60)
    if (!isBookkeeping(tool)) this.count += 1
    if (tool === 'SubagentHandback' && typeof input.message === 'string') this.handedIn = input.message
    if (tool === 'TodoWrite' && Array.isArray(input.todos))
      this.plan(input.todos.slice(0, 40).map((t: any) => ({ content: short(String(t?.content ?? ''), 120), status: t?.status === 'completed' || t?.status === 'in_progress' ? t.status : 'pending' })), at)
    if (tool === 'TaskCreate' && typeof input.subject === 'string') this.plan([...this.steps, { content: short(input.subject, 120), status: 'pending' }], at)
    if (tool === 'TaskUpdate') {
      const name = this.taskIds.get(String(input.taskId))
      const status = input.status
      if (name && status === 'deleted') this.steps = this.steps.filter(x => x.content !== name)
      else if (name && (status === 'completed' || status === 'in_progress' || status === 'pending')) this.plan(this.steps.map(x => (x.content === name ? { ...x, status } : x)), at)
    }
    const command = typeof input.command === 'string' ? input.command : ''
    const file = /^(Edit|Write|NotebookEdit)$/.test(tool) ? String(input.file_path ?? input.notebook_path ?? '') : ''
    const place = file ? file.replace(/[\\/][^\\/]*$/, '') : folderIn(command)
    if (place) this.going.set(id, place)
    if (STAYS.test(command)) this.stays.add(id)
    // Not every one that is stopped reports back.
    if (tool === 'TaskStop' || tool === 'KillShell') for (const [k, b] of this.background) if (b.task === (input.task_id ?? input.shell_id)) this.backgroundEnds(k, at)
    const found = /^(Bash|PowerShell|Monitor)$/.test(tool) ? helpersIn(command) : []
    found.forEach(({ brand, brief }, i) => this.helpers.push({ id: i ? `${id}#${i}` : id, call: id, brand, session: this.id, description: found.length > 1 ? '' : short(withoutEta(String(input.description ?? '')), 90), brief: short(brief, 900), folder: folderIn(command), startedAt: at }))
    // Of those that are over the last ones do; one still running is never let go.
    const over = this.helpers.filter(h => h.endedAt !== undefined).slice(-20)
    this.helpers = this.helpers.filter(h => h.endedAt === undefined || over.includes(h))
  }
}

type Open = { talk: Talk; tail: Tail; file: string; agents: Map<string, { talk: Talk; tail: Tail; meta: any; mtime: number }>; info: any; stamp: string }

const DAY = 86_400_000

export class Claude {
  private readonly open = new Map<string, Open>()
  private readonly took = new Map<string, number[]>()
  private readonly learned = new Set<string>()
  constructor(private readonly home: string) {}

  /** How long agents of each type took, the latest last. */
  get typical(): Record<string, number[]> {
    return Object.fromEntries(this.took)
  }
  get helpers(): HelperCall[] {
    // Its agents call helpers too; those are the conversation's.
    return [...this.open.values()].flatMap(o => [...o.talk.helpers, ...[...o.agents.values()].flatMap(a => a.talk.helpers.map(h => ({ ...h, session: o.talk.id })))])
  }

  /** Whether a conversation was opened in one of these folders or has worked there since the person last wrote. */
  isIn(s: Session, folders: string[]): boolean {
    const isThere = (p: string): boolean => folders.some(f => isInside(p, f))
    const o = this.open.get(s.id)
    const places = o ? [o.talk, ...[...o.agents.values()].map(a => a.talk)].flatMap(t => [...t.places]) : []
    return isThere(s.cwd) || places.some(([p, at]) => at >= (o?.talk.taskAt ?? 0) && isThere(p))
  }

  private async fileOf(id: string, cwd: string): Promise<string | null> {
    const projects = path.join(this.home, 'projects')
    const usual = path.join(projects, cwd.replace(/[^A-Za-z0-9]/g, '-'), `${id}.jsonl`)
    if (await stat(usual)) return usual
    for (const d of await list(projects)) {
      const other = path.join(projects, d, `${id}.jsonl`)
      if (await stat(other)) return other
    }
    return null
  }

  /** The last the notifier hook heard: a permission prompt, and in which session. */
  private async asked(): Promise<{ session: string; at: number } | null> {
    const file = path.join(this.home, 'hooks', 'claude-signal')
    const at = await stat(file)
    if (!at || Date.now() - at.mtimeMs > DAY) return null
    const [reason, , session] = ((await readText(file)) ?? '').trim().split(/\s+/)
    return reason === 'input' && session ? { session, at: at.mtimeMs } : null
  }

  async read(roots: string[] | null): Promise<Session[]> {
    const folder = path.join(this.home, 'sessions')
    const infos: any[] = []
    for (const f of (await list(folder)).filter(x => /^\d+\.json$/.test(x))) {
      const info = parse(await readText(path.join(folder, f)))
      if (!info?.sessionId || !info.cwd || !isAlive(info.pid)) continue
      if (roots && !roots.some(r => isInside(info.cwd, r))) continue
      infos.push(info)
    }
    for (const id of [...this.open.keys()]) if (!infos.some(i => i.sessionId === id)) this.open.delete(id)
    const asked = await this.asked()
    const sessions: Session[] = []
    for (const info of infos) {
      let o = this.open.get(info.sessionId)
      if (!o) {
        // A session nobody has written in yet has no file.
        const file = await this.fileOf(info.sessionId, info.cwd)
        if (!file) continue
        o = { talk: new Talk(info.sessionId), tail: new Tail(file), file, agents: new Map(), info, stamp: '' }
        this.open.set(info.sessionId, o)
      }
      o.info = info
      for (const line of await o.tail.read()) if (!line.isSidechain) o.talk.add(line)
      await this.readAgents(o)
      await this.readBackground(o)
      sessions.push(this.sessionOf(o, asked))
    }
    return sessions.sort((a, b) => Number(b.status.phase !== 'bereit') - Number(a.status.phase !== 'bereit') || b.updatedAt - a.updatedAt)
  }

  private async readAgents(o: Open): Promise<void> {
    const folder = path.join(o.file.replace(/\.jsonl$/, ''), 'subagents')
    for (const f of await list(folder)) {
      const id = /^agent-(\w+)\.jsonl$/.exec(f)?.[1]
      if (!id) continue
      const file = path.join(folder, f)
      const at = await stat(file)
      if (!at || Date.now() - Math.max(at.mtimeMs, o.agents.get(id)?.talk.lastAt ?? 0) > DAY) {
        o.agents.delete(id)
        continue
      }
      let a = o.agents.get(id)
      if (!a) o.agents.set(id, (a = { talk: new Talk(id, true), tail: new Tail(file, 3_000_000, true), meta: null, mtime: 0 }))
      if (a.mtime !== at.mtimeMs || a.tail.position !== at.size || !a.meta?.finished) {
        a.meta = parse(await readText(path.join(folder, `agent-${id}.meta.json`))) ?? a.meta
        for (const line of await a.tail.read()) a.talk.add(line)
        a.mtime = at.mtimeMs
      }
    }
  }

  /** Some end without a word: with the program that ran them, or stopped by the person. */
  private async readBackground({ talk, info }: Open): Promise<void> {
    for (const [id, b] of [...talk.background]) {
      if (b.startedAt < (Number(info.startedAt) || 0)) {
        talk.background.delete(id)
        continue
      }
      if (!b.file) continue
      const at = await stat(b.file)
      if (!at) talk.background.delete(id)
      else if (ENDED.test(await readEnd(b.file, at.size))) talk.backgroundEnds(id, at.mtimeMs)
    }
  }

  private sessionOf(o: Open, asked: { session: string; at: number } | null): Session {
    const { talk, info } = o
    const now = Date.now()
    const isTurn = info.status !== undefined ? info.status !== 'idle' : talk.turnEndedAt === undefined && now - talk.lastAt < 600_000
    // The session calls itself idle once its turn is over, whatever it left running.
    const background = [...talk.background.values()].sort((a, b) => a.startedAt - b.startedAt)
    const isBusy = isTurn || background.length > 0
    const running = talk.calls.filter(c => c.state === 'läuft')
    const isAsking = isTurn && ((info.status !== 'busy' && /wait|ask|input|permission|approval/i.test(String(info.status ?? ''))) || running.some(c => ASKS.test(c.tool)) || (asked?.session === talk.id && asked.at > talk.lastAt))
    // Where the file is behind, the session's own word on when it began or ended counts.
    const flippedAt = Number(info.statusUpdatedAt) || talk.lastAt
    // Its turn over but the session still busy, only what it left running in the background goes on.
    const isResting = isBusy && !isAsking && (!isTurn || (talk.turnEndedAt !== undefined && flippedAt <= talk.turnEndedAt))
    const turnStartedAt = isResting ? (background[0]?.startedAt ?? talk.turnEndedAt!) : isBusy && (talk.turnEndedAt !== undefined || !talk.turnAt) ? flippedAt : talk.turnAt
    const current = isTurn ? running : []
    // Work left in the background can go on after the turn; a session that was only opened again ended nothing.
    const doneAt = isBusy || talk.turnEndedAt === undefined ? undefined : talk.turnEndedAt >= (Number(info.startedAt) || Infinity) ? Math.max(talk.turnEndedAt, flippedAt, talk.backgroundEndedAt) : talk.turnEndedAt
    if (isAsking && talk.guess) talk.guess.isAsked = true
    const agents: Agent[] = []
    for (const [id, a] of [...o.agents].sort((x, z) => x[1].talk.firstAt - z[1].talk.firstAt)) {
      const t = a.talk
      if (!t.firstAt) continue
      const over = talk.over.get(a.meta?.toolUseId)
      const isOver = a.meta?.finished === true || over !== undefined || now - Math.max(a.mtime, t.lastAt) > 900_000
      const isFailed = over?.isOk === false || (!over && !a.meta?.finished && isOver) || t.outcome === 'API-Fehler'
      const endedAt = isOver ? (over && over.at >= t.firstAt ? Math.max(t.lastAt, Math.min(over.at, t.lastAt + 60_000)) : t.lastAt) : undefined
      const type = String(a.meta?.agentType ?? 'general-purpose')
      const description = short(String(a.meta?.description ?? type), 90)
      const answer = t.handedIn || t.said
      const last = t.calls.at(-1)
      const agent: Agent = {
        id: `${talk.id}/${id}`,
        description,
        model: String(a.meta?.model ?? t.model),
        startedAt: t.firstAt,
        ...(endedAt !== undefined && { endedAt }),
        state: !isOver ? 'läuft' : isFailed ? 'fehler' : 'fertig',
        last: last ? [nameOf(last.tool), last.detail].filter(Boolean).join(' · ') : '',
        type,
        role: roleOf(type, description, t.prompt),
        task: t.prompt,
        calls: t.count,
        recent: t.calls.slice(-3),
        ...(t.burn.tokens && { tokens: t.burn.tokens }),
        ...(!isOver && t.eta && { eta: t.eta }),
        ...(t.percent !== undefined && { percent: t.percent, percentAt: t.percentAt, doing: t.doing }),
        ...(isOver && { report: short(reportIn(answer), 160), answer: answer.slice(0, 60_000) }),
        ...(isOver && (endedAt ?? 0) < talk.taskAt && { isPast: true as const }),
      }
      agents.push({ ...agent, nr: agent.isPast ? 1 : nextNr(agents, agent) })
      if (isOver && !isFailed && endedAt !== undefined && !this.learned.has(agent.id)) {
        this.learned.add(agent.id)
        this.took.set(type, [...(this.took.get(type) ?? []), endedAt - t.firstAt].slice(-15))
      }
    }
    const name = info.nameSource === 'user' || !talk.title ? String(info.name ?? '') : talk.title
    return {
      id: talk.id,
      title: short(name || talk.title || talk.prompt, 90),
      folder: path.win32.basename(String(info.cwd)),
      cwd: String(info.cwd),
      model: talk.model,
      status: {
        phase: !isBusy ? 'bereit' : isAsking ? 'freigabe' : isResting ? 'wartet' : current.length ? 'tool' : 'denkt',
        prompt: short(talk.prompt, 140),
        turnStartedAt,
        ...(!isBusy && { turnEndedAt: talk.turnEndedAt ?? flippedAt }),
        calls: talk.count,
        outcome: isBusy ? (isTurn && talk.isCutOff ? 'API-Fehler' : '') : talk.outcome || (talk.turnAt ? 'fertig' : ''),
        stepsBefore: talk.stepsBefore,
        ...(talk.stepAt !== undefined && { stepAt: talk.stepAt }),
        ...(isBusy && talk.eta && { eta: talk.eta }),
      },
      steps: talk.steps,
      running: [
        ...current.filter(c => !isBookkeeping(c.tool)),
        ...agents.filter(a => a.state === 'läuft').flatMap(a => (a.recent ?? []).filter(c => c.state === 'läuft').map(c => ({ ...c, agentId: a.id }))),
      ].reverse(),
      recent: talk.calls.filter(c => !isBookkeeping(c.tool)).slice(-3),
      agents,
      ...(background.length && { background: background.map(({ what, startedAt }) => ({ what, startedAt })) }),
      ...(talk.burn.tokens && { tokens: talk.burn.tokens }),
      taskAt: talk.taskAt,
      lastAt: talk.lastAt,
      ...(doneAt !== undefined && { doneAt, said: short(reportIn(talk.said), 160) }),
      ...(talk.guess && { guess: talk.guess }),
      updatedAt: isBusy ? turnStartedAt : (talk.turnEndedAt ?? flippedAt),
    }
  }
}
