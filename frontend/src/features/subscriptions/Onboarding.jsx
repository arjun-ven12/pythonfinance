import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { platformRequest, useEntitlements } from "./entitlementContext";

export function Onboarding({ onClose }) {
  const { capabilities, refresh } = useEntitlements();
  const [questions, setQuestions] = useState(null);
  const [answers, setAnswers] = useState(capabilities?.onboarding || {});
  const [step, setStep] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    platformRequest("/onboarding", { signal: controller.signal }).then(setQuestions)
      .catch((failure) => { if (!controller.signal.aborted) setError(failure.message); });
    return () => controller.abort();
  }, []);

  const steps = Object.entries(questions || {});
  const [key, question] = steps[step] || [];
  const last = step === steps.length - 1;

  async function submit(event) {
    event.preventDefault();
    if (!answers[key] || pending) return;
    if (!last) return setStep(step + 1);
    setPending(true);
    setError("");
    try {
      await platformRequest("/onboarding", { method: "PUT", data: answers });
      await refresh();
      onClose();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="subscription-card onboarding-card" aria-label="Personalise your workspace">
      <header>
        <div><h2>Personalise your workspace</h2><p>Set up your research starting point.</p></div>
        <button type="button" onClick={onClose}>Close</button>
      </header>
      {error && <p role="alert">{error}</p>}
      {question && <form onSubmit={submit}>
        <progress value={step + 1} max={steps.length} aria-label="Onboarding progress" />
        <fieldset>
          <legend>{question.label}</legend>
          <div className="onboarding-options">
            {Object.entries(question.options).map(([value, name]) => (
              <label className={answers[key] === value ? "selected" : ""} key={value}>
                <input type="radio" name={key} value={value} checked={answers[key] === value}
                  onChange={() => setAnswers({ ...answers, [key]: value })} />
                {name}{answers[key] === value && <Check size={17} aria-hidden="true" />}
              </label>
            ))}
          </div>
        </fieldset>
        <footer>
          <button type="button" disabled={step === 0 || pending} onClick={() => setStep(step - 1)}><ArrowLeft size={16} /> Back</button>
          <button type="submit" disabled={!answers[key] || pending}>{last ? "Save preferences" : "Continue"} <ArrowRight size={16} /></button>
        </footer>
      </form>}
    </section>
  );
}

export function DashboardRecommendations({ onOpenPlans, onNavigate }) {
  const platform = useEntitlements();
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const data = platform?.capabilities;
  if (!data) return null;
  if (onboardingOpen) return <Onboarding onClose={() => setOnboardingOpen(false)} />;
  const recommendations = data.recommendations;
  if (!recommendations) return (
    <section className="subscription-card dashboard-recommendations">
      <div><h2>Set up your workspace</h2><p>Choose your markets, experience level and research goals.</p></div>
      <button type="button" onClick={() => setOnboardingOpen(true)}>Personalise</button>
    </section>
  );

  const [feature, action, route] = recommendations.workflow;
  return <section className="subscription-card dashboard-recommendations personalised">
    <div>
      <h2>Your research starting point</h2>
      <p>{recommendations.guide}</p>
      <p>{recommendations.starter}</p>
      <div className="subscription-chips" aria-label="Suggested watchlist">
        {recommendations.watchlist.map((symbol) => <span key={symbol}>{symbol}</span>)}
      </div>
      {recommendations.marketNote && <p>{recommendations.marketNote}</p>}
    </div>
    <div>
      <h3>Suggested workflow</h3>
      <ul>{[...new Set(recommendations.features)].map((key) => <li key={key}>
        {data.features[key]?.name} {data.features[key]?.upgradeRequired && <span className="plan-tag">Pro</span>}
      </li>)}</ul>
      <footer>
        {data.features[feature]?.allowed && <button type="button" onClick={() => onNavigate(route)}>{action}</button>}
        {data.plan !== "pro" && recommendations.recommendedPlan === "pro" &&
          <button type="button" onClick={onOpenPlans}>Compare plans</button>}
        <button type="button" onClick={() => setOnboardingOpen(true)}>Edit preferences</button>
      </footer>
    </div>
  </section>;
}
