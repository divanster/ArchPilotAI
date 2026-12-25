// Readable labels for agent run stop reasons; anything unlisted is shown as its code.
const STOP_LABELS: Record<string, string> = {
  step_limit: "agent step limit reached",
  ci_iteration_limit: "CI iteration limit reached",
  reasoning_budget_exhausted: "reasoning budget exhausted",
  token_limit: "token limit reached",
  heavy_call_limit: "heavy-model call limit reached",
  cost_limit: "cost limit reached",
};

export function stopLabel(reason: string): string {
  return STOP_LABELS[reason] ?? reason;
}
