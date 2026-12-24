function summarizeTestWindows(segments, periodsPerYear = 252) {
  const tests = segments.filter((item) => item.phase === "TEST");
  let balance = 100;
  const equity = [balance];
  let complete = tests.length > 0;
  let previousEnd;
  for (const segment of tests) {
    if (segment.startDate && segment.endDate) {
      const start = Date.parse(segment.startDate); const end = Date.parse(segment.endDate);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || (previousEnd != null && start <= previousEnd)) {
        throw new Error("Out-of-sample test windows must be ordered and non-overlapping.");
      }
      previousEnd = end;
    }
    const metrics = segment.metrics || {};
    const curve = metrics.equity_curve || [];
    const initial = Number(metrics.initial_cash);
    if (curve.length && initial > 0) {
      for (const point of curve) {
        const value = Number(point.equity);
        if (!Number.isFinite(value) || value < 0) throw new Error("Invalid walk-forward equity curve.");
        equity.push(balance * value / initial);
      }
    } else complete = false;
    const returnPct = Number(segment.returnPct);
    if (!Number.isFinite(returnPct) || returnPct < -100) throw new Error("Invalid walk-forward return.");
    balance *= 1 + returnPct / 100;
    if (Math.abs(equity.at(-1) - balance) > 1e-9) equity.push(balance);
  }
  let peak = 100; let drawdown = 0;
  const returns = [];
  equity.forEach((value, index) => {
    peak = Math.max(peak, value); drawdown = Math.max(drawdown, peak ? (peak - value) / peak * 100 : 0);
    if (index && equity[index - 1] > 0) returns.push(value / equity[index - 1] - 1);
  });
  const mean = returns.reduce((sum, value) => sum + value, 0) / Math.max(1, returns.length);
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / Math.max(1, returns.length - 1);
  return { oosReturn: tests.length ? Number((balance - 100).toFixed(10)) : null,
    oosSharpe: complete ? (variance > 0 ? mean / Math.sqrt(variance) * Math.sqrt(periodsPerYear) : 0) : null,
    oosDrawdown: complete ? drawdown : null, completeEquityCurves: complete,
    aggregationMethod: "COMPOUNDED_DISJOINT_TEST_WINDOWS" };
}
module.exports = { summarizeTestWindows };
