import { existsSync } from 'fs'
import puppeteer, { type Page } from 'puppeteer'
import { scraperConfig as cfg } from '~/core/config'
import log from '~/core/logger'

/**
 * Scrape + download + stitch. Writes to storage tmp and hands off to
 * `importFile()` rather than fixed folders, and logs through `electron-log`.
 */

const SYSTEM_CHROME_CANDIDATES = [
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
]

async function resolveChromeExecutable(): Promise<string | undefined> {
  const fromEnv = process.env.PUPPETEER_EXECUTABLE_PATH
  if (fromEnv && existsSync(fromEnv)) return fromEnv
  try {
    const bundled = await puppeteer.executablePath()
    if (existsSync(bundled)) return bundled
  } catch {
    // Puppeteer's bundled Chromium download is skipped on purpose — see.puppeteerrc.cjs.
  }
  return SYSTEM_CHROME_CANDIDATES.find((p) => existsSync(p))
}

async function autoScroll(page: Page): Promise<void> {
  await page.evaluate(`
    new Promise((resolve) => {
      let pos = 0;
      const step = ${cfg.scrollStep};
      const timer = setInterval(() => {
        window.scrollBy(0, step);
        pos += step;
        if (pos >= document.body.scrollHeight) {
          clearInterval(timer);
          resolve(undefined);
        }
      }, ${cfg.scrollDelay});
    })
  `)
}

function imageSelectorFor(url: string): string {
  const host = new URL(url).hostname.replace(/^www\./, '')
  return cfg.hostImageSelectors[host] ?? cfg.imageItemsSelector
}

async function forceImageLoad(page: Page, selector: string): Promise<void> {
  await page.evaluate(`
    (function() {
      const imgs = document.querySelectorAll(${JSON.stringify(selector)});
      for (let i = 0; i < imgs.length; i++) {
        const el = imgs[i];
        const real = el.dataset.url || el.dataset.src || el.getAttribute('data-lazy-src');
        if (real) el.src = real;
        el.loading = 'eager';
      }
    })()
  `)
}

async function waitForImages(page: Page, selector: string): Promise<void> {
  await page.waitForFunction(
    `
    (function() {
      const imgs = document.querySelectorAll(${JSON.stringify(selector)});
      if (imgs.length === 0) return false;
      for (let i = 0; i < imgs.length; i++) {
        if (!imgs[i].complete || imgs[i].naturalHeight === 0) return false;
      }
      return true;
    })()
  `,
    { timeout: cfg.imageLoadWait },
  )
}

async function extractImageUrls(page: Page, selector: string): Promise<string[]> {
  // The string form of `evaluate` is untyped (`unknown`) — the IIFE below
  // returns string[].
  return page.evaluate(`
    (function() {
      const imgs = document.querySelectorAll(${JSON.stringify(selector)});
      const urls = [];
      for (let i = 0; i < imgs.length; i++) {
        const src = imgs[i].src;
        if (src && src.startsWith('http')) urls.push(src);
      }
      return urls;
    })()
  `) as Promise<string[]>
}

export async function scrapeEpisode(url: string): Promise<{ urls: string[]; title: string }> {
  let target: URL
  try {
    target = new URL(url)
  } catch {
    throw new Error('Enter a valid chapter URL.')
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error('Only http:// and https:// chapter URLs can be opened.')
  }
  log.info('[scrape] Launching browser…')
  const executablePath = await resolveChromeExecutable()
  if (!executablePath) {
    throw new Error(
      'Chrome not found. Install it with: npx puppeteer browsers install chrome ' +
        '(or set PUPPETEER_EXECUTABLE_PATH to your Chrome binary).',
    )
  }
  const browser = await puppeteer.launch({
    headless: true,
    executablePath,
    args: ['--disable-dev-shm-usage'],
  })

  const selector = imageSelectorFor(url)
  try {
    const page = await browser.newPage()
    await page.setViewport(cfg.viewport)
    await page.setUserAgent(cfg.userAgent)

    await page.setRequestInterception(true)
    page.on('request', (req) => {
      if (req.resourceType() === 'media') req.abort()
      else req.continue()
    })

    log.info(`[scrape] Navigating -> ${url}`)
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 90000 })
    await new Promise((r) => setTimeout(r, cfg.pageLoadWait))

    const titleText = await page.evaluate(() => {
      const titleTag = document.querySelector('.subj_info .subj, .viewer_header .title, .title_area .title, title')
      return titleTag ? titleTag.textContent : null
    })
    const title = titleText
      ? titleText
          .trim()
          .replace(/[^a-z0-9]/gi, '_')
          .toLowerCase()
      : 'webtoon'
    log.info(`[scrape] Series: ${title}`)

    log.info('[scrape] Scrolling page to trigger lazy-loading...')
    await autoScroll(page)

    log.info('[scrape] Resetting scroll to top...')
    await page.evaluate(() => window.scrollTo(0, 0))
    await new Promise((r) => setTimeout(r, 500))

    log.info('[scrape] Forcing eager image load...')
    await forceImageLoad(page, selector)

    log.info('[scrape] Waiting for all panel images to finish loading...')
    await waitForImages(page, selector)

    log.info('[scrape] Extracting image URLs...')
    const urls = await extractImageUrls(page, selector)

    if (urls.length === 0) {
      throw new Error('No images found. The selector may need updating or the site blocked the request.')
    }

    log.info(`[scrape] Found ${urls.length} panel image(s).`)
    return { urls, title }
  } finally {
    await browser.close()
    log.info('[scrape] Browser closed.')
  }
}
