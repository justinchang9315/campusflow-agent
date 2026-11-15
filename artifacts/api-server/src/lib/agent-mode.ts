export type AgentMode = "mock" | "live";
export type FreeTextMode = "live" | "disabled";
export type RequestExecutionMode = "mock" | "live" | "offline";

export function requestExecutionMode(input: {
  isScenario: boolean;
  agentMode: AgentMode;
  freeTextMode: FreeTextMode;
}): RequestExecutionMode {
  if (input.isScenario) return input.agentMode;
  return input.freeTextMode === "live" ? "live" : "offline";
}

export function requiresLiveProvider(
  agentMode: AgentMode,
  freeTextMode: FreeTextMode,
): boolean {
  return agentMode === "live" || freeTextMode === "live";
}
