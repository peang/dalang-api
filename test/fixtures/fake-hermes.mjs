#!/usr/bin/env node
// Stands in for `hermes` in tests. Echoes what it got as Hermes-style stream-json.
const args = process.argv.slice(2);
const prompt = args[args.indexOf("-q") + 1] ?? "";
const out = (ev) => process.stdout.write(JSON.stringify(ev) + "\n");
if (prompt === "FAIL") {
  process.stderr.write("model overloaded\n");
  process.exit(1);
}
if (prompt === "SLEEP") {
  setTimeout(() => {}, 60_000);
} else {
  out({ type: "session", session_id: "sess-1" });
  out({ type: "text", text: "hal" });
  out({ type: "text", text: "o" });
  out({
    type: "result",
    session_id: "sess-1",
    exit_code: 0,
    text: JSON.stringify({ args, system: process.env.HERMES_EPHEMERAL_SYSTEM_PROMPT }),
    tokens: { input_tokens: 120, output_tokens: 30, bogus: -1 },
    estimated_cost_usd: 0.0042,
  });
}
