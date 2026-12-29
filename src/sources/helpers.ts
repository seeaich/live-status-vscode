// Codex and Gemini as Claude calls them: `codex exec …` or `agy -p …` in a command. The call says at once that a run has
// begun and ended, also where the tool itself writes nothing until it is done.
import type { Brand } from '../vendor/types'

export type HelperCall = {
  id: string
  /** The call that started it: one command can start two. */
  call: string
  /** The folder the command went to first, if any. */
  folder?: string
  brand: Exclude<Brand, 'claude'>
  session: string
  description: string
  /** The words handed over, or nothing where the command takes them from a file or a variable. */
  brief: string
  startedAt: number
  endedAt?: number
  isFailed?: boolean
}

// Texts within a command only mention things: a brief handed over, a word searched for. They are blanked and keep their
// length, so that a place in what is left is the same place in the command.
const blank = (s: string): string => s.replace(/[^\n]/g, ' ')
const bare = (command: string): string =>
  command
    .replace(/(<<-?\s*(['"]?)(\w+)\2[^\n]*\n)([\s\S]*?\n\s*\3)(?=\n|$)/g, (_all, head: string, _q, _word, body: string) => head + blank(body))
    .replace(/'[^']*'/g, t => `'${blank(t.slice(1, -1))}'`)
    .replace(/"(?:\\[\s\S]|[^"\\])*"/g, t => `"${blank(t.slice(1, -1))}"`)

const STARTS = String.raw`(?:^|[;&|(\n{]|\b(?:then|do|time|exec|nohup)\s|\btimeout\s+\S+\s)\s*(?:\w+=\S*\s+)*(?:&\s*)?(?:\S*[\\/])?`
const CODEX = new RegExp(`${STARTS}codex(?:\\.cmd|\\.exe)?\\s+(?:-\\S+\\s+(?:[^-\\s;&|]\\S*\\s+)?)*(?:exec|e|review)\\b`)
const GEMINI = new RegExp(`${STARTS}(?:agy|gemini)(?:\\.exe)?\\s+(?:[^;&|\\n]*\\s)?(?:-p|--print|--prompt)(?=\\s|$)`)

/** The folder a command goes to before it does its work, as Windows writes it. */
export const folderIn = (command: string): string => {
  const found = /^\s*(?:cd|pushd|Set-Location|git\s+-C)\s+(?:"([^"\n]+)"|'([^'\n]+)'|([^\s;&|]+))/i.exec(command)
  const folder = found?.[1] ?? found?.[2] ?? found?.[3] ?? ''
  const drive = /^\/([a-z])(\/.*)?$/i.exec(folder)
  return drive ? `${drive[1]}:${drive[2] ?? '/'}` : /^(?:[a-z]:[\\/]|\/)/i.test(folder) ? folder : ''
}

/** The brief among the words that follow a call: the first quoted text that is not the value of another option. */
const briefIn = (brand: HelperCall['brand'], words: string): string => {
  // Quotes within quotes, as in "$(cat "b.txt")", cannot be told apart here: the words are not known then.
  if (/"\s*\$\(|\$\([^)\n]*"/.test(words)) return ''
  for (const m of words.matchAll(/(\S+)?\s*(?:"((?:\\[\s\S]|[^"\\])*)"|'([^']*)')/g)) {
    const option = /^-/.test(m[1] ?? '') ? m[1]! : ''
    if (brand === 'gemini' ? !/^(?:-p|--print|--prompt)$/.test(option) : option !== '' && !/^--(?:skip-git-repo-check|json|full-auto|ephemeral)$/.test(option)) continue
    const said = m[2]?.replace(/\\(["\\$`])/g, '$1') ?? m[3] ?? ''
    return (/\$[({\w]/.test(said.slice(0, 40)) && m[2] !== undefined) || /^\s*-/.test(said) ? '' : said
  }
  return ''
}

/** Every helper a command starts, each with its own brief. */
export const helpersIn = (command: string): { brand: HelperCall['brand']; brief: string }[] => {
  if (!/codex|agy|gemini/.test(command)) return []
  const only = bare(command)
  const found = ([['codex', CODEX], ['gemini', GEMINI]] as const)
    .flatMap(([brand, call]) => [...only.matchAll(new RegExp(call.source, 'g'))].map(m => ({ brand, at: m.index, end: m.index + m[0].length })))
    .sort((a, b) => a.at - b.at)
  return found.map(({ brand, at, end }, i) => {
    const to = found[i + 1]?.at ?? command.length
    // What follows a pipe or the next command is not handed over.
    const stop = /[;|\n]|&&|&(?!\d)/.exec(only.slice(end, to))
    // Gemini's option stands within what was found.
    const from = brand === 'gemini' ? end - (/(?:-p|--print|--prompt)$/.exec(only.slice(at, end))?.[0].length ?? 0) : end
    return { brand, brief: briefIn(brand, command.slice(from, stop ? end + stop.index : to)) }
  })
}
