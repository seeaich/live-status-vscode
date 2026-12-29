// The plans' limits. Claude Code keeps the last ones it was told in ~/.claude.json; where the Claude Code Usage Monitor
// runs, it keeps those of Claude, Codex and Gemini, often newer. Nothing is asked of any server, and no login is read.
import * as path from 'node:path'

import type { ProviderLimits } from '../snapshot'
import type { Brand, Limit } from '../vendor/types'
import { parse, readText, stat } from './util'

const KINDS = ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet']

export const cachedIn = (config: any): ProviderLimits | null => {
  const kept = config?.cachedUsageUtilization
  const limits = KINDS.flatMap((kind): Limit[] => {
    const w = kept?.utilization?.[kind]
    return typeof w?.utilization === 'number' ? [{ kind, percentUsed: w.utilization_precise ?? w.utilization, ...(w.resets_at && { resetsAt: String(w.resets_at) }) }] : []
  })
  return limits.length ? { brand: 'claude', limits, at: Number(kept.fetchedAtMs) || 0 } : null
}

/** Under which name the monitor keeps each tool. Its plain `antigravity` is the pool of other makers' models, not Gemini's. */
const KEPT = [['claude', 'claude_code'], ['codex', 'codex'], ['gemini', 'antigravity_gemini']] as const

export const monitorIn = (raw: any): ProviderLimits[] => {
  if (raw?.poll_ok === false) return []
  return KEPT.flatMap(([brand, key]): ProviderLimits[] => {
    const from = raw?.data?.[key]
    const limits = ([['five_hour', from?.session], ['seven_day', from?.weekly]] as const).flatMap(([kind, w]): Limit[] =>
      w?.available === true && typeof w.percentage === 'number' ? [{ kind, percentUsed: w.percentage, ...(Number(w.resets_at?.secs_since_epoch) > 0 && Number(w.resets_at.secs_since_epoch) < 1e11 && { resetsAt: new Date(w.resets_at.secs_since_epoch * 1000).toISOString() }) }] : [],
    )
    return limits.length ? [{ brand, limits, at: Number(raw.updated_unix) * 1000 || 0 }] : []
  })
}

/** The later of two readings of the same tool. */
export const newer = (a: ProviderLimits | null | undefined, b: ProviderLimits | null | undefined): ProviderLimits | null => (!a || !b ? (a ?? b ?? null) : (b.at ?? 0) > (a.at ?? 0) ? b : a)

type Read = Partial<Record<Brand, ProviderLimits>>

export class Usage {
  private readonly seen = new Map<string, { mtime: number; found: ProviderLimits[] }>()
  constructor(private readonly config: string, private readonly appData: string | undefined) {}

  private async from(file: string, take: (raw: any) => ProviderLimits[]): Promise<ProviderLimits[]> {
    const at = await stat(file)
    if (!at) return []
    const known = this.seen.get(file)
    if (known?.mtime === at.mtimeMs) return known.found
    // Caught half written, or without one of the tools this time, what was known before still holds.
    const fresh = take(parse(await readText(file)))
    const found = [...fresh, ...(known?.found ?? []).filter(k => !fresh.some(f => f.brand === k.brand))]
    this.seen.set(file, { mtime: at.mtimeMs, found })
    return found
  }

  /** What is known of each tool from these files, the latest reading of it. */
  async read(): Promise<Read> {
    const [own, monitor] = await Promise.all([
      this.from(this.config, raw => [cachedIn(raw)].filter(p => p !== null)),
      this.appData ? this.from(path.join(this.appData, 'ClaudeCodeUsageMonitor', 'usage-cache.json'), monitorIn) : [],
    ])
    const read: Read = {}
    for (const p of [...own, ...monitor]) read[p.brand] = newer(read[p.brand], p)!
    return read
  }
}
