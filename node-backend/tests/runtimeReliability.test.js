const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("../services/managedProcess");
const { executionPrice } = require("../services/executionQuote");
const createMemoryCache = require("../features/marketData/cache/memoryCacheProvider");

test("managed children have a deadline", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeoutMs: 30 });
  await new Promise((resolve) => child.once("error", (error) => { assert.match(error.message, /deadline/); resolve(); }));
  await new Promise((resolve) => child.once("close", resolve));
});
test("stale scanner prices cannot fill trades", () => {
  assert.throws(() => executionPrice({ quote: { last: 100 }, source: "SCANNER_CACHE", lastUpdated: new Date().toISOString() }), /fresh execution quote/);
});
test("public market cache evicts cold expired keys and stays bounded", () => {
  let now = 0;
  const cache = createMemoryCache({ maxEntries: 2, now: () => now });
  cache.set("old", {}, 10); now = 20; cache.set("new", {}, 10);
  assert.equal(cache.size(), 1);
  cache.set("b", {}, 10); cache.set("c", {}, 10);
  assert.equal(cache.size(), 2);
});
