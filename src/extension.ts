import { spawn } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { BADGE, badgeOf } from './badge'
import { Engine, usualHomes } from './engine'
import { Guesses } from './guesses'
import { POPUP, popupXml } from './popup'
import { lookIn, settingOf } from './snapshot'
import { SharedDay } from './sources/day'
import { isInside } from './sources/util'
import { TRACKER } from './sources/plan'
import type { FromPanel, Picture, Prefs, Snapshot, ToPanel, WindowRow } from './snapshot'
import { BRAND, nameOfAgent } from './vendor/agents'
import { CARDS, orderIn } from './vendor/order'
import { agentsOf, backOf, crewOf } from './webview/model'
import { lasting } from './webview/more'
import { Seen, Windows, markOfWindow, speaks } from './windows'
import type { Open } from './windows'

const VIEW = 'claudeLiveStatus.panel'
// An answer that comes this quickly finds the person still looking.
const QUICK = 15_000
// A question that is answered this quickly, by the person or by a rule of theirs, needs no telling.
const PATIENCE = 3000
const SKIPPED = '**/{node_modules,_helper,.git,.venv,venv,dist,build,.next,__pycache__,.pytest_cache}/**'

class Panel implements vscode.WebviewViewProvider, vscode.Disposable {
  private view: vscode.WebviewView | undefined
  private readonly engine: Engine
  private snapshot: Snapshot | undefined
  private sent = ''
  private files: { path: string; at: number }[] = []
  private picturesAt = 0
  private isReading = false
  private readonly timer: NodeJS.Timeout
  private readonly bar = vscode.window.createStatusBarItem('claudeLiveStatus.bar', vscode.StatusBarAlignment.Right, 90)
  private readonly windows: Windows
  private readonly guesses: Guesses
  private readonly day: SharedDay
  private readonly seen: Seen
  private keptAt = 0
  private isNumbering = false
  private mark = ''
  private workFrom = 0
  private askFrom: number | undefined
  private stateBefore: WindowRow['state'] | undefined
  private hasPanel = false

  constructor(private readonly context: vscode.ExtensionContext, private readonly log: vscode.LogOutputChannel) {
    this.engine = new Engine(undefined, what => this.log.warn(what))
    const kept = context.globalStorageUri.fsPath
    this.windows = new Windows(path.join(kept, 'windows'), String(process.pid))
    this.guesses = new Guesses(kept)
    this.day = new SharedDay(usualHomes().claude, path.join(kept, 'today.json'))
    // Kept over a restart, so that what was finished before it is not lost.
    this.seen = new Seen(context.workspaceState.get('seenAt', Date.now()), Date.now())
    this.bar.name = 'Live Status'
    this.bar.command = 'claudeLiveStatus.show'
    this.timer = setInterval(() => void this.refresh(), 1500)
    void this.refresh()
  }

  dispose(): void {
    clearInterval(this.timer)
    this.windows.leave()
    this.bar.dispose()
  }

  private get folders(): string[] {
    return (vscode.workspace.workspaceFolders ?? []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath)
  }
  private get isEverywhere(): boolean {
    return this.context.workspaceState.get('everywhere', false)
  }
  private get prefs(): Prefs {
    return { order: orderIn(this.context.globalState.get('order')), isLoud: this.context.globalState.get('isLoud', false), look: lookIn(vscode.workspace.getConfiguration('claudeLiveStatus').get('look')) }
  }

