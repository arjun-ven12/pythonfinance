import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DashboardRecommendations } from "./Onboarding";
import { FeatureAccess } from "./FeatureAccess";
import { EntitlementContext } from "./entitlementContext";

vi.mock("../../services/apiClient", () => ({
  API_BASE_URL: "",
  apiFetch: vi.fn(),
  readJson: async (response) => response,
}));

import { apiFetch } from "../../services/apiClient";

const questions = {
  experience: { label: "Experience", options: { beginner: "I'm getting started" } },
  objective: { label: "Research objective", options: { learn: "Learn systematic trading" } },
  market: { label: "Market", options: { sg: "Singapore equities" } },
  method: { label: "Development method", options: { presets: "Use presets" } },
  depth: { label: "Research depth", options: { standard: "Start with a backtest" } },
  preference: { label: "Access preference", options: { free: "Start with Free" } },
};

const base = {
  plan: "free",
  features: {
    "strategy.studio": { name: "Strategy Studio", allowed: true },
    "backtest.standard": { name: "Standard Backtesting", allowed: true },
    "backtest.walk_forward": {
      name: "Walk-Forward Testing", description: "Evaluate performance on holdout periods.",
      status: "operational", available: true, upgradeRequired: true, allowed: false,
    },
  },
};

describe("subscription workspace", () => {
  afterEach(() => vi.resetAllMocks());

  it("saves all onboarding choices without opening checkout", async () => {
    apiFetch.mockResolvedValueOnce(questions).mockResolvedValueOnce({ recommendations: {} });
    const refresh = vi.fn();
    render(<EntitlementContext.Provider value={{ capabilities: base, refresh }}>
      <DashboardRecommendations />
    </EntitlementContext.Provider>);
    fireEvent.click(screen.getByRole("button", { name: "Personalise" }));
    for (const [index, question] of Object.values(questions).entries()) {
      const radio = await screen.findByRole("radio", { name: Object.values(question.options)[0] });
      fireEvent.click(radio);
      fireEvent.click(screen.getByRole("button", { name: index === 5 ? "Save preferences" : "Continue" }));
    }
    await waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(apiFetch).toHaveBeenCalledTimes(2);
    expect(apiFetch.mock.calls[1][0]).toBe("/api/onboarding");
    expect(apiFetch.mock.calls[1][1].method).toBe("PUT");
    expect(JSON.parse(apiFetch.mock.calls[1][1].body)).toEqual({
      experience: "beginner", objective: "learn", market: "sg", method: "presets", depth: "standard", preference: "free",
    });
  });

  it("renders a personalised workflow and explains a locked capability", () => {
    const onNavigate = vi.fn();
    render(<EntitlementContext.Provider value={{ capabilities: {
      ...base, recommendations: {
        recommendedPlan: "pro", workflow: ["strategy.studio", "Open Strategy Studio", "/strategy-lab"],
        features: ["strategy.studio", "backtest.walk_forward"],
        watchlist: ["D05.SI"], guide: "Start with one symbol.", starter: "Try a trend-following preset.",
      },
    } }}>
      <DashboardRecommendations onNavigate={onNavigate} />
      <FeatureAccess feature="backtest.walk_forward"><button>Run validation</button></FeatureAccess>
    </EntitlementContext.Provider>);
    expect(screen.getByText("D05.SI")).toBeInTheDocument();
    expect(screen.getByText("Evaluate performance on holdout periods.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run validation" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open Strategy Studio" }));
    expect(onNavigate).toHaveBeenCalledWith("/strategy-lab");
  });
});
