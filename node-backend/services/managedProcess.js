const childProcess = require("node:child_process");
const children = new Set();

function spawn(command, args, options = {}) {
  const { timeoutMs = 600_000, maxOutputBytes = 8 * 1024 * 1024, ...spawnOptions } = options;
  const child = childProcess.spawn(command, args, spawnOptions);
  children.add(child);
  let outputBytes = 0;
  let forceTimer;
  let failed = false;
  const fail = (message) => {
    if (failed) return;
    failed = true;
    child.kill("SIGTERM");
    forceTimer = setTimeout(() => {
      if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL");
    }, 2000);
    forceTimer.unref?.();
    child.emit("error", new Error(message));
  };
  const deadline = setTimeout(() => fail(`Process exceeded ${timeoutMs}ms deadline.`), timeoutMs);
  deadline.unref?.();
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk) => {
      outputBytes += chunk.length;
      if (outputBytes > maxOutputBytes) fail("Process output exceeded the configured limit.");
    });
  }
  child.once("close", () => { children.delete(child); clearTimeout(deadline); clearTimeout(forceTimer); });
  child.once("error", () => clearTimeout(deadline));
  return child;
}
async function stopAll() {
  await Promise.all([...children].map((child) => new Promise((resolve) => {
    child.once("close", resolve);
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 2000);
    timer.unref?.();
    child.once("close", () => clearTimeout(timer));
  })));
}
module.exports = { spawn, stopAll };
