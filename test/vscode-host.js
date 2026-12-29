// Runs inside a real VS Code: the extension starts, the panel's own script answers, and a snapshot comes in.
const vscode = require('vscode')
const fs = require('node:fs')
exports.run = async () => {
  const ext = vscode.extensions.getExtension('seeaich.claude-live-status')
  const out = { version: vscode.version, found: Boolean(ext) }
  try {
    const api = await ext.activate()
    for (let i = 0; i < 40 && !(api.state().hasPanel && api.state().snapshot); i++) await new Promise(r => setTimeout(r, 500))
    for (let i = 0; i < 24 && !api.state().snapshot?.pictures.length; i++) await new Promise(r => setTimeout(r, 500))
    const { hasPanel, snapshot } = api.state()
    let sqlite = true
    try { require('node:sqlite') } catch { sqlite = false }
    Object.assign(out, { hasPanel, sqlite, sessions: snapshot?.sessions.length, limits: snapshot?.limits.map(l => `${l.brand}:${l.limits.length}`), pictures: snapshot?.pictures.length, roadmap: snapshot?.roadmap?.stretches.length })
    for (const c of ['everywhere', 'here', 'reset', 'show']) await vscode.commands.executeCommand(`claudeLiveStatus.${c}`)
    out.commands = 'ok'
    await new Promise(r => setTimeout(r, Number(process.env.LIVE_STATUS_HOLD || 0)))
  } catch (e) { out.error = String(e?.stack || e) }
  fs.writeFileSync(process.env.LIVE_STATUS_OUT, JSON.stringify(out, null, 1))
  if (!out.hasPanel || out.error) throw new Error('failed')
}
