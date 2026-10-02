// Minimal CDP client for the dev app's renderer (pnpm dev exposes :5858).
// Picks the app page by url: the DevTools window is also a "page" target, and driving it crashes the app.
export async function connect() {
  const targets = await (await fetch("http://localhost:5858/json")).json();
  const t = targets.find((t) => t.type === "page" && t.url.startsWith("http://localhost:8888"));
  if (!t) throw new Error("no app target: " + targets.map((t) => t.url).join(", "));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => {
    ws.onopen = r;
    ws.onerror = j;
  });
  let id = 0;
  const pending = new Map();
  const handlers = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) {
      const { res, rej } = pending.get(d.id);
      pending.delete(d.id);
      d.error ? rej(new Error(JSON.stringify(d.error))) : res(d.result);
    } else if (d.method) handlers.forEach((h) => h(d));
  };
  const send = (method, params = {}) =>
    new Promise((res, rej) => {
      const i = ++id;
      pending.set(i, { res, rej });
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  const evaluate = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { url: t.url, send, evaluate, on: (h) => handlers.push(h), close: () => ws.close() };
}
