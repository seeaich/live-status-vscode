// Adds up the tokens a run used, from the numbers its tool writes beside each answer.
import type { Tokens } from '../vendor/types'

const num = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0)
export const tokensIn = (read: unknown, written: unknown, cached: unknown): Tokens => ({ read: num(read), written: num(written), cached: num(cached) })
/** Without what it only went over again, which counts for far less. */
export const freshOf = (t: Tokens | undefined): number => (t ? t.read + t.written : 0)

export class Burn {
  /** By answer: a tool can write the same answer's numbers on several lines, and they count once. */
  private readonly answers = new Map<string, Tokens>()
  private sum = tokensIn(0, 0, 0)
  /** Some of the run lies before the part of its file that was read, so that it used more than this. */
  isPartial = false

  add(answer: string, t: Tokens): void {
    const was = this.answers.get(answer)
    this.answers.set(answer, t)
    const { read, written, cached } = this.sum
    this.sum = { read: read + t.read - (was?.read ?? 0), written: written + t.written - (was?.written ?? 0), cached: cached + t.cached - (was?.cached ?? 0) }
  }
  reset(): void {
    this.answers.clear()
    this.sum = tokensIn(0, 0, 0)
    this.isPartial = false
  }
  get tokens(): Tokens | undefined {
    return this.answers.size ? { ...this.sum, ...(this.isPartial && { isPartial: true as const }) } : undefined
  }
}
