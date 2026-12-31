import fs from 'fs'
import path from 'path'
import { app, type BrowserWindow } from 'electron'
import { sql } from 'drizzle-orm'
import { getDb, getMigrationsFolder } from '~/shared/db'
import { mediaUrl } from '~/shared/storage/server'
import { chapterImageSmoke, type CleanedPanelRaw } from './chapterImageSmoke'

/**
 * `--smoke` (see smokeMode.ts): proves a PACKAGED build actually runs. A green `pnpm build` doesn't:
 * nextron lets a missing dependency ship, and a native module or asar-unpack mistake only shows at
 * launch. Checks what a bundle can silently lose, prints ONE JSON line, exits 0/1. No models, no
 * network, no sign-in: those are downloaded or remote, and absent on a CI runner by design.
 */
export async function runSmoke(win: BrowserWindow, startupError: unknown, cleanedPanelRaw: CleanedPanelRaw): Promise<never> {
  const consoleErrors: string[] = []
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error') consoleErrors.push(event.message.slice(0, 300))
  })
  const ceiling = setTimeout(() => finish({ timeout: 'no result within 90s' }), 90_000)

  const results: Record<string, unknown> = {}
  const check = async (name: string, fn: () => unknown | Promise<unknown>) => {
    try {
      const value = await fn()
      results[name] = value === undefined ? 'ok' : value
    } catch (err) {
      results[name] = { failed: err instanceof Error ? err.message : String(err) }
    }
  }

  await check('startup', () => {
    if (startupError) throw startupError
  })
  await check('migrations', () => {
    const journal = JSON.parse(fs.readFileSync(path.join(getMigrationsFolder(), 'meta', '_journal.json'), 'utf8'))
    const applied = getDb().get<{ n: number }>(sql`select count(*) as n from __drizzle_migrations`).n
    if (applied !== journal.entries.length) throw new Error(`${applied} applied of ${journal.entries.length}`)
    return `${applied} applied`
  })
  await check('mediaServer', async () => {
    const res = await fetch(mediaUrl('smoke-missing-asset'))
    if (res.status !== 404) throw new Error(`expected 404, got ${res.status}`)
  })
  await check('sharp', async () => {
    const sharp = (await import('sharp')).default
    await sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } })
      .png()
      .toBuffer()
  })
  // The video watermark's text is drawn by sharp/Pango from this bundled font (features/video/watermarkRender.ts).
  await check('watermarkFont', async () => {
    const sharp = (await import('sharp')).default
    const fontfile = path.join(process.resourcesPath, 'fonts', 'Figtree-Bold.ttf')
    if (!fs.existsSync(fontfile)) throw new Error(`missing ${fontfile}`)
    const { info } = await sharp({ text: { text: '@narator', fontfile, font: 'Figtree Bold 40', rgba: true, dpi: 72 } })
      .png()
      .toBuffer({ resolveWithObject: true })
    if (!info.width || !info.height) throw new Error('rendered nothing')
  })
  await check('onnxruntime', async () => {
    const ort = await import('onnxruntime-node')
    if (typeof ort.InferenceSession?.create !== 'function') throw new Error('InferenceSession missing')
  })
  await check('workers', () => {
    const missing = ['yolo', 'clip', 'kokoro'].filter((n) => !fs.existsSync(path.join(__dirname, 'ml', 'workers', `${n}.worker.js`)))
    if (missing.length) throw new Error(`missing: ${missing.join(', ')}`)
  })
  await check('renderer', async () => {
    if (win.webContents.isLoading()) await new Promise<void>((resolve) => win.webContents.once('did-finish-load', () => resolve()))
    // Give React a moment to mount and any late console error to arrive.
    await new Promise((resolve) => setTimeout(resolve, 3000))
    const children = await win.webContents.executeJavaScript('document.getElementById("__next")?.childElementCount ?? 0')
    if (!children) throw new Error('renderer root is empty')
  })
  await check('chapterImages', () => chapterImageSmoke(win, cleanedPanelRaw))
  await check('consoleErrors', () => {
    if (consoleErrors.length) throw new Error(consoleErrors.join(' | '))
  })

  clearTimeout(ceiling)
  return finish(results)

  function finish(r: Record<string, unknown>): never {
    const ok = !('timeout' in r) && Object.values(r).every((v) => !(typeof v === 'object' && v && 'failed' in v))
    process.stdout.write(`NARATOR_SMOKE ${JSON.stringify({ ok, version: app.getVersion(), electron: process.versions.electron, ...r })}\n`)
    app.exit(ok ? 0 : 1)
    return undefined as never
  }
}
