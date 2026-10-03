import { session, sleep } from './rec.mjs'
const r = await session()
await r.go('/home', 2000)
let n = 0
r.c.on((m) => {
  if (m.method === 'Page.screencastFrame') {
    n++
    r.c.send('Page.screencastFrameAck', { sessionId: m.params.sessionId })
  }
})
await r.c.send('Page.startScreencast', { format: 'jpeg', quality: 50, maxWidth: 960, maxHeight: 540 })
const t = Date.now()
for (let i = 0; i < 4; i++) {
  await r.move(400 + i * 300, 300 + (i % 2) * 300, 700)
}
await r.c.send('Page.stopScreencast')
console.log('fps', (n / ((Date.now() - t) / 1000)).toFixed(1), 'focus', await r.c.evaluate('document.hasFocus()'))
await r.done()
