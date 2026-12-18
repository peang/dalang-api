// Starts the real Node entry on a temp DB and calls it over HTTP. An adapter nobody runs is already broken.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "dalang-smoke-"));
const port = 18000 + Math.floor(Math.random() * 1000);
const token = "s".repeat(40);
const base = `http://127.0.0.1:${port}`;
const child = spawn(process.execPath, ["src/entry/node.ts"], {
  env: { ...process.env, PORT: String(port), DALANG_DB_PATH: join(dir, "dalang.sqlite"), DALANG_API_TOKEN: token },
  stdio: ["ignore", "inherit", "inherit"],
});

const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };
const fail = (msg) => {
  console.error(`smoke failed: ${msg}`);
  process.exitCode = 1;
};

try {
  let up = false;
  for (let i = 0; i < 50 && !up; i++) {
    await new Promise((r) => setTimeout(r, 100));
    up = await fetch(`${base}/health`).then((r) => r.ok, () => false);
  }
  if (!up) throw new Error("server did not start");
  const body = { id: "dadang", name: "Dadang", role: "orchestrator", profile: "default", provider: "anthropic", model: "claude-haiku-5-5" };
  const created = await fetch(`${base}/v1/agents`, { method: "POST", headers: auth, body: JSON.stringify(body) });
  if (created.status !== 201) fail(`POST /v1/agents -> ${created.status}`);
  const list = await (await fetch(`${base}/v1/agents`, { headers: auth })).json();
  if (list.agents?.[0]?.id !== "dadang") fail(`GET /v1/agents -> ${JSON.stringify(list)}`);
  if (!process.exitCode) console.log("smoke ok");
} catch (err) {
  fail(err.message);
} finally {
  child.kill();
  rmSync(dir, { recursive: true, force: true });
}
