// From Claude Live Status by Cyberbot (MIT, see licenses/claude-live-status.txt). Adapted for VS Code.
// The panel's two languages. Every text names both, side by side; which one shows is decided as it is drawn.
export type Language = 'en' | 'de'
export type Both = readonly [en: string, de: string]

/** The computer's language, where it is one of the two; else English. */
const found = (): Language => {
  try {
    return /^de\b/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? 'de' : 'en'
  } catch {
    return 'en'
  }
}

let language: Language = found()

/** `wanted` as a person writes it, or nothing where it names no language: then the computer's is taken. */
export const languageIn = (wanted: unknown): Language | undefined => {
  const word = String(wanted ?? '').trim().toLowerCase()
  return /^(de|deutsch|german)$/.test(word) ? 'de' : /^(en|englisch|english)$/.test(word) ? 'en' : undefined
}

export const setLanguage = (wanted?: Language): void => {
  language = wanted ?? found()
}

export const tr = (en: string, de: string): string => (language === 'de' ? de : en)
export const percentText = (n: number): string => tr(`${n}%`, `${n} %`)

