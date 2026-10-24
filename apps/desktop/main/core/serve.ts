import { createHash } from 'crypto'
import fs from 'fs/promises'
import path from 'path'
import { pathToFileURL } from 'url'
import { app, net, protocol } from 'electron'

/**
 * Serves the renderer's static export (app/) on `app://`, replacing electron-serve,
 * whose `registerFileProtocol` is deprecated and whose newer majors are ESM-only.
 * Same resolution: a file as-is, else a directory's index.html (the export uses
 * trailingSlash, so every page is a directory). Anything else is a 404; a missing
 * page gets the export's own 404.html. electron-serve fell back to a root
 * index.html here, which this export never has.
 * Must be called before app ready: privileged schemes are registered at startup.
 */
export function serveAppDirectory(directory: string, scheme = 'app'): void {
  const root = path.resolve(app.getAppPath(), directory)

  protocol.registerSchemesAsPrivileged([
    { scheme, privileges: { standard: true, secure: true, allowServiceWorkers: true, supportFetchAPI: true, corsEnabled: true } },
  ])

  app.whenReady().then(() => {
    protocol.handle(scheme, async (request) => {
      const filePath = path.join(root, decodeURIComponent(new URL(request.url).pathname))
      // URL parsing already collapses `..`, but a file outside app/ must never be served.
      if (filePath !== root && !filePath.startsWith(root + path.sep)) return new Response(null, { status: 403 })

      const resolved = (await fileAt(filePath)) ?? (await fileAt(path.join(filePath, 'index.html')))
      if (resolved?.endsWith('.html')) return htmlWithCsp(await fs.readFile(resolved, 'utf8'), 200)
      if (resolved) return net.fetch(pathToFileURL(resolved).toString())
      const ext = path.extname(filePath)
      const notFoundPage = !ext || ext === '.html' ? await fileAt(path.join(root, '404.html')) : null
      return notFoundPage ? htmlWithCsp(await fs.readFile(notFoundPage, 'utf8'), 404) : new Response(null, { status: 404 })
    })
  })
}

async function fileAt(p: string): Promise<string | null> {
  try {
    return (await fs.stat(p)).isFile() ? p : null
  } catch {
    return null
  }
}

/**
 * The packaged renderer's Content-Security-Policy (dev runs Next's dev server, which needs eval, so
 * this is packaged-only by construction). Scripts: the export's own files plus its executable inline
 * scripts by hash (today only _document's theme boot), hashed per response so editing that script can
 * never silently break the page. Media and images come from the 127.0.0.1 media server; covers from
 * https. Styles stay 'unsafe-inline': Radix and the editor position everything with style attributes.
 */
function htmlWithCsp(html: string, status: number): Response {
  const hashes = [...html.matchAll(/<script(?![^>]*\b(?:src|type)=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    ([, body]) => `'sha256-${createHash('sha256').update(body).digest('base64')}'`,
  )
  const local = 'http://127.0.0.1:*'
  const csp = [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(' ')}`.trimEnd(),
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob: https: ${local}`,
    `media-src 'self' blob: ${local}`,
    `connect-src 'self' ${local}`,
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
  return new Response(html, { status, headers: { 'content-type': 'text/html', 'content-security-policy': csp } })
}
