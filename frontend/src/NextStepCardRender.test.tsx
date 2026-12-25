import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NextStepCard from "./NextStepCard";
import PlanSection from "./PlanSection";
import type { CodePatchDetail, ImplementationPlan } from "./api";

const PID = "p1";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const PLAN: ImplementationPlan = {
  id: "pl1",
  project_id: PID,
  proposal_id: "a1",
  version: 1,
  status: "approved",
  generated_at: "2026-01-01T00:00:00Z",
  source_graph_built_at: "2026-01-01T00:00:00Z",
  task_count: 1,
  unattached_questions: [],
  not_for_client: [],
  dependency_count: 0,
  unmapped_node_count: 0,
  warnings: [],
  manual_edits: [],
  previous_version: null,
  previous_manual_edits: [],
  tasks: [
    {
      id: "t1",
      key: "T-001",
      title: "Implement Transactional Database",
      kind: "component",
      description: "",
      source_ref: "components[0]",
      component_ref: "db",
      requirement_ids: [],
      acceptance_criteria: [],
      depends_on: [],
      dependencies: [],
      flags: [],
      blocking_questions: [],
      notes: [],
      related: [],
      order_index: 1,
      status: "todo",
    },
  ],
};

const PATCH = {
  id: "pa1",
  task_key: "T-001",
  version: 2,
  status: "proposed",
  provider: "fake",
  model: "fake",
  prompt_version: "v1",
  created_at: "2026-01-01T00:00:00Z",
  reviewed_by: null,
  review_reason: null,
  file_count: 1,
  plan_id: "pl1",
  task_id: "t1",
  based_on_version: null,
};

const DETAIL: CodePatchDetail = {
  ...PATCH,
  notes: [],
  assumptions: [],
  test_suggestions: [],
  warnings: [],
  blocking_acknowledged: false,
  validation: "passed",
  stale: [],
  files: [
    {
      path: "atlas/models.py",
      change: "create",
      content: "x = 1\n",
      previous_content_hash: null,
      diff: "+x = 1",
      diff_truncated: false,
    },
  ],
} as unknown as CodePatchDetail;

const NO_CHECKLIST = { task_key: "T-001", checklist: null, next_step: null, history: [] };

type Route = (url: string, init?: RequestInit) => Response | undefined;

/** An approved plan with one task; `route` answers the task-specific calls first. */
function world(route: Route = () => undefined) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const own = route(url, init);
    if (own) return own;
    if (url.endsWith("/requirements")) return json([{ id: "r1", title: "R", status: "confirmed" }]);
    if (url.endsWith("/architecture")) return json([{ id: "a1", status: "approved", version: 1 }]);
    if (url.endsWith("/plans")) return json([{ ...PLAN, tasks: undefined }]);
    if (url.endsWith("/plans/pl1")) return json(PLAN);
    if (url.endsWith("/checklist")) return json(NO_CHECKLIST);
    if (url.endsWith("/patches")) return json([]);
    return json([]);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const posts = (fetchMock: ReturnType<typeof vi.fn>, suffix: string) =>
  fetchMock.mock.calls.filter(
    ([u, init]) => (init as RequestInit | undefined)?.method === "POST" && String(u).endsWith(suffix),
  );

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = "";
});
afterEach(() => vi.unstubAllGlobals());

