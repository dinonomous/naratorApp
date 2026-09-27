/**
 * Puppeteer is used only for the scraper stage (main/pipeline/scrape.ts). We
 * skip its bundled-Chromium download and drive the system browser instead —
 * an Electron app has no reason to ship a second Chromium alongside its own,
 * and the bundled-download step is flaky in sandboxed/restricted-network
 * environments. See main/pipeline/scrape.ts for the executablePath lookup.
 */
module.exports = {
  skipDownload: true,
}
