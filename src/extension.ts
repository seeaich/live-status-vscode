import { spawn } from 'node:child_process'
import * as path from 'node:path'
import * as vscode from 'vscode'

import { Engine } from './engine'
import { lookIn, settingOf } from './snapshot'
import { TRACKER } from './sources/plan'
import type { FromPanel, Picture, Prefs, Snapshot, ToPanel } from './snapshot'
import { BRAND, nameOfAgent } from './vendor/agents'
import { CARDS, orderIn } from './vendor/order'
import { agentsOf, backOf, crewOf } from './webview/model'

const VIEW = 'claudeLiveStatus.panel'
// An answer that comes this quickly finds the person still looking.
const QUICK = 15_000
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
  private before = new Map<string, { isBusy: boolean; isAsking: boolean; since: number }>()
  private chimedAt = 0
  private hasPanel = false

  constructor(private readonly context: vscode.ExtensionContext, private readonly log: vscode.LogOutputChannel) {
    this.engine = new Engine(undefined, what => this.log.warn(what))
    this.bar.name = 'Live Status'
    this.bar.command = 'claudeLiveStatus.show'
    this.timer = setInterval(() => void this.refresh(), 1500)
    void this.refresh()
  }

  dispose(): void {
    clearInterval(this.timer)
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
      this.snapshot = await this.engine.read(this.folders, this.isEverywhere, pictures)
      this.chimeFor(this.snapshot)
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

  private chimeFor(s: Snapshot): void {
    const next = new Map(s.sessions.map(x => [x.id, { isBusy: x.status.phase !== 'bereit', isAsking: x.status.phase === 'freigabe', since: x.status.turnStartedAt }]))
    let what: 'ask' | 'done' | undefined
    for (const [id, now] of next) {
      const was = this.before.get(id)
      if (!was) continue
      if (now.isAsking && !was.isAsking) what = 'ask'
      else if (!now.isBusy && was.isBusy && Date.now() - was.since >= QUICK) what ??= 'done'
    }
    this.before = next
    if (what) this.chime(what)
  }

  private chime(what: 'ask' | 'done'): void {
    if (!this.prefs.isLoud || Date.now() - this.chimedAt < 3000) return
    this.chimedAt = Date.now()
    const file = path.join(this.context.extensionPath, 'media', `${what}.wav`)
    const [program, args]: [string, string[]] =
      process.platform === 'win32'
        ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(New-Object Media.SoundPlayer $env:LIVE_STATUS_SOUND).PlaySync()']]
        : process.platform === 'darwin' ? ['afplay', [file]] : ['aplay', ['-q', file]]
    spawn(program, args, { env: { ...process.env, LIVE_STATUS_SOUND: file }, stdio: 'ignore', windowsHide: true }).on('error', error => this.log.warn(`Tone: ${error.message}`))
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
      this.chimedAt = 0
      if (isLoud) this.chime('done')
      this.send()
    }
    // A setting, so that every open window follows.
    if (m.type === 'look') {
      await vscode.workspace.getConfiguration('claudeLiveStatus').update('look', settingOf(m.look), vscode.ConfigurationTarget.Global)
      this.send()
    }
    if (m.type === 'open-session' && this.snapshot?.sessions.some(s => s.id === m.id))
      await vscode.env.openExternal(vscode.Uri.parse(`${vscode.env.uriScheme}://anthropic.claude-code/open?session=${encodeURIComponent(m.id)}`))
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
