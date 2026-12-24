function annualizedWindowReturn(segment) {
  if (segment.returnPct == null || !segment.startDate || !segment.endDate) return null;
  const value = Number(segment.returnPct);
  const days = (Date.parse(segment.endDate) - Date.parse(segment.startDate)) / 86400000;
  if (!Number.isFinite(value) || value < -100 || !Number.isFinite(days) || days <= 0) return null;
  const result = value === -100 ? -100 : Math.expm1(Math.log1p(value / 100) * 365.25 / days) * 100;
  return Number.isFinite(result) ? result : null;
}
function compareWindowReturns(segments) {
  const training = segments.filter((item) => ["TRAIN", "VALIDATE"].includes(item.phase));
  const tests = segments.filter((item) => item.phase === "TEST");
  const before = training.map(annualizedWindowReturn); const after = tests.map(annualizedWindowReturn);
  const available = before.length > 0 && after.length > 0 && [...before, ...after].every((value) => value != null);
  const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const inSample = available ? mean(before) : null; const oos = available ? mean(after) : null;
  const decay = available ? inSample - oos : null;
  const retention = available && inSample !== 0 ? (oos - inSample) / Math.abs(inSample) * 100 : null;
  return { comparisonBasis: "ANNUALIZED_WINDOW_RETURNS", comparisonAvailable: available,
    inSampleAnnualizedReturn: inSample, oosAnnualizedWindowReturn: oos, returnDecay: decay,
    overfitRatio: available && oos !== 0 ? Math.abs(inSample / oos) : null,
    outOfRegimeStability: retention == null ? null : { trainReturn: inSample, outOfRegimeReturn: oos,
      returnDecayPct: retention, pass: retention > -50, comparisonBasis: "ANNUALIZED_WINDOW_RETURNS" } };
}
module.exports = { annualizedWindowReturn, compareWindowReturns };
