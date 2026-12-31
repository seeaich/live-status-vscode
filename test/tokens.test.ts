// The add-on uses no tokens, because it has no way to reach an LLM. This fails as soon as that changes.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'

const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter(f => f.endsWith('.ts')).map(f => ({ name: f.replaceAll('\\', '/'), text: readFileSync(`src/${f}`, 'utf8') }))
const LOCAL = ['node:child_process', 'node:fs', 'node:fs/promises', 'node:os', 'node:path', 'node:sqlite', 'vscode']

test('it loads nothing that can reach the network', () => {
  assert.ok(files.length > 15)
  for (const { name, text } of files)
    for (const [, what] of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*|getBuiltinModule\s*\(\s*)['"`]([^'"`]+)['"`]/g))
      assert.ok(what!.startsWith('.') || LOCAL.includes(what!) || what === 'json5', `${name} loads ${what}`)
})

test('it asks no LLM and starts no program but the one that plays a tone, shows a popup and sets the number', () => {
  for (const { name, text } of files) {
    assert.doesNotMatch(text, /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|importScripts)\s*\(|\bvscode\.(?:lm|chat)\b|\bsendRequest\b|\bcreateTerminal\b/, name)
    if (!text.includes('node:child_process')) continue
    assert.equal(name, 'extension.ts')
    assert.deepEqual(text.match(/import .* from 'node:child_process'/g), ["import { spawn } from 'node:child_process'"])
    assert.deepEqual(text.match(/\bspawn\(.*?LIVE_STATUS_SOUND/g), ['spawn(program, args, { env: { ...process.env, LIVE_STATUS_SOUND'])
    assert.equal(text.match(/\bspawn\(/g)?.length, 1)
  }
})

test('the page itself may load nothing from outside', () => {
  const policy = /Content-Security-Policy" content="([^"]+)"/.exec(files.find(f => f.name === 'extension.ts')!.text)![1]!
  assert.match(policy, /default-src 'none'/)
  assert.doesNotMatch(policy, /connect-src|https?:|\*/)
})
