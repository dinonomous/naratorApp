import { connect } from './cdp.mjs'
const c = await connect()
console.log(
  c.url,
  await c.evaluate(
    `Promise.all([window.trpc.account.status.query().then(r=>r.state), window.trpc.pipeline.activeRuns.query().then(r=>r.length)]).then(JSON.stringify)`,
  ),
)
c.close()
