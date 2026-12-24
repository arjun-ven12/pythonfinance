const { spawn } = require("./managedProcess");
function createSessionCalendar({ getPythonPath, pythonEngineDir }) {
  const cache = new Map();
  return async function isMarketOpen(market) {
    const cached = cache.get(market);
    if (cached && Date.now() - cached.at < 30_000) return cached.open;
    const open = await new Promise((resolve, reject) => {
      const child = spawn(getPythonPath(), ["session_calendar.py", "--market", market], { cwd: pythonEngineDir, timeoutMs: 30_000 });
      let output = "";
      child.stdout.on("data", (chunk) => { output += chunk; });
      child.on("error", reject);
      child.on("close", (code) => {
        try { if (code !== 0) throw new Error("Exchange calendar unavailable."); resolve(JSON.parse(output).open === true); }
        catch (error) { reject(error); }
      });
    });
    cache.set(market, { at: Date.now(), open });
    return open;
  };
}
module.exports = { createSessionCalendar };
