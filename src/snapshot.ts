// What the extension tells the panel: plain data, so that it can be sent as a message and compared as text.
import type { Today } from './sources/day'
import type { Agent, Brand, CardId, Call, Eta, Limit, Roadmap, Status, Step, Tokens } from './vendor/types'

export type Session = {
  id: string
  title: string
  folder: string
  cwd: string
  model: string
  status: Status
  steps: Step[]
  running: Call[]
  recent: Call[]
  agents: Agent[]
  /** Commands it left running, the oldest first, also after its turn. */
  background?: { what: string; startedAt: number }[]
  /** Its own, without its agents', since the person last gave it something to do. */
  tokens?: Tokens
  /** When the person last sent something: what ended before belongs to an earlier task. */
  taskAt: number
  updatedAt: number
  /** When anything was last written in it. */
  lastAt?: number
  /** When its job was over, what it left in the background included, and the gist of its last answer. */
  doneAt?: number
  said?: string
  guess?: { first: Eta; last: Eta; count: number; isAsked?: true }
}

/** One open VS Code window: `done` until the person has been in it, `end` for as long as nothing new was begun. */
export type WindowRow = {
  id: string
  name: string
  state: 'ask' | 'done' | 'work' | 'idle'
  text: string
  at?: number
  eta?: number
  isHere: boolean
  canOpen: boolean
  /** The conversation that waits for the person, and what it is about. */
  asks?: { lead: string; about: string }
  end?: { at: number; ms: number; text: string; lead: string; isFailed?: true; isStopped?: true }
}

/** Whether a conversation or one of its agents is at work. */
export const isAtWork = (s: Session): boolean => s.status.phase !== 'bereit' || s.agents.some(a => a.state === 'läuft')

export type ProviderLimits = {
  brand: Brand
  limits: Limit[]
  /** When these numbers were true. */
  at?: number
  /** Said in place of bars where the tool keeps no numbers on this computer. */
  note?: string
  /** Only the Usage Monitor keeps these numbers, and it has to run for fresh ones. */
  isMonitors?: true
  /** How many runs it had this week, where that is all there is to tell. */
  runs?: number
}

/** Something that waits for the person, with what the button does. */
export type Waiting = { title: string; text: string; button: string; action: 'approve' | 'tracker'; say?: string; items?: string[]; total?: number }

/** Where the project is at, in the words of its own plan. */
export type Project = { name: string; say: string; now: string; next: string; at: number }

export type Picture = { path: string; uri: string; at: number }

export type Snapshot = {
  sessions: Session[]
  /** Codex and Gemini runs, whoever started them. */
  guests: Agent[]
  limits: ProviderLimits[]
  roadmap: Roadmap | null
  waiting: Waiting | null
  project: Project | null
  /** Who is at work in other projects than this window's: one entry for each run. */
  elsewhere: { brand: Brand; folder: string }[]
  /** When each tool was last seen to finish something, in any project. */
  lastAt: Partial<Record<Brand, number>>
  typical: Record<string, number[]>
  pictures: Picture[]
  windows: WindowRow[]
  /** The day so far, where that card is on. */
  today: Today | null
  /** Whether it shows every project rather than this window's. */
  isEverywhere: boolean
}

/** How agents are drawn: as icons of their jobs, or as characters. */
export type Look = 'icons' | 'figures'
export const lookIn = (x: unknown): Look => (x === 'characters' ? 'figures' : 'icons')
/** What the setting calls it. */
export const settingOf = (look: Look): string => (look === 'figures' ? 'characters' : 'icons')

export type Prefs = { order: CardId[]; isLoud: boolean; look: Look }

export type ToPanel = { type: 'snapshot'; snapshot: Snapshot; prefs: Prefs; isDark: boolean }
export type FromPanel =
  | { type: 'ready' }
  | { type: 'order'; order: CardId[] }
  | { type: 'chime' }
  | { type: 'look'; look: Look }
  | { type: 'open-session'; id: string }
  | { type: 'open-report'; id: string }
  | { type: 'open-window'; id: string }
  | { type: 'open-picture'; path: string }
  | { type: 'waiting'; title: string; text: string }
  | { type: 'suggestions'; texts: string[] }
