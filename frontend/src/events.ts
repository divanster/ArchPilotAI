/**
 * The top bar's "Generate architecture" button lives outside the Architecture page, so the two
 * talk through these window events instead of sharing state.
 */
export const GENERATE_REQUEST = "archpilot:generate-architecture";
export const GENERATE_STATE = "archpilot:generating";

export function requestGenerate() {
  window.dispatchEvent(new Event(GENERATE_REQUEST));
}

export function announceGenerating(active: boolean) {
  window.dispatchEvent(new CustomEvent<boolean>(GENERATE_STATE, { detail: active }));
}

/**
 * The Next step card sits above the page, outside the Plan section: it asks the plan to show
 * one task tab (and scroll to it) and both sides tell each other when project state changed.
 */
export const TASK_FOCUS = "archpilot:task-focus";
export const PROJECT_CHANGED = "archpilot:project-changed";

export type FocusTab = "overview" | "checklist" | "agent" | "patch" | "repository";

export interface TaskFocus {
  planId: string;
  taskKey: string;
  tab: FocusTab;
}

let pendingFocus: TaskFocus | null = null;

/** Kept until the Plan section takes it, so it also works when the plan page opens later. */
export function requestTaskFocus(focus: TaskFocus) {
  pendingFocus = focus;
  window.dispatchEvent(new CustomEvent<TaskFocus>(TASK_FOCUS, { detail: focus }));
}

export function takeTaskFocus(): TaskFocus | null {
  const focus = pendingFocus;
  pendingFocus = null;
  return focus;
}

export type ChangeSource = "card" | "plan";

export function announceProjectChanged(source: ChangeSource) {
  window.dispatchEvent(new CustomEvent<ChangeSource>(PROJECT_CHANGED, { detail: source }));
}
