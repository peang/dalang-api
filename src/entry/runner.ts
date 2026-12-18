// Runner entry, for the machine a runtime lives on (Mac mini for Hermes). Run under launchd; see README.
import { hostname } from "node:os";
import { z } from "zod";
import { HermesRuntime } from "../adapters/hermes/runtime.ts";
import { parse } from "../core/validate.ts";
import { DalangClient } from "../runner/client.ts";
import { Runner } from "../runner/runner.ts";

const env = parse(
  z.object({
    DALANG_URL: z.url(),
    DALANG_RUNNER_TOKEN: z.string().min(32),
    RUNNER_ID: z.string().min(1).default(hostname()),
    RUNNER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
    RUNNER_POLL_MS: z.coerce.number().int().min(500).default(5_000),
    HERMES_BIN: z.string().min(1).default("hermes"),
  }),
  process.env,
);

const runner = new Runner({
  client: new DalangClient({ baseUrl: env.DALANG_URL, token: env.DALANG_RUNNER_TOKEN, runnerId: env.RUNNER_ID }),
  runtimes: [new HermesRuntime({ bin: env.HERMES_BIN })],
  concurrency: env.RUNNER_CONCURRENCY,
  pollMs: env.RUNNER_POLL_MS,
  version: process.env.npm_package_version,
});

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => {
    console.log(`${sig}: stopping, waiting for running tasks to report`);
    void runner.stop().then(() => process.exit(0));
  });
}

console.log(`dalang runner ${env.RUNNER_ID} -> ${env.DALANG_URL} (hermes: ${env.HERMES_BIN}, concurrency ${env.RUNNER_CONCURRENCY})`);
void runner.start();
