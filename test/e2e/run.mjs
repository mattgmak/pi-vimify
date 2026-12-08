#!/usr/bin/env node
/**
 * Runner for the PTY suite.
 *
 * It runs the suite under `node --test` and always kills the suite's tmux
 * server, on any exit path, so a failure leaves no session behind.
 */

import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SOCKET = "pi-vimify-e2e";
const SUITE = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "vimify.e2e.mjs",
);

function cleanup() {
  spawnSync("tmux", ["-L", SOCKET, "kill-server"], { stdio: "ignore" });
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    cleanup();
    process.exit(1);
  });
}

process.on("exit", cleanup);

const run = spawnSync(process.execPath, ["--test", SUITE], {
  stdio: "inherit",
});
process.exit(run.status ?? 1);
