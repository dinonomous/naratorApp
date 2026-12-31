import type { BrowserWindow } from 'electron'

/** DOM and input helpers the packaged smoke drives the renderer with. */

export async function waitUntil(test: () => boolean | Promise<boolean>, label: string) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    if (await test()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error(`Timed out: ${label}`)
}

export async function waitFor(win: BrowserWindow, expression: string, label: string) {
  try {
    await waitUntil(async () => Boolean(await win.webContents.executeJavaScript(expression)), label)
  } catch (error) {
    const text = await win.webContents.executeJavaScript('document.body?.innerText?.slice(0, 600) ?? ""').catch(() => '')
    throw new Error(`${error instanceof Error ? error.message : String(error)}; page: ${text}`)
  }
}

export async function scrollTo(win: BrowserWindow, y: number, width: number) {
  await win.webContents.executeJavaScript(`(() => {
    const scroll = document.querySelector('[data-chapter-scroll]');
    const page = document.querySelector('[data-chapter-image]');
    scroll.scrollTop = ${y} * page.getBoundingClientRect().width / ${width} - scroll.clientHeight / 2;
  })()`)
  await new Promise((resolve) => setTimeout(resolve, 100))
}

export function point(win: BrowserWindow, x: number, y: number, width: number): Promise<{ x: number; y: number }> {
  return win.webContents.executeJavaScript(`(() => {
    const r = document.querySelector('[data-chapter-image]').getBoundingClientRect();
    return {x: Math.round(r.left + ${x} * r.width / ${width}), y: Math.round(r.top + ${y} * r.width / ${width})};
  })()`)
}

export function click(win: BrowserWindow, p: { x: number; y: number }) {
  return win.webContents.executeJavaScript(`(() => {
    const target = document.elementFromPoint(${p.x}, ${p.y});
    target?.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: ${p.x}, clientY: ${p.y}, button: 0 }));
  })()`)
}

export async function drag(win: BrowserWindow, a: { x: number; y: number }, b: { x: number; y: number }) {
  const move = { x: Math.round((a.x + b.x) / 2), y: Math.round((a.y + b.y) / 2) }
  const fire = (type: string, point: { x: number; y: number }, buttons: number) =>
    win.webContents.executeJavaScript(`(() => {
    const target = document.querySelector('[data-chapter-image]');
    target.dispatchEvent(new PointerEvent(${JSON.stringify(type)}, {
      bubbles: true, clientX: ${point.x}, clientY: ${point.y}, button: 0, buttons: ${buttons}, pointerId: 1, pointerType: 'mouse', isPrimary: true,
    }));
  })()`)
  await fire('pointerdown', a, 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await fire('pointermove', move, 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await fire('pointermove', b, 1)
  await new Promise((resolve) => setTimeout(resolve, 20))
  await fire('pointerup', b, 0)
}
