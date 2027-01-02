// Which VS Code windows are open, and how the job in each of them stands. Every window keeps one small file of its own
// in the extension's storage, so that each panel can list them all; what they work on is read from the tools as always.
import { rmSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import { isAtWork } from './snapshot'
import type { Session, WindowRow } from './snapshot'
import type { Guest } from './sources/guests'
import { isAlive, isInside, list, parse, readText, stat } from './sources/util'

/** `target` is what opens it again: its folder or its workspace file. `seenAt` is when the person last was in it. */
export type Open = { id: string; name: string; folders: string[]; target: string; seenAt: number; isActive: boolean }

export const HEARTBEAT = 20_000
const STALE = 90_000
/** A job counts as over once nothing has moved for this long: the next step often follows within a moment. */
export const SETTLE = 5000

export class Windows {
  private wrote = 0
  private last = ''
  constructor(private readonly folder: string, readonly id: string) {}
  private get file(): string {
    return path.join(this.folder, `${this.id}.json`)
  }

  /** Tells the others of this window, at once when something changed and else now and then, so that it counts as open. */
  async tell(me: Open, now = Date.now()): Promise<void> {
    const { seenAt: _, ...lasting } = me
    const text = JSON.stringify(lasting)
    if (text === this.last && now - this.wrote < HEARTBEAT) return
    this.last = text
    this.wrote = now
    await fs.mkdir(this.folder, { recursive: true })
    await fs.writeFile(this.file, JSON.stringify(me))
  }

  /** Every open window, this one as given. */
  async all(me: Open, now = Date.now()): Promise<Open[]> {
    const found = [me]
    for (const f of await list(this.folder)) {
      const id = /^(\d+)\.json$/.exec(f)?.[1]
      if (!id || id === this.id) continue
      const file = path.join(this.folder, f)
      const at = await stat(file)
      const o = parse(await readText(file))
      if (!isAlive(Number(id))) {
        // Left behind by a window that was closed without a word.
        if (at && now - at.mtimeMs > STALE) await fs.rm(file, { force: true }).catch(() => undefined)
        continue
      }
      if (!at || now - at.mtimeMs > STALE || typeof o?.name !== 'string' || !Array.isArray(o.folders)) continue
      found.push({ id, name: o.name, folders: o.folders.map(String), target: String(o.target ?? ''), seenAt: o.isActive ? now : Number(o.seenAt) || 0, isActive: Boolean(o.isActive) })
    }
    return found.sort((a, b) => Number(a.id) - Number(b.id))
  }

  /** At once: a window that closes does not wait. */
  leave(): void {
    try {
      rmSync(this.file, { force: true })
    } catch {
      // The others see that it no longer runs.
    }
  }
}

/** An agent it left behind can be the last to end. */
const overAt = (s: Session): number => Math.max(s.doneAt ?? 0, ...s.agents.map(a => a.endedAt ?? 0))

/** How long a window has to be in front to count as seen, and how long after its start nothing does: windows that VS Code opens again are in front for a moment each. */
export const DWELL = 3000
export const START = 10_000
/** How long somebody is taken to be there after the last sign of them. */
export const STAY = 60_000
/**
 * Whether the person has been in this window. VS Code tells of clicks and keys in its own parts only: reading, or typing
 * in Claude's chat, looks to it as if nobody were there. So coming to the window and writing in its chat count as well.
 */
export class Seen {
  private since = 0
  /** Whether they are there at this moment, as far as can be told. */
  isPresent = false
  constructor(public at: number, private readonly startedAt: number) {}
  /** `wroteAt` is when they last wrote in a chat of this window. */
  look(isInFront: boolean, isActive: boolean, wroteAt: number, now: number): boolean {
    if (!isInFront) this.since = 0
    else this.since ||= now
    this.isPresent = isInFront && (isActive || now - Math.max(this.since, wroteAt) < STAY)
    const isSeen = this.isPresent && now - this.since >= DWELL && now - this.startedAt >= START
    if (isSeen) this.at = now
    return isSeen
  }
}

type End = NonNullable<WindowRow['end']>

/** How the job in each window stands. `isIn` says whether a conversation belongs to these folders. */
export const windowRows = (open: Open[], here: string, sessions: Session[], runs: Guest[], isIn: (s: Session, folders: string[]) => boolean, now: number): WindowRow[] => {
  /** The windows a folder is open in, the nearest where one lies within another. */
  const homesOf = (folder: string): Open[] => {
    const found = open.map(o => ({ o, depth: Math.max(0, ...o.folders.filter(f => isInside(folder, f)).map(f => f.length)) })).filter(x => x.depth)
    const most = Math.max(...found.map(x => x.depth))
    return found.filter(x => x.depth === most).map(x => x.o)
  }
  // A conversation belongs to the window it was opened in, whatever other folders it works in; only with none open does
  // it count where it works.
  const placesOf = (s: Session): Open[] => {
    const homes = homesOf(s.cwd)
    return homes.length ? homes : open.filter(o => o.folders.length && isIn(s, o.folders))
  }
  const chats = new Map(sessions.map(s => [s.id, placesOf(s)]))
  // A run that a conversation called goes with it.
  const placesOfRun = (r: Guest): Open[] => (r.session && chats.get(r.session)) || (r.folders.map(homesOf).find(o => o.length) ?? [])
  // A window without a folder has what belongs to no other.
  const belongs = (o: Open, places: Open[]): boolean => (o.folders.length ? places.includes(o) : !places.length)
  return open.map(o => {
    const own = sessions.filter(s => belongs(o, chats.get(s.id) ?? []))
    const guests = runs.filter(r => belongs(o, placesOfRun(r)))
    const base = { id: o.id, name: o.name, isHere: o.id === here, canOpen: Boolean(o.target) }
    const asking = own.find(s => s.status.phase === 'freigabe')
    if (asking) return { ...base, state: 'ask', text: 'Needs your OK', at: asking.lastAt, asks: { lead: asking.id, about: asking.status.prompt || asking.title } }

    const busy = own.filter(isAtWork)
    const running = guests.filter(r => r.agent.state === 'läuft')
    const ends = [
      ...own.flatMap((s): End[] => (s.doneAt ? [{ at: overAt(s), ms: Math.max(0, overAt(s) - s.taskAt), text: s.said || s.status.prompt, lead: s.id, ...(s.status.outcome === 'API-Fehler' && { isFailed: true as const }), ...(s.status.outcome === 'abgebrochen' && { isStopped: true as const }) }] : [])),
      // One a conversation called ends with it.
      ...guests.filter(r => !r.session).flatMap(({ agent: a }): End[] => (a.endedAt ? [{ at: a.endedAt, ms: a.endedAt - a.startedAt, text: a.report || a.description, lead: a.id, ...(a.state === 'fehler' && { isFailed: true as const }) }] : [])),
    ].sort((a, b) => b.at - a.at)
    const end = ends[0]
    if (busy.length || running.length || (end && now - end.at < SETTLE)) {
      const etas = busy.flatMap(s => (s.status.eta ? [s.status.eta.at + s.status.eta.ms] : []))
      const first = busy[0]
      const text = first ? ((first.status.phase === 'wartet' && first.background?.[0]?.what) || (first.steps.find(x => x.status === 'in_progress')?.content ?? (first.status.prompt || first.title))) : (running[0]?.agent.description ?? end?.text ?? '')
      return { ...base, state: 'work', text, ...(etas.length && etas.length === busy.length && { eta: Math.max(...etas) }) }
    }
    if (!end) return { ...base, state: 'idle', text: 'Nothing running' }
    const isNew = end.at > o.seenAt && !end.isStopped
    return { ...base, state: isNew ? 'done' : 'idle', text: end.text, at: end.at, end }
  })
}

/** Of several windows that share a conversation one speaks for it, the same one whichever of them asks. */
const leadOf = (r: WindowRow): string | undefined => r.asks?.lead ?? r.end?.lead
export const speaks = (rows: WindowRow[], here: WindowRow): boolean => rows.find(r => r.state !== 'work' && leadOf(r) !== undefined && leadOf(r) === leadOf(here))?.id === here.id

/** What stands before a window's name in the taskbar. */
export const markOfWindow = (r: WindowRow | undefined): string => (r?.state === 'ask' || (r?.state === 'done' && r.end?.isFailed) ? '❗ ' : r?.state === 'done' ? '✅ ' : '')
