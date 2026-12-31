// Brings together what Claude says of a helper it called and what the helper's own files say of the same run.
import type { Agent, Role, Tokens } from '../vendor/types'
import { nextNr, roleOf } from '../vendor/agents'
import { isInside, short } from './util'
import type { HelperCall } from './helpers'

/**
 * A run as the tool's own files tell it, and the folders it was held in as far as they are known. `isHelper` says whether
 * a program started it, where the tool tells; `session` is the conversation that called it.
 */
export type Guest = { agent: Agent; folders: string[]; isHelper?: boolean; session?: string; past?: Stretch[] }
/** An earlier task in the same conversation. */
export type Stretch = { from: number; to: number; tokens?: Tokens }

const EARLY = 10_000
const LATE = 180_000
// Longer than any helper is let run: a call with no end after this was never told of it.
const SILENT = 21_600_000

// The tool's own name says nothing of its trade: Codex is no coder for it.
const tradeOf = (description: string, brief: string): Role => roleOf('', description.replace(/\b(?:codex|gemini)\b/gi, ''), brief)
const plain = (s: string): string => s.replace(/\s+/g, ' ').trim()

/**
 * How sure it is that a call started a run: 3 by the words of the brief and the folder, 2 by the words soon after the
 * call, 1 by the folder soon after it, 0 not at all. A brief that is known and differs, or a run that a person began,
 * speaks against it whatever the time.
 */
const proofOf = (call: HelperCall, r: Guest, cwd: string | undefined): 0 | 1 | 2 | 3 => {
  const { agent } = r
  if (agent.brand !== call.brand || r.isHelper === false) return 0
  if (agent.startedAt < call.startedAt - EARLY || agent.startedAt > (call.endedAt ?? Infinity)) return 0
  const isSoon = agent.startedAt <= call.startedAt + LATE
  const near = [cwd, call.folder].filter((f): f is string => Boolean(f))
  const isNear = r.folders.some(f => near.some(n => isInside(f, n) || isInside(n, f)))
  const brief = plain(call.brief).slice(0, 400).replace(/…$/, '')
  const task = plain(agent.task ?? '')
  if (brief && task) return !task.startsWith(brief) ? 0 : isNear ? 3 : isSoon ? 2 : 0
  return isNear && isSoon ? 1 : 0
}

/**
 * One line for each run. A call counts for whether the run goes on, since a transcript can come late or stop early;
 * the transcript says what it is doing. Its name, its trade and its id are the call's from beginning to end, so that
 * the line does not change its face once the transcript appears. `cwdOf` is the folder of a conversation.
 */
export const mergeGuests = (calls: HelperCall[], runs: Guest[], cwdOf: (session: string) => string | undefined): Guest[] => {
  const sorted = [...calls].sort((a, b) => a.startedAt - b.startedAt)
  // The surest go first, so that a guess never takes the run that another call is sure of.
  const matched = new Map<string, Guest>()
  const taken = new Set<string>()
  for (const wanted of [3, 2, 1] as const)
    for (const call of sorted) {
      const id = `${call.brand}:${call.id}`
      if (matched.has(id)) continue
      const best = runs
        .filter(r => !taken.has(r.agent.id) && proofOf(call, r, cwdOf(call.session)) === wanted)
        .sort((a, b) => Math.abs(a.agent.startedAt - call.startedAt) - Math.abs(b.agent.startedAt - call.startedAt))[0]
      if (!best) continue
      matched.set(id, best)
      taken.add(best.agent.id)
    }
  const merged: Guest[] = []
  for (const call of sorted) {
    const cwd = cwdOf(call.session)
    const id = `${call.brand}:${call.id}`
    const match = matched.get(id)
    const own = match?.agent
    const { session, brief } = call
    const past = match?.past?.length ? { past: match.past } : {}
    const folders = [...(match?.folders ?? []), ...(call.folder ? [call.folder] : []), ...(cwd ? [cwd] : [])]
    const named = call.description ? { description: call.description, role: tradeOf(call.description, brief) } : {}
    const state = call.endedAt === undefined ? 'läuft' : call.isFailed ? 'fehler' : 'fertig'
    // A call nobody heard the end of, such as one from a session that was closed.
    if (!own && state === 'läuft' && Date.now() - call.startedAt > SILENT) continue
    if (own) {
      const isOver = own.state !== 'läuft' && call.endedAt === undefined && own.endedAt !== undefined && Date.now() - own.endedAt > 120_000
      const { endedAt: _endedAt, ...rest } = own
      merged.push({ session, folders, ...past, agent: isOver ? { ...own, ...named, id } : { ...rest, ...named, id, state, ...(call.endedAt !== undefined && { endedAt: call.endedAt }) } })
    } else {
      merged.push({ session, folders, agent: {
        id,
        brand: call.brand,
        description: call.description || short(brief, 90) || call.brand,
        model: '',
        startedAt: call.startedAt,
        ...(call.endedAt !== undefined && { endedAt: call.endedAt }),
        state,
        last: '',
        type: call.brand,
        role: tradeOf(call.description, brief),
        task: short(brief, 900),
      } })
    }
  }
  for (const r of runs) if (!taken.has(r.agent.id)) merged.push(r)
  return merged.sort((x, y) => x.agent.startedAt - y.agent.startedAt)
}

/** Every run with a number among its trade, and with what ended before its own conversation's task began marked as past. */
export const numbered = (runs: Guest[], sinceOf: (session: string | undefined) => number): Agent[] => {
  const all: Agent[] = []
  for (const { agent: a, session } of runs) {
    const isPast = a.endedAt !== undefined && a.endedAt < sinceOf(session)
    all.push({ ...a, ...(isPast && { isPast: true as const }), nr: isPast ? 1 : nextNr(all, a) })
  }
  return all
}
