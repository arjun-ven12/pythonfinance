import { createContext, useContext } from "react";
import { API_BASE_URL, apiFetch, readJson } from "../../services/apiClient";

export const EntitlementContext = createContext(null);

export function useEntitlements() {
  return useContext(EntitlementContext);
}

export async function platformRequest(path, { method = "GET", data, signal } = {}) {
  const headers = data === undefined ? {} : { "Content-Type": "application/json" };
  const response = await apiFetch(`${API_BASE_URL}/api${path}`, {
    method,
    signal,
    headers,
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  return readJson(response);
}
