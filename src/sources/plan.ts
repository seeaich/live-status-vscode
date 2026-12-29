// The project's own plan: docs/roadmap.json as in Claude Live Status, or else build-status/plan-data.js, the build tracker.
import * as path from 'node:path'
import JSON5 from 'json5'

import type { Project, Waiting } from '../snapshot'
import { roadmapIn } from '../vendor/roadmap'
import type { Roadmap, Stretch } from '../vendor/types'
import { readText, short, stat } from './util'

export const TRACKER = path.join('build-status', 'plan-data.js')
const MAPS = [path.join('docs', 'roadmap.json'), path.join('docs', 'fahrplan.json')]

export type Plan = { roadmap: Roadmap | null; waiting: Waiting | null; project: Project; root: string }

const same = (a: string, b: string): boolean => {
  const plain = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
  return plain(a).length > 2 && plain(b).length > 2 && (plain(a).includes(plain(b)) || plain(b).includes(plain(a)))
}

/** The tracker is a script that sets one value. It is read as data and never run. */
export const trackerIn = (text: string): { roadmap: Roadmap; waiting: Waiting | null; project: Omit<Project, 'at'> } | null => {
  const from = /window\.PLAN\s*=\s*/.exec(text)
  if (!from) return null
  let raw: any
  try {
    raw = JSON5.parse(text.slice(from.index + from[0].length).trimEnd().replace(/;$/, ''))
  } catch {
    return null
  }
  if (!Array.isArray(raw?.phases)) return null
  const now = String(raw.now ?? '')
  const stretches = raw.phases.slice(0, 300).map((p: any): Stretch => {
    const steps = (Array.isArray(p?.steps) ? p.steps : []).slice(0, 300).map((s: any) => ({ name: short(String(s?.text ?? ''), 90), isDone: s?.status === 'done', ...(s?.status === 'doing' && { isNow: true }) }))
    // "next" also marks a phase that goes on beside the current one.
    const isBegun = steps.some((s: { isDone: boolean; isNow?: boolean }) => s.isDone || s.isNow)
    return {
      name: short(String(p?.name ?? ''), 80),
      state: p?.status === 'done' ? 'fertig' : p?.status === 'current' || (p?.status === 'next' && isBegun) ? 'läuft' : 'offen',
      steps,
    }
  })
  const isRunning = (s: Stretch): boolean => s.state === 'läuft'
  const near = stretches.find((s: Stretch) => isRunning(s) && same(s.name, now)) ?? stretches.find((s: Stretch) => isRunning(s) && s.steps.some(x => x.isNow))
  if (near) near.isNear = true
  const waits: string[] = (Array.isArray(raw.waiting) ? raw.waiting : []).map(String).filter(Boolean)
  return {
    project: { name: short(String(raw.project ?? ''), 120), say: short(String(raw.say ?? ''), 320), now: short(now, 160), next: short(String(raw.next ?? ''), 160) },
    roadmap: { goal: short(String(raw.project ?? ''), 120), stretches },
    waiting: waits.length
      ? { title: waits.length === 1 ? '1 thing waits for you' : `${waits.length} things wait for you`, text: short(waits[0] ?? '', 120), button: 'Open', action: 'tracker', total: waits.length, items: waits.slice(0, 20).map(w => short(w, 120)) }
      : null,
  }
}

export class Plans {
  private seen = ''
  private plan: Plan | null = null
  private from = ''
  private readonly bad = new Map<string, string>()

  async read(roots: string[]): Promise<Plan | null> {
    for (const root of roots)
      for (const file of [...MAPS, TRACKER]) {
        const at = await stat(path.join(root, file))
        if (!at) continue
        const mark = `${root}|${file}|${at.mtimeMs}|${at.size}`
        if (mark === this.seen) return this.plan
        // One that could not be read is not read again until it changes.
        if (this.bad.get(`${root}|${file}`) === mark) {
          if (this.from === `${root}|${file}`) return this.plan
          continue
        }
        const text = await readText(path.join(root, file), 2_000_000)
        // Locked for the moment: it is tried again.
        if (text === null) {
          if (this.from === `${root}|${file}`) return this.plan
          continue
        }
        if (file === TRACKER) {
          const found = trackerIn(text)
          // Saved halfway, or not a tracker: what stood there before stays until it can be read again.
          if (!found) {
            this.bad.set(`${root}|${file}`, mark)
            if (this.from === `${root}|${file}`) return this.plan
            continue
          }
          this.plan = { ...found, project: { ...found.project, at: at.mtimeMs }, root }
        } else {
          const roadmap = roadmapIn(text)
          if (!roadmap) {
            this.bad.set(`${root}|${file}`, mark)
            if (this.from === `${root}|${file}`) return this.plan
            continue
          }
          const i = roadmap.stretches.findIndex(s => s.state === 'abnahme')
          const stretch = roadmap.stretches[i]
          const next = roadmap.stretches.slice(i + 1).find(s => s.state === 'offen')
          const [head = '', ...rest] = (stretch?.name ?? '').split(': ')
          this.plan = {
            roadmap,
            root,
            project: { name: roadmap.goal, say: '', now: roadmap.stretches.find(s => s.state === 'läuft')?.name ?? '', next: roadmap.stretches.find(s => s.state === 'offen')?.name ?? '', at: at.mtimeMs },
            waiting: stretch
              ? { title: `${head} waits for you`, text: rest.join(': ') || 'Have a look and say so', button: 'Approve', action: 'approve', say: `${stretch.name} is approved.${next ? ` Go on with: ${next.name}.` : ''}` }
              : null,
          }
        }
        this.seen = mark
        this.from = `${root}|${file}`
        return this.plan
      }
    this.seen = ''
    this.from = ''
    this.plan = null
    return null
  }
}
