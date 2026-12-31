// Reads every source and makes one snapshot of them.
import * as os from 'node:os'
import * as path from 'node:path'

import type { Picture, ProviderLimits, Session, Snapshot } from './snapshot'
import { Claude } from './sources/claude'
import { Codex } from './sources/codex'
import { Gemini } from './sources/gemini'
import { mergeGuests, numbered } from './sources/guests'
import { Plans } from './sources/plan'
import type { Plan } from './sources/plan'
import type { Guest } from './sources/guests'
import type { Today } from './sources/day'
import { Usage, newer } from './sources/usage'
import { isInside } from './sources/util'
import { isAtWork } from './snapshot'
import type { Brand } from './vendor/types'
import { windowRows } from './windows'
import type { Open } from './windows'

export type Homes = { claude: string; claudeConfig: string; codex: string; gemini: string; appData?: string }
export const usualHomes = (): Homes => {
  const home = os.homedir()
  const own = process.env.CLAUDE_CONFIG_DIR
  return {
    claude: own ?? path.join(home, '.claude'),
    claudeConfig: path.join(own ?? home, '.claude.json'),
    codex: process.env.CODEX_HOME ?? path.join(home, '.codex'),
    gemini: path.join(home, '.gemini'),
    ...(process.env.APPDATA && { appData: process.env.APPDATA }),
  }
}

/** The project's name in a path; a helper's staging folder belongs to the project it stands in. */
const projectOf = (folder: string): string => path.win32.basename(folder.replace(/[\\/]_helper(?:[\\/].*)?$/i, ''))

const HOUR = 3_600_000

export class Engine {
  private readonly claude: Claude
  private readonly codex: Codex
  private readonly gemini: Gemini
  private readonly usage: Usage
  private readonly plans = new Plans()
  plan: Plan | null = null
  /** What was read last, of every project. */
  sessions: Session[] = []
  runs: Guest[] = []
  private readonly last = new Map<string, unknown>()
  private readonly failed = new Set<string>()
  constructor(homes: Homes = usualHomes(), private readonly warn: (what: string) => void = () => undefined) {
    this.claude = new Claude(homes.claude)
    this.codex = new Codex(homes.codex)
    this.gemini = new Gemini(homes.gemini)
    this.usage = new Usage(homes.claudeConfig, homes.appData)
  }

  /** One source that fails leaves the others standing, and itself as it last was. */
  private async safely<T>(name: string, read: () => Promise<T>, none: T): Promise<T> {
    try {
      const now = await read()
      this.last.set(name, now)
      if (this.failed.delete(name)) this.warn(`${name} can be read again`)
      return now
    } catch (error) {
      if (!this.failed.has(name)) this.warn(`${name} cannot be read: ${String((error as Error)?.stack ?? error)}`)
      this.failed.add(name)
      return (this.last.get(name) as T | undefined) ?? none
    }
  }

  /** `folders` are this window's; with none open, or on request, every project is shown. */
  async read(folders: string[], everywhere: boolean, pictures: Picture[], open: Open[] = [], here = '', today: Today | null = null): Promise<Snapshot> {
    const isEverywhere = everywhere || folders.length === 0
    const isHere = (folder: string): boolean => isEverywhere || folders.some(f => isInside(folder, f))
    // Everything is read, since the tiles tell of work in other projects too.
    const [all, codex, gemini, kept, plan] = await Promise.all([
      this.safely('claude', () => this.claude.read(null), []),
      this.safely('codex', () => this.codex.read(), []),
      this.safely('gemini', () => this.gemini.read(), []),
      this.safely('usage', () => this.usage.read(), {}),
      this.safely(`plan ${folders.join('|')}`, () => this.plans.read(folders), null),
    ])
    this.plan = plan
    const sessions = isEverywhere ? all : all.filter(s => this.claude.isIn(s, folders))
    const runs = mergeGuests(this.claude.helpers, [...codex, ...gemini], id => all.find(s => s.id === id)?.cwd)
    this.sessions = all
    this.runs = runs
    const busy = sessions.filter(s => s.status.phase !== 'bereit')
    const focus = busy.length ? busy : sessions.slice(0, 1)
    // With no conversation to go by, the last hour is what is current.
    const since = Math.min(...focus.map(s => s.taskAt || s.status.turnStartedAt), Infinity)
    const overall = Number.isFinite(since) && since > 0 ? since : Math.floor(Date.now() / HOUR) * HOUR - HOUR
    const sinceOf = (id: string | undefined): number => sessions.find(s => s.id === id)?.taskAt || overall
    const guests = numbered(runs.filter(r => isEverywhere || r.folders.some(isHere)), sinceOf)
    const elsewhere: Snapshot['elsewhere'] = [
      ...all.filter(s => !sessions.includes(s) && isAtWork(s)).map(s => ({ brand: 'claude' as const, folder: s.folder })),
      ...runs.flatMap(r => (r.agent.state === 'läuft' && !isEverywhere && !r.folders.some(isHere) && r.agent.brand ? [{ brand: r.agent.brand, folder: projectOf(r.folders[0] ?? '') }] : [])),
    ]
    const lastAt: Snapshot['lastAt'] = {}
    const seen = (brand: Brand, at: number | undefined): void => {
      if (at) lastAt[brand] = Math.max(lastAt[brand] ?? 0, at)
    }
    for (const s of all) if (s.status.phase === 'bereit') seen('claude', s.status.turnEndedAt)
    for (const r of runs) if (r.agent.brand) seen(r.agent.brand, r.agent.endedAt)
    const codexLimits = newer(this.codex.limits, kept.codex)
    const { week } = this.gemini
    const limits: ProviderLimits[] = [
      kept.claude ?? { brand: 'claude', limits: [], note: 'comes with the next session' },
      ...(codexLimits ? [codexLimits] : []),
      // Gemini itself keeps no limits here; without the monitor there are only its runs to tell of.
      ...(kept.gemini ? [{ ...kept.gemini, isMonitors: true as const }] : week > 0 ? [{ brand: 'gemini' as const, limits: [], isMonitors: true as const, runs: week, note: `${week} ${week === 1 ? 'run' : 'runs'} this week` }] : []),
    ]
    return {
      // What belongs to an earlier task is not shown, and its reports are long.
      sessions: sessions.map(s => ({ ...s, agents: s.agents.filter(a => !a.isPast || a.state === 'läuft') })),
      guests: guests.filter(g => !g.isPast || g.state === 'läuft'),
      limits,
      roadmap: plan?.roadmap ?? null,
      waiting: plan?.waiting ?? null,
      project: plan?.project ?? null,
      elsewhere,
      lastAt,
      typical: { ...this.claude.typical, codex: this.codex.took, gemini: this.gemini.took },
      pictures: pictures.filter(p => isEverywhere || folders.some(f => isInside(p.path, f))),
      windows: windowRows(open, here, all, runs, (s, f) => this.claude.isIn(s, f), Date.now()),
      today,
      isEverywhere,
    }
  }
}
