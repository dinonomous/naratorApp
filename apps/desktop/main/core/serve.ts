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
      if (resolved) return net.fetch(pathToFileURL(resolved).toString())
      const ext = path.extname(filePath)
      const notFoundPage = !ext || ext === '.html' ? await fileAt(path.join(root, '404.html')) : null
      return notFoundPage
        ? new Response(await fs.readFile(notFoundPage), { status: 404, headers: { 'content-type': 'text/html' } })
        : new Response(null, { status: 404 })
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
