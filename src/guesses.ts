// Keeps how long Claude said a job would take beside how long it took, to learn how far its guesses can be trusted.
// Only numbers are kept, in the extension's own storage.
import * as fs from 'node:fs/promises'
import * as path from 'node:path'

import type { Session } from './snapshot'
import { isAtWork } from './snapshot'
import { parse, readText } from './sources/util'
import { SETTLE } from './windows'

/** Times in milliseconds; `isAsked` where it waited for the person in between, so that the time is not all its own. */
export type Guess = { key: string; first: number; took: number; last: number; lastTook: number; count: number; isAsked: boolean }

export const guessOf = (s: Session, now: number): Guess | null => {
  const g = s.guess
  // A job that was stopped or cut off says nothing of how long it would have taken.
  if (!g || !s.doneAt || isAtWork(s) || now - s.doneAt < SETTLE || s.status.outcome !== 'fertig' || s.doneAt <= g.last.at) return null
  return { key: `${s.id}@${g.first.at}`, first: g.first.ms, took: s.doneAt - g.first.at, last: g.last.ms, lastTook: s.doneAt - g.last.at, count: g.count, isAsked: Boolean(g.isAsked) }
}

export class Guesses {
  private known: Set<string> | undefined
  private readonly file: string
  constructor(folder: string) {
    this.file = path.join(folder, 'guesses.jsonl')
  }
  async keep(sessions: Session[], now = Date.now()): Promise<void> {
    const found = sessions.flatMap(s => guessOf(s, now) ?? [])
    if (!found.length) return
    this.known ??= new Set(((await readText(this.file)) ?? '').split('\n').flatMap(l => parse(l)?.key ?? []))
    const fresh = found.filter(g => !this.known!.has(g.key))
    if (!fresh.length) return
    for (const g of fresh) this.known.add(g.key)
    await fs.mkdir(path.dirname(this.file), { recursive: true })
    await fs.appendFile(this.file, fresh.map(g => `${JSON.stringify(g)}\n`).join(''))
  }
}
