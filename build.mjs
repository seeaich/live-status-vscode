import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { build } from 'esbuild'

mkdirSync('dist', { recursive: true })
const shared = { bundle: true, logLevel: 'warning', legalComments: 'eof' }
if (process.argv.includes('--test')) {
  await build({ ...shared, entryPoints: readdirSync('test').filter(f => f.endsWith('.test.ts')).map(f => `test/${f}`), outdir: 'dist/test', platform: 'node', format: 'cjs', target: 'node22' })
} else {
  await Promise.all([
    build({ ...shared, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', target: 'node22', external: ['vscode', 'node:sqlite'], minify: true }),
    build({ ...shared, entryPoints: ['src/webview/main.ts'], outfile: 'dist/panel.js', platform: 'browser', format: 'iife', target: 'chrome130', minify: true }),
  ])
  copyFileSync('src/webview/panel.css', 'dist/panel.css')
}