describe("NextStepCard", () => {
  it("shows one card with one primary action from the real project state", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.includes("/requirements")
          ? new Response(JSON.stringify([{ id: "r1", status: "draft" }]), { status: 200 })
          : new Response("[]", { status: 200 }),
      ),
    );
    render(<NextStepCard projectId={PID} />);
    const card = await screen.findByRole("region", { name: "Next step" });
    expect(card.getAttribute("data-step")).toBe("confirm-requirements");
    const buttons = card.querySelectorAll("a.primary, button.primary");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toBe("Review requirements");
  });

  it("Review opens the plan, the task's Patch tab and the waiting patch", async () => {
    world((url) => {
      if (url.endsWith("/tasks/T-001/patches")) return json([PATCH]);
      if (url.endsWith("/patches/pa1")) return json(DETAIL);
      return undefined;
    });
    window.location.hash = `#/documents/${PID}`;
    render(
      <>
        <NextStepCard projectId={PID} />
        <PlanSection projectId={PID} />
      </>,
    );
    const card = await screen.findByRole("region", { name: "Next step" });
    await within(card).findByText("Patch v2 of T-001 waits for your decision");
    const task = await screen.findByTestId("task-T-001");
    expect(within(task).getByRole("tab", { name: "Overview", selected: true })).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Review" }));
    await waitFor(() =>
      expect(within(task).getByRole("tab", { name: "Patch", selected: true })).toBeTruthy(),
    );
    expect(window.location.hash).toBe(`#/plan/${PID}`);
    expect(await within(task).findByLabelText("Patch v2 of T-001")).toBeTruthy();
  });

  it("rejects the waiting patch inline with the reviewer's reason", async () => {
    const fetchMock = world((url, init) => {
      if (url.endsWith("/tasks/T-001/patches")) return json([PATCH]);
      if (url.endsWith("/patches/pa1/reject") && init?.method === "POST")
        return json({ ...DETAIL, status: "rejected" });
      return undefined;
    });
    render(<NextStepCard projectId={PID} />);
    const card = await screen.findByRole("region", { name: "Next step" });
    await within(card).findByText("Patch v2 of T-001 waits for your decision");
    fireEvent.click(within(card).getByRole("button", { name: "Reject…" }));
    const form = within(card).getByRole("group", { name: "Reject patch v2 of T-001" });
    const confirm = within(form).getByRole("button", { name: "Confirm reject" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(form).getByLabelText(/Your name/), { target: { value: "Ivan" } });
    fireEvent.change(within(form).getByLabelText(/Reason/), {
      target: { value: "Moves models.py without keeping its content" },
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(posts(fetchMock, "/patches/pa1/reject")).toHaveLength(1));
    const [, init] = posts(fetchMock, "/patches/pa1/reject")[0];
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      reviewer: "Ivan",
      reason: "Moves models.py without keeping its content",
    });
  });

  it("shows a running step waiting for CI approval inline, with its branch and a Stop button", async () => {
    const RUN = {
      id: "r1",
      task_key: "T-001",
      status: "running",
      stop_reason: null,
      stop_requested: false,
      max_steps: 20,
      steps_taken: 3,
      steps: [],
      ci_loop: { approval: "pending", coding_step: "S-000", branch: "agent/ci/r1", phase: "awaiting_approval" },
    };
    const fetchMock = world((url, init) => {
      if (url.endsWith("/tasks/T-001/agent-runs")) return json([{ id: "r1", status: "running" }]);
      if (url.endsWith("/agent-runs/r1/ci-loop/approval-info"))
        return json({
          run_id: "r1",
          coding_step: "S-000",
          repository: "divanster/project-atlas-demo",
          remote: "https://github.com/divanster/project-atlas-demo",
          branch: "agent/ci/r1",
          base_branch: "main",
          workflow: "archpilot-tests.yml",
          command: "pytest",
          max_iterations: 5,
          protected_notice: "main and master can never be changed",
          approved: false,
        });
      if (url.endsWith("/agent-runs/r1/stop") && init?.method === "POST")
        return json({ ...RUN, stop_requested: true });
      if (url.endsWith("/agent-runs/r1")) return json(RUN);
      return undefined;
    });
    render(<NextStepCard projectId={PID} />);
    const card = await screen.findByRole("region", { name: "Next step" });
    await within(card).findByText("S-000 waits for your CI branch approval");
    expect(within(card).getAllByRole("note")[0].textContent).toMatch(/agent\/ci\/r1.*never main/);
    expect(
      await within(card).findByRole("button", { name: "Approve CI branch agent/ci/r1" }),
    ).toBeTruthy();
    fireEvent.click(within(card).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(posts(fetchMock, "/agent-runs/r1/stop")).toHaveLength(1));
  });

  it("runs the next step when nothing is blocking", async () => {
    const fetchMock = world((url, init) => {
      if (url.endsWith("/checklist/run-next") && init?.method === "POST")
        return json({ id: "r2", status: "running" }, 202);
      if (url.endsWith("/tasks/T-001/checklist"))
        return json({
          task_key: "T-001",
          checklist: { id: "c1", version: 1, status: "approved", steps: [{ key: "S-000", resumable: false }] },
          next_step: "S-000",
          history: [],
        });
      return undefined;
    });
    render(<NextStepCard projectId={PID} />);
    const card = await screen.findByRole("region", { name: "Next step" });
    fireEvent.click(await within(card).findByRole("button", { name: "Run next step (S-000)" }));
    await waitFor(() => expect(posts(fetchMock, "/checklist/run-next")).toHaveLength(1));
  });

  it("asks for approval of an unapproved corrective step instead of running it", async () => {
    const fetchMock = world((url, init) => {
      if (url.endsWith("/checklist/steps/S-001/approve") && init?.method === "POST")
        return json({ task_key: "T-001", checklist: null, next_step: null, history: [] });
      if (url.endsWith("/tasks/T-001/checklist"))
        return json({
          task_key: "T-001",
          checklist: {
            id: "c1",
            version: 1,
            status: "approved",
            steps: [
              { key: "S-000", resumable: false, status: "accepted" },
              { key: "S-001", resumable: false, correction: { corrects: "S-000", status: "proposed" } },
            ],
          },
          next_step: "S-001",
          history: [],
        });
      return undefined;
    });
    render(<NextStepCard projectId={PID} />);
    const card = await screen.findByRole("region", { name: "Next step" });
    await within(card).findByText("Approve corrective step S-001 of T-001");
    expect(card).toHaveTextContent("Run next step stays disabled until a person approves it.");
    expect(within(card).queryByRole("button", { name: /Run next step/ })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: "Approve S-001" }));
    const form = within(card).getByRole("group", { name: "Approve corrective step S-001 of T-001" });
    const confirm = within(form).getByRole("button", { name: "Confirm approve" });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(form).getByLabelText(/Your name/), { target: { value: "Ivan" } });
    fireEvent.change(within(form).getByLabelText(/Reason/), { target: { value: "Files are missing" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(posts(fetchMock, "/checklist/steps/S-001/approve")).toHaveLength(1));
    const [, init] = posts(fetchMock, "/checklist/steps/S-001/approve")[0];
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      by: "Ivan",
      reason: "Files are missing",
    });
  });
});
