// Restore the window after a take: drop the viewport override and the overlay cursor.
import { connect } from "./cdp.mjs";
const c = await connect();
await c.send("Emulation.clearDeviceMetricsOverride");
await c.evaluate(`document.getElementById('__cur')?.remove(); document.getElementById('__ripple')?.remove()`);
console.log("reset", await c.evaluate(`[innerWidth, innerHeight]`));
c.close();
