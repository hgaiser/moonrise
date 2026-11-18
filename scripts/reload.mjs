// Ask Decky to reload the Moonrise plugin (backend and frontend), via Steam's CEF debugger
// (port 8080, enabled by Decky). Used by deploy.sh during development.
import { readFileSync } from "node:fs";

const { name, version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url)));
const pluginName = JSON.parse(readFileSync(new URL("../plugin.json", import.meta.url))).name;

const targets = await (await fetch("http://127.0.0.1:8080/json")).json();
const target = targets.find((t) => t.title === "SharedJSContext");
if (!target) {
  console.error(`SharedJSContext not found; is Steam running? (${name})`);
  process.exit(1);
}

// Same as Decky's "Reload" in its plugin list: restarts the Python backend,
// then the frontend is reloaded too.
const expression = `window.DeckyBackend.call("loader/reload_plugin", ${JSON.stringify(pluginName)}).then(() => "ok")`;

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  ws.addEventListener("open", resolve);
  ws.addEventListener("error", reject);
});
ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
ws.addEventListener("message", (msg) => {
  const data = JSON.parse(msg.data);
  if (data.id !== 1) {
    return;
  }
  ws.close();
  if (data.result?.exceptionDetails) {
    console.error("Reload failed:", data.result.exceptionDetails.exception?.description ?? data.result.exceptionDetails.text);
    process.exit(1);
  }
  console.log(`Reloaded ${pluginName} ${version}.`);
});
