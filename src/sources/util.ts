import * as fs from 'node:fs/promises'

/** One clean line of at most `max` characters. */
export const short = (s: string, max: number): string => {
  const one = [...s.slice(0, max * 8).replace(/[\s\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]+/gu, ' ').trim()]
  return one.length > max ? `${one.slice(0, max - 1).join('')}…` : one.join('')
}

/** What a person wrote, without what the tools wrap around it. */
export const spoken = (s: string): string =>
  s
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/<(environment_context|user_instructions|[a-z]+_instructions?|ide_[a-z_]+|t3_context|local-command-[a-z]+|command-(?:message|name))\b[^>]*>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<\/?[A-Za-z_][\w-]*(?:\s[^<>]*)?>/g, ' ')
    .trim()

const plain = (p: string): string => p.replace(/^file:\/+/i, '').replace(/[\\/]+/g, '/').replace(/\/$/, '').toLowerCase()
export const samePath = plain
/** Whether `path` is `root` or lies in it. */
export const isInside = (path: string, root: string): boolean => {
  const [a, b] = [plain(path), plain(root)]
  return a === b || a.startsWith(`${b}/`)
}

/** The panel shows the time by itself; beside the task it would stand there twice. */
export const withoutEta = (s: string): string => s.replace(/\s*\[ETA\b[^\]]*\]/gi, '')

const fileName = (p: string): string => p.split(/[\\/]/).slice(-2).join('/')
/** The one argument of a call that says what it is doing. */
export const describe = (input: Record<string, unknown>): string => {
  const str = (...keys: string[]): string => {
    for (const k of keys) if (typeof input[k] === 'string' && input[k]) return input[k] as string
    return ''
  }
  const path = str('file_path', 'notebook_path', 'AbsolutePath', 'TargetFile', 'DirectoryPath')
  if (path) return short(fileName(path), 90)
  return short(withoutEta(str('toolSummary', 'description', 'title', 'command', 'CommandLine', 'pattern', 'Query', 'query', 'url', 'skill')), 90)
}

/** Whether a program with this number still runs. */
export const isAlive = (pid: unknown): boolean => {
  if (typeof pid !== 'number') return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

export const stat = async (path: string): Promise<{ mtimeMs: number; size: number } | null> => fs.stat(path).catch(() => null)
export const list = async (path: string): Promise<string[]> => fs.readdir(path).catch(() => [])
/** A whole file, unless it is bigger than anything it could sensibly be. */
export const readText = async (path: string, most = 20_000_000): Promise<string | null> => ((await stat(path))?.size ?? Infinity) > most ? null : fs.readFile(path, 'utf8').catch(() => null)
/** The last few words of a file. */
export const readEnd = async (path: string, size: number): Promise<string> => {
  const file = await fs.open(path, 'r').catch(() => null)
  if (!file) return ''
  try {
    const { buffer, bytesRead } = await file.read(Buffer.alloc(80), 0, 80, Math.max(0, size - 80))
    return buffer.toString('utf8', 0, bytesRead)
  } catch {
    return ''
  } finally {
    await file.close()
  }
}
export const parse = (s: string | null): any => {
  if (!s) return null
  try {
    return JSON.parse(s)
  } catch {
    return null
  }
}

// How much of a file is read at once, and how long a line may be before it is given up.
const CHUNK = 8_000_000
const LINE = 32_000_000

/** Stands among the lines where a part of the file was left out. */
export const GAP = Object.freeze({ type: 'live-status-gap' })

/** Reads a growing file of JSON lines, each line once. Of a big file only the end is read, and on request its first line. */
export class Tail {
  private at = -1
  private rest: Buffer = Buffer.alloc(0)
  /** Within a line too long to keep: nothing counts until the next one begins. */
  private isSkipping = false
  constructor(readonly path: string, private readonly most = 6_000_000, private readonly withHead = false) {}

  /** How far it has read. */
  get position(): number {
    return this.at
  }

  async read(): Promise<any[]> {
    // Windows can tell an old size and time of a file somebody still writes to; an opened one tells the true size.
    const file = await fs.open(this.path, 'r').catch(() => null)
    if (!file) return []
    try {
      const now = await file.stat()
      if (now.size < this.at) {
        this.at = -1
        this.rest = Buffer.alloc(0)
        this.isSkipping = false
      }
      if (now.size === this.at) return []
      const found: any[] = []
      let from = this.at
      let isCut = false
      if (from < 0) {
        from = Math.max(0, now.size - this.most)
        isCut = from > 0
        if (isCut && this.withHead) {
          const head = Buffer.alloc(Math.min(262_144, now.size))
          await file.read(head, 0, head.length, 0)
          const end = head.indexOf(10)
          const first = end > 0 ? parse(head.toString('utf8', 0, end)) : null
          if (first) found.push(first)
        }
        if (isCut) found.push(GAP)
      }
      // What is left over comes with the next read.
      const size = this.at < 0 ? now.size - from : Math.min(CHUNK, now.size - from)
      const chunk = Buffer.alloc(size)
      const { bytesRead } = await file.read(chunk, 0, size, from)
      this.at = from + bytesRead
      let all = Buffer.concat([this.rest, chunk.subarray(0, bytesRead)])
      // The first line of a cut file is a piece of one.
      if (isCut) all = all.subarray(all.indexOf(10) + 1)
      if (this.isSkipping) {
        const end = all.indexOf(10)
        all = end < 0 ? Buffer.alloc(0) : all.subarray(end + 1)
        this.isSkipping = end < 0
      }
      const last = all.lastIndexOf(10)
      this.rest = Buffer.from(all.subarray(last + 1))
      if (this.rest.length > LINE) {
        this.rest = Buffer.alloc(0)
        this.isSkipping = true
      }
      for (const line of all.toString('utf8', 0, last + 1).split('\n')) {
        const one = line && parse(line)
        if (one) found.push(one)
      }
      return found
    } finally {
      await file.close()
    }
  }
}