  /** For the test that runs in VS Code itself. */
  get state(): { hasPanel: boolean; snapshot: Snapshot | undefined } {
    return { hasPanel: this.hasPanel, snapshot: this.snapshot }
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view
    this.sent = ''
    const dist = vscode.Uri.joinPath(this.context.extensionUri, 'dist')
    view.webview.options = { enableScripts: true, localResourceRoots: [dist, ...(vscode.workspace.workspaceFolders ?? []).map(f => f.uri)] }
    const script = view.webview.asWebviewUri(vscode.Uri.joinPath(dist, 'panel.js'))
    const style = view.webview.asWebviewUri(vscode.Uri.joinPath(dist, 'panel.css'))
    const own = view.webview.cspSource
    // Sizes are set through the page's own objects, which this policy leaves alone.
    view.webview.html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${own} data:; script-src ${own}; style-src ${own};"><link rel="stylesheet" href="${style}"><title>Live Status</title></head><body><main id="panel" aria-label="Live Status"></main><script src="${script}"></script></body></html>`
    view.webview.onDidReceiveMessage((m: FromPanel) => void this.heard(m).catch(error => this.log.error(error)))
    view.onDidChangeVisibility(() => view.visible && void this.refresh())
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined
    })
  }

  private async refresh(): Promise<void> {
    if (this.isReading) return
    this.isReading = true
    try {
      void this.findPictures().catch(error => this.log.error(error))
      const pictures: Picture[] = this.view ? this.files.map(f => ({ path: f.path, at: f.at, uri: `${this.view!.webview.asWebviewUri(vscode.Uri.file(f.path))}?${Math.round(f.at)}` })) : []
      const { me } = this
      await this.windows.tell(me).catch(error => this.log.warn(String(error)))
      const open = await this.windows.all(me)
      const settings = vscode.workspace.getConfiguration('claudeLiveStatus')
      const hasToday = settings.get('today', false)
      if (hasToday && this.view?.visible)
        void this.day.refresh(open.flatMap(o => o.folders.map(folder => ({ name: o.folders.length > 1 ? path.basename(folder) : o.name, folder }))), this.engine.runs).catch(error => this.log.warn(String(error)))
      const read = await this.engine.read(this.folders, this.isEverywhere, pictures, open, me.id, hasToday ? this.day.today : null)
      // One window keeps the record for all of them.
      if (open[0]?.id === me.id) {
        await this.guesses.keep(this.engine.sessions).catch(error => this.log.warn(String(error)))
        this.number(settings.get('taskbarNumber', false) ? read.windows : [])
      }
      await this.follow(read)
      this.snapshot = settings.get('windows', true) ? read : { ...read, windows: [] }
      this.showBar(this.snapshot)
      this.send()
    } catch (error) {
      this.log.error(error as Error)
    } finally {
      this.isReading = false
    }
  }

  /** Sends what is known, if any of it is new to the panel. */
  send(): void {
    if (!this.view?.visible || !this.snapshot) return
    const { kind } = vscode.window.activeColorTheme
    const message: ToPanel = { type: 'snapshot', snapshot: this.snapshot, prefs: this.prefs, isDark: kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast }
    const text = JSON.stringify(message)
    if (text === this.sent) return
    this.sent = text
    void this.view.webview.postMessage(message)
  }

  private async findPictures(): Promise<void> {
    if (!vscode.workspace.getConfiguration('claudeLiveStatus').get('pictures', true) || !this.folders.length) {
      this.files = []
      return
    }
    if (!this.view?.visible || Date.now() - this.picturesAt < 30_000) return
    this.picturesAt = Date.now()
    const found = await vscode.workspace.findFiles('**/*.{png,jpg,jpeg,webp}', SKIPPED, 3000)
    const files: { path: string; at: number }[] = []
    for (let i = 0; i < found.length; i += 100)
      await Promise.all(
        found.slice(i, i + 100).map(async uri => {
          const s = await Promise.resolve(vscode.workspace.fs.stat(uri)).catch(() => null)
          // Smaller ones are icons.
          if (s && s.size > 12_000) files.push({ path: uri.fsPath, at: s.mtime })
        }),
      )
    this.files = files.sort((a, b) => b.at - a.at).slice(0, 12)
  }

  private showBar(s: Snapshot): void {
    const { rows, tiles, using, asking, shown } = crewOf(s, Date.now())
    const back = backOf(shown, asking, Date.now())
    const isAsking = asking > 0
    const who = (['claude', 'codex', 'gemini'] as const).filter(b => tiles[b].here).map(b => `${BRAND[b].name} ${tiles[b].here}`).join(' · ')
    if (this.view) this.view.badge = asking ? { value: asking, tooltip: `${asking} ${asking === 1 ? 'needs' : 'need'} your OK` } : undefined
    if (!vscode.workspace.getConfiguration('claudeLiveStatus').get('statusBar', true)) return this.bar.hide()
    this.bar.text = `${isAsking ? '$(bell-dot)' : using.size ? '$(sync~spin)' : '$(check)'} ${isAsking ? 'Approval needed' : using.size ? [who, back && (back.isLate ? back.rest : `${back.rest}, ${back.text.replace('Back around', 'back')}`)].filter(Boolean).join(', ') : 'LLMs idle'}`
    this.bar.tooltip = (back ? `${back.text}, ${back.rest}${back.note && `: ${back.note}`}\n` : '') + rows.map(r => `${BRAND[r.brand ?? 'claude'].name}${r.name && ` · ${r.name}`}: ${r.doing}`).join('\n')
    this.bar.backgroundColor = isAsking ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined
    this.bar.show()
  }

  /** This window, as the others are told of it. */
  private get me(): Open {
    const { state } = vscode.window
    const wroteAt = Math.max(0, ...this.engine.sessions.filter(x => this.folders.some(f => isInside(x.cwd, f))).map(x => x.taskAt))
    const isActive = this.seen.look(state.focused, state.active, wroteAt, Date.now())
    // Now and then while it is in front, and once more as it is left.
    if (this.seen.at > this.keptAt && (!isActive || this.seen.at - this.keptAt > 20_000)) {
      this.keptAt = this.seen.at
      void this.context.workspaceState.update('seenAt', this.keptAt)
    }
    const { workspaceFile, name } = vscode.workspace
    const { folders } = this
    const target = workspaceFile?.scheme === 'file' ? workspaceFile.fsPath : (folders[0] ?? '')
    return { id: this.windows.id, name: (name ?? 'No folder open').replace(/ \(Workspace\)$/, ''), folders, target, seenAt: this.seen.at, isActive }
  }

  /** Marks this window's name, and tells of a job once all of it is over. */
  private async follow(s: Snapshot): Promise<void> {
    const row = s.windows.find(r => r.isHere)
    const mark = markOfWindow(row)
    if (mark !== this.mark) {
      this.mark = mark
      await vscode.commands.executeCommand('setContext', 'claudeLiveStatus.mark', mark)
    }
    const isLooking = this.seen.isPresent
    if (row?.state !== 'ask') this.askFrom = undefined
    else if (this.askFrom === undefined) this.askFrom = Date.now()
    else if (Date.now() - this.askFrom >= PATIENCE && this.askFrom > 0) {
      // Told once for each time it stops.
      this.askFrom = 0
      const how = this.settingFor('whenAsked')
      if (speaks(s.windows, row))
        this.tell({ ...((this.prefs.isLoud || how === 'popup and sound') && { tone: 'ask' as const }), ...(how !== 'off' && !isLooking && { title: `${row.name} needs your OK`, body: row.asks?.about }) })
    }
    const was = this.stateBefore
    this.stateBefore = row?.state
    if (row?.state === 'work' && was !== 'work' && was !== 'ask') this.workFrom = Date.now()
    if (!row || !was || was === row.state) return
    const { end } = row
    // Stopped by the person, closed with its work unfinished, or an answer so quick that it finds them still looking.
    if ((was !== 'work' && was !== 'ask') || row.state === 'work' || row.state === 'ask' || !end || end.isStopped || end.ms < QUICK || end.at < this.workFrom || !speaks(s.windows, row)) return
    const how = this.settingFor('whenFinished')
    this.tell({
      ...((this.prefs.isLoud || how === 'popup and sound') && { tone: 'done' as const }),
      ...(how !== 'off' && !isLooking && { title: end.isFailed ? `${row.name} stopped with an error` : `${row.name} is finished`, body: [end.text, `Took ${lasting(end.ms)}.`].filter(Boolean).join(' ') }),
    })
  }
  private settingFor(name: 'whenFinished' | 'whenAsked'): 'off' | 'popup' | 'popup and sound' {
    const how = vscode.workspace.getConfiguration('claudeLiveStatus').get(name)
    return how === 'popup' || how === 'popup and sound' ? how : 'off'
  }

  private tell({ tone, title, body = '' }: { tone?: 'ask' | 'done'; title?: string; body?: string | undefined }): void {
    const isWindows = process.platform === 'win32'
    if (title && !isWindows) void vscode.window.showInformationMessage(`${title}. ${body}`)
    if (!tone && !(title && isWindows)) return
    const file = tone ? path.join(this.context.extensionPath, 'media', `${tone}.wav`) : ''
    const popup = title && isWindows ? popupXml(title, body, `${vscode.env.uriScheme}://${this.context.extension.id}/window?id=${this.windows.id}&name=${encodeURIComponent(this.me.name)}`) : ''
    const [program, args]: [string, string[]] = isWindows ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', POPUP]] : process.platform === 'darwin' ? ['afplay', [file]] : ['aplay', ['-q', file]]
    this.run(program, args, file, { LIVE_STATUS_POPUP: popup, LIVE_STATUS_APP: this.appId })
  }
  private run(program: string, args: string[], file: string, more: Record<string, string>, over: () => void = () => undefined): void {
    const run = spawn(program, args, { env: { ...process.env, LIVE_STATUS_SOUND: file, ...more }, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true })
    run.on('error', error => {
      this.log.warn(`Alert: ${error.message}`)
      over()
    })
    run.on('exit', over)
    run.stderr?.on('data', what => this.log.warn(`Alert: ${String(what).trim()}`))
  }
  /** The number on the taskbar icon. What was last put there is in a file, for whichever window does it next. */
  private number(rows: WindowRow[]): void {
    // One after the other: on a busy computer an older one could else come last and stay.
    if (process.platform !== 'win32' || this.isNumbering) return
    const { number, color, what, marked } = badgeOf(rows)
    const owner = String(process.ppid)
    // A window that was opened since has none yet.
    const now = number ? [owner, number, color, ...rows.map(r => `${r.id}${r.state === 'ask' || r.state === 'done' ? '!' : ''}`)].join('|') : owner
    const file = path.join(this.context.globalStorageUri.fsPath, 'badge.txt')
    let was = ''
    try {
      was = readFileSync(file, 'utf8')
    } catch {
      // None was ever set.
    }
    if (was === now) return
    writeFileSync(file, now)
    // The taskbar can keep the number of a window that is gone, also over a restart: it is taken away then too.
    if (!number && !was.includes('|')) return
    this.isNumbering = true
    this.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', BADGE], '', { LIVE_STATUS_OWNER: owner, LIVE_STATUS_NUMBER: number, LIVE_STATUS_COLOR: color, LIVE_STATUS_WHAT: what, LIVE_STATUS_MARKED: String(marked) }, () => (this.isNumbering = false))
  }
  /** Under which name Windows knows this editor. */
  private get appId(): string {
    try {
      return String(JSON.parse(readFileSync(path.join(vscode.env.appRoot, 'product.json'), 'utf8')).win32AppUserModelId)
    } catch {
      return 'Microsoft.VisualStudioCode'
    }
  }

  /** Goes to a window that is open, and to no other place. */
  async goTo(id: string, name?: string): Promise<void> {
    const open = await this.windows.all(this.me)
    // One that was reloaded has another number by now.
    const to = open.find(o => o.id === id) ?? open.find(o => o.name === name)
    if (!to?.target || to.id === this.windows.id) return
    await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(to.target), { forceNewWindow: true })
  }

  private async handToClaude(text: string): Promise<void> {
    await vscode.env.clipboard.writeText(text)
    await Promise.resolve(vscode.commands.executeCommand('claude-vscode.focus')).catch(() => undefined)
    void vscode.window.showInformationMessage('Copied. Paste it into the Claude chat you want, then send.')
  }

  private async heard(m: FromPanel): Promise<void> {
    if (m.type === 'ready') {
      this.hasPanel = true
      this.sent = ''
      this.send()
      await this.refresh()
    }
    if (m.type === 'order') await this.context.globalState.update('order', orderIn(m.order))
    if (m.type === 'chime') {
      const isLoud = !this.prefs.isLoud
      await this.context.globalState.update('isLoud', isLoud)
      if (isLoud) this.tell({ tone: 'done' })
      this.send()
    }
    // A setting, so that every open window follows.
    if (m.type === 'look') {
      await vscode.workspace.getConfiguration('claudeLiveStatus').update('look', settingOf(m.look), vscode.ConfigurationTarget.Global)
      this.send()
    }
    if (m.type === 'open-session' && this.snapshot?.sessions.some(s => s.id === m.id))
      await vscode.env.openExternal(vscode.Uri.parse(`${vscode.env.uriScheme}://anthropic.claude-code/open?session=${encodeURIComponent(m.id)}`))
    if (m.type === 'open-window') await this.goTo(m.id)
    if (m.type === 'open-report' && this.snapshot) {
      const agent = agentsOf(this.snapshot).find(a => a.id === m.id)
      if (!agent) return
      const content = `# ${nameOfAgent(agent)}: ${agent.description}\n\n${agent.model ? `Model: ${agent.model}\n\n` : ''}## Task\n\n${agent.task || 'Not known.'}\n\n## Report\n\n${agent.answer ?? ''}\n`
      await vscode.window.showTextDocument(await vscode.workspace.openTextDocument({ language: 'markdown', content }), { preview: true })
    }
    if (m.type === 'open-picture' && this.files.some(f => f.path === m.path)) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(m.path))
    if (m.type === 'waiting') {
      const plan = this.engine.plan
      // The plan can have moved on between the drawing and the click: then what is asked now is shown first.
      if (plan?.waiting?.title !== m.title || plan.waiting.text !== m.text) return this.refresh()
      if (plan?.waiting?.action === 'approve' && plan.waiting.say) await this.handToClaude(plan.waiting.say)
      else if (plan) {
        const page = vscode.Uri.file(path.join(plan.root, path.dirname(TRACKER), 'status.html'))
        const hasPage = await Promise.resolve(vscode.workspace.fs.stat(page)).then(() => true, () => false)
        // In a folder the person does not trust its page is not run, only its text shown.
        if (hasPage && vscode.workspace.isTrusted) await vscode.env.openExternal(page)
        else await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(path.join(plan.root, TRACKER)))
      }
    }
    if (m.type === 'suggestions' && m.texts.length)
      await this.handToClaude(m.texts.length === 1 ? `Please carry out this suggestion: ${m.texts[0]}` : `Please carry out these suggestions:\n${m.texts.map(t => `- ${t}`).join('\n')}`)
  }

  async setEverywhere(on: boolean): Promise<void> {
    await this.context.workspaceState.update('everywhere', on)
    await vscode.commands.executeCommand('setContext', 'claudeLiveStatus.isEverywhere', on)
    await this.refresh()
  }
  async reset(): Promise<void> {
    await this.context.globalState.update('order', CARDS)
    this.send()
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<{ state: () => { hasPanel: boolean; snapshot: Snapshot | undefined } }> {
  const log = vscode.window.createOutputChannel('Live Status', { log: true })
  const panel = new Panel(context, log)
  const show = (): Thenable<unknown> => vscode.commands.executeCommand(`${VIEW}.focus`)
  // Lets `${liveStatus}` stand in the setting `window.title`. VS Code has this for its own use only: without it no mark.
  await Promise.resolve(vscode.commands.executeCommand('registerWindowTitleVariable', 'liveStatus', 'claudeLiveStatus.mark')).catch(error => log.warn(`No mark in the window's name: ${String(error)}`))
  context.subscriptions.push(
    log,
    panel,
    vscode.window.registerWebviewViewProvider(VIEW, panel),
    vscode.window.onDidChangeActiveColorTheme(() => panel.send()),
    vscode.workspace.onDidChangeConfiguration(e => e.affectsConfiguration('claudeLiveStatus') && panel.send()),
    vscode.commands.registerCommand('claudeLiveStatus.show', show),
    vscode.commands.registerCommand('claudeLiveStatus.everywhere', () => panel.setEverywhere(true)),
    vscode.commands.registerCommand('claudeLiveStatus.here', () => panel.setEverywhere(false)),
    vscode.commands.registerCommand('claudeLiveStatus.reset', () => panel.reset()),
    ...(['today', 'windows'] as const).flatMap(card => ([['show', true], ['hide', false]] as const).map(([verb, on]) =>
      vscode.commands.registerCommand(`claudeLiveStatus.${verb}-${card}`, () => vscode.workspace.getConfiguration('claudeLiveStatus').update(card, on, vscode.ConfigurationTarget.Global)))),
    vscode.window.registerUriHandler({ handleUri: uri => {
      const asked = new URLSearchParams(uri.query)
      return uri.path === '/window' ? panel.goTo(asked.get('id') ?? '', asked.get('name') ?? '') : undefined
    } }),
  )
  await vscode.commands.executeCommand('setContext', 'claudeLiveStatus.isEverywhere', context.workspaceState.get('everywhere', false))
  // Shown by itself once, so that it is found; after that it stays as it is left.
  if (!context.globalState.get('hasShown')) {
    await context.globalState.update('hasShown', true)
    // Without taking the keyboard from whoever is typing.
    await Promise.resolve(vscode.commands.executeCommand(`${VIEW}.open`, { preserveFocus: true })).catch(error => log.warn(String(error)))
  }
  return { state: () => panel.state }
}
