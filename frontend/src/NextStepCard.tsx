import { useCallback, useEffect, useState } from "react";
import { CIApproval, CiLoopApproval } from "./AgentRunPanel";
import {
  answerCiPush,
  approveCiLoop,
  decideCorrectiveStep,
  getAgentRun,
  getChecklist,
  getCiLoopApprovalInfo,
  getGitSettings,
  getPlan,
  listAgentRuns,
  listChanges,
  listPatches,
  listPlans,
  listProposals,
  listRequirements,
  resumeStep,
  reviewPatch,
  revokeCiLoop,
  runNextStep,
  stopAgentRun,
  type AgentRun,
  type CiLoopApprovalInfo,
} from "./api";
import {
  PROJECT_CHANGED,
  announceProjectChanged,
  requestTaskFocus,
  type ChangeSource,
  type FocusTab,
} from "./events";
import { hrefFor, navigate, parseHash, type Page } from "./routes";

export interface NextStepState {
  requirements: { total: number; confirmed: number };
  architecture: { drafts: number; approved: number };
  plan: { drafts: number; approved: number };
  /** The newest approved plan, whose tasks the steps below belong to. */
  planId: string | null;
  /** A running agent run of the approved plan, possibly waiting for the CI branch approval. */
  running: {
    taskKey: string;
    runId: string;
    stepKey: string | null;
    ciApprovalPending: boolean;
  } | null;
  proposedPatch: { taskKey: string; version: number; patchId: string } | null;
  changeToReview: boolean;
  /** The first approved-plan task with work left, with its checklist state and next step. */
  openTask: {
    key: string;
    checklist: "none" | "proposed" | "approved";
    nextStep?: string | null;
    resumable?: boolean;
    /** The next step is a corrective step that waits for a person's approval. */
    correction?: { corrects: string } | null;
  } | null;
  acceptedPatches: number;
  repositoryConnected: boolean;
}

export interface NextStep {
  id: string;
  title: string;
  detail: string;
  action: string;
  page: Page;
}

export function deriveNextStep(s: NextStepState): NextStep {
  if (s.requirements.confirmed === 0) {
    return s.requirements.total === 0
      ? {
          id: "confirm-requirements",
          title: "Confirm requirements",
          detail: "No requirements yet. Upload a document and extract them first.",
          action: "Open documents",
          page: "documents",
        }
      : {
          id: "confirm-requirements",
          title: "Confirm requirements",
          detail: `${s.requirements.total} requirement(s) wait for your confirmation.`,
          action: "Review requirements",
          page: "requirements",
        };
  }
  if (s.architecture.approved === 0) {
    return {
      id: "approve-architecture",
      title: "Approve architecture",
      detail:
        s.architecture.drafts > 0
          ? "A draft architecture is ready for your review."
          : "Generate an architecture from the confirmed requirements.",
      action: s.architecture.drafts > 0 ? "Review architecture" : "Generate architecture",
      page: "architecture",
    };
  }
  if (s.plan.approved === 0) {
    return {
      id: "approve-plan",
      title: "Approve plan",
      detail: s.plan.drafts > 0 ? "A draft plan is ready for your review." : "Build the implementation plan.",
      action: s.plan.drafts > 0 ? "Review plan" : "Build plan",
      page: "plan",
    };
  }
  if (s.running) {
    const what = s.running.stepKey ?? s.running.taskKey;
    return s.running.ciApprovalPending
      ? {
          id: "approve-ci-branch",
          title: `${what} waits for your CI branch approval`,
          detail: `The agent run of ${s.running.taskKey} wants to push its draft to its own CI branch.`,
          action: "Approve CI branch",
          page: "plan",
        }
      : {
          id: "step-running",
          title: `${what} is running`,
          detail: `The agent works on ${s.running.taskKey}; its patch comes to you for review.`,
          action: "Stop",
          page: "plan",
        };
  }
  if (s.proposedPatch) {
    const p = s.proposedPatch;
    return {
      id: "review-patch",
      title: `Patch v${p.version} of ${p.taskKey} waits for your decision`,
      detail: "Review the changes, then accept or reject the patch.",
      action: "Review",
      page: "plan",
    };
  }
  if (s.changeToReview) {
    return {
      id: "review-change",
      title: "Review change request",
      detail: "A change request waits for review.",
      action: "Review change request",
      page: "changes",
    };
  }
  if (s.openTask) {
    const { key, checklist, nextStep, resumable, correction } = s.openTask;
    if (checklist === "none") {
      return {
        id: "propose-checklist",
        title: `Propose a checklist for ${key}`,
        detail: `${key} is split into coding steps by a checklist you approve.`,
        action: "Open checklist",
        page: "plan",
      };
    }
    if (checklist === "proposed") {
      return {
        id: "approve-checklist",
        title: `Approve the checklist of ${key}`,
        detail: `The checklist of ${key} waits for your approval before the first coding step.`,
        action: "Open checklist",
        page: "plan",
      };
    }
    if (nextStep && correction) {
      return {
        id: "approve-corrective",
        title: `Approve corrective step ${nextStep} of ${key}`,
        detail: `${nextStep} completes ${correction.corrects}, which was accepted without all of its files. Run next step stays disabled until a person approves it.`,
        action: `Approve ${nextStep}`,
        page: "plan",
      };
    }
    if (nextStep) {
      return {
        id: "run-next-step",
        title: `Run next step (${nextStep})`,
        detail: resumable
          ? `${nextStep} of ${key} stopped with a saved checkpoint; resume it or restart it.`
          : `Nothing is blocking: run ${nextStep} of ${key}.`,
        action: resumable ? `Resume ${nextStep}` : `Run next step (${nextStep})`,
        page: "plan",
      };
    }
    return {
      id: "open-checklist",
      title: `Check the checklist of ${key}`,
      detail: `No step of ${key} is ready to run.`,
      action: "Open checklist",
      page: "plan",
    };
  }
  if (s.acceptedPatches > 0) {
    return s.repositoryConnected
      ? {
          id: "push-pr",
          title: "Push and open PR",
          detail: "Accepted patches can be pushed to a branch and opened as a pull request.",
          action: "Push and open PR",
          page: "plan",
        }
      : {
          id: "push-pr",
          title: "Push and open PR",
          detail: "Connect a repository first, then push and open a pull request.",
          action: "Connect repository",
          page: "repository",
        };
  }
  return {
    id: "done",
    title: "All caught up",
    detail: "Nothing needs your attention right now.",
    action: "Open plan",
    page: "plan",
  };
}

const ciPending = (run: AgentRun) =>
  run.ci_loop?.approval === "pending" || run.ci?.approval === "pending";

interface Loaded {
  state: NextStepState;
  run: AgentRun | null;
}

async function loadState(projectId: string): Promise<Loaded> {
  const [reqs, props, plans, changes, git] = await Promise.all([
    listRequirements(projectId),
    listProposals(projectId),
    listPlans(projectId),
    listChanges(projectId).catch(() => []),
    getGitSettings(projectId).catch(() => null),
  ]);
  const state: NextStepState = {
    requirements: {
      total: reqs.length,
      confirmed: reqs.filter((r) => r.status === "confirmed").length,
    },
    architecture: {
      drafts: props.filter((p) => p.status === "draft").length,
      approved: props.filter((p) => p.status === "approved").length,
    },
    plan: {
      drafts: plans.filter((p) => p.status === "draft").length,
      approved: plans.filter((p) => p.status === "approved").length,
    },
    planId: null,
    running: null,
    proposedPatch: null,
    changeToReview: changes.some((c) => c.status === "draft" || c.status === "analysed"),
    openTask: null,
    acceptedPatches: 0,
    repositoryConnected: !!git,
  };
  let run: AgentRun | null = null;
  const approved = [...plans]
    .filter((p) => p.status === "approved")
    .sort((a, b) => b.version - a.version)[0];
  if (!approved || state.architecture.approved === 0) return { state, run };
  const plan = await getPlan(projectId, approved.id);
  state.planId = plan.id;
  for (const task of plan.tasks.slice(0, 30)) {
    const patches = await listPatches(projectId, plan.id, task.key);
    const proposed = patches
      .filter((p) => p.status === "proposed")
      .sort((a, b) => b.version - a.version)[0];
    if (proposed && !state.proposedPatch) {
      state.proposedPatch = { taskKey: task.key, version: proposed.version, patchId: proposed.id };
    }
    const accepted = patches.some((p) => p.status === "accepted");
    if (accepted) state.acceptedPatches += 1;
    if (!state.running) {
      const runs = await listAgentRuns(projectId, plan.id, task.key).catch(() => []);
      const live = runs.find((r) => r.status === "running");
      const full = live ? await getAgentRun(projectId, live.id).catch(() => null) : null;
      if (full && full.status === "running") {
        run = full;
        state.running = {
          taskKey: task.key,
          runId: full.id,
          stepKey: full.ci_loop?.coding_step ?? null,
          ciApprovalPending: ciPending(full),
        };
      }
    }
    const runningHere = state.running?.taskKey === task.key && !state.running.stepKey;
    if (state.openTask && !runningHere) continue;
    const view = await getChecklist(projectId, plan.id, task.key).catch(() => null);
    const cl = view?.checklist ?? null;
    if (runningHere && state.running && cl) {
      state.running.stepKey = cl.steps.find((s) => s.run?.id === state.running?.runId)?.key ?? null;
    }
    if (state.openTask) continue;
    const status =
      !cl || cl.status === "rejected" || cl.status === "superseded"
        ? "none"
        : cl.status === "proposed"
          ? "proposed"
          : "approved";
    const nextStep = status === "approved" ? (view?.next_step ?? null) : null;
    // In step mode a task with accepted step patches still has work while a step is left.
    if (!accepted || nextStep) {
      const next = cl?.steps.find((s) => s.key === nextStep);
      state.openTask = {
        key: task.key,
        checklist: status,
        nextStep,
        resumable: !!next?.resumable,
        correction:
          next?.correction && next.correction.status !== "approved"
            ? { corrects: next.correction.corrects }
            : null,
      };
    }
  }
  return { state, run };
}

const POLL_MS = 2000;

function errorText(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

/** One card with the one thing to do next, derived from the real project state. */
export default function NextStepCard({ projectId }: { projectId: string }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [approving, setApproving] = useState(false);
  const [reviewer, setReviewer] = useState("");
  const [reason, setReason] = useState("");
  const [loopInfo, setLoopInfo] = useState<CiLoopApprovalInfo | null>(null);

  const reload = useCallback(async () => {
    try {
      setLoaded(await loadState(projectId));
    } catch {
      setLoaded(null);
    }
  }, [projectId]);

  useEffect(() => {
    let live = true;
    setLoaded(null);
    loadState(projectId)
      .then((l) => {
        if (live) setLoaded(l);
      })
      .catch(() => {
        if (live) setLoaded(null);
      });
    const onChanged = (e: Event) => {
      if ((e as CustomEvent<ChangeSource>).detail === "plan" && live) void reload();
    };
    window.addEventListener(PROJECT_CHANGED, onChanged);
    return () => {
      live = false;
      window.removeEventListener(PROJECT_CHANGED, onChanged);
    };
  }, [projectId, reload]);

  const state = loaded?.state ?? null;
  const run = loaded?.run ?? null;
  const runId = state?.running?.runId ?? null;
  const loopPending = run?.ci_loop?.approval === "pending";

  // A running step changes on its own: follow it until it ends, then derive the step again.
  useEffect(() => {
    if (!runId) return;
    const timer = setInterval(() => {
      getAgentRun(projectId, runId)
        .then((next) => {
          if (next.status !== "running") {
            void reload();
            return;
          }
          setLoaded((cur) =>
            cur && cur.state.running
              ? {
                  run: next,
                  state: {
                    ...cur.state,
                    running: {
                      ...cur.state.running,
                      stepKey: next.ci_loop?.coding_step ?? cur.state.running.stepKey,
                      ciApprovalPending: ciPending(next),
                    },
                  },
                }
              : cur,
          );
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [projectId, runId, reload]);

  useEffect(() => {
    if (!loopPending || !runId) {
      setLoopInfo(null);
      return;
    }
    let live = true;
    getCiLoopApprovalInfo(projectId, runId)
      .then((info) => {
        if (live && info && info.branch) setLoopInfo(info);
      })
      .catch((e) => live && setError(errorText(e, "Could not load the CI approval")));
    return () => {
      live = false;
    };
  }, [projectId, runId, loopPending]);

  if (!state) return null;
  const step = deriveNextStep(state);

  const act = async (fn: () => Promise<unknown>, fallback: string) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setRejecting(false);
      setApproving(false);
      setReason("");
      announceProjectChanged("card");
      await reload();
    } catch (e) {
      setError(errorText(e, fallback));
    } finally {
      setBusy(false);
    }
  };

  const focus = (taskKey: string, tab: FocusTab) => {
    if (!state.planId) return;
    requestTaskFocus({ planId: state.planId, taskKey, tab });
    if (parseHash(window.location.hash).page !== "plan") navigate("plan", projectId);
  };

  const link = (
    <a
      className="primary button-link"
      href={hrefFor(step.page, projectId)}
      onClick={(e) => {
        e.preventDefault();
        navigate(step.page, projectId);
      }}
    >
      {step.action}
    </a>
  );

  let actions = link;
  const patch = state.proposedPatch;
  const open = state.openTask;
  const running = state.running;
  if (step.id === "review-patch" && patch) {
    actions = (
      <>
        <div className="btn-row">
          <button type="button" className="primary" onClick={() => focus(patch.taskKey, "patch")}>
            Review
          </button>
          <button
            type="button"
            className="danger"
            aria-expanded={rejecting}
            onClick={() => setRejecting((v) => !v)}
          >
            Reject…
          </button>
        </div>
        {rejecting && (
          <div role="group" aria-label={`Reject patch v${patch.version} of ${patch.taskKey}`}>
            <label>
              Your name{" "}
              <input value={reviewer} maxLength={100} onChange={(e) => setReviewer(e.target.value)} />
            </label>{" "}
            <label>
              Reason{" "}
              <input value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
            </label>
            <div className="btn-row">
              <button
                type="button"
                className="danger"
                disabled={busy || !reviewer.trim() || !reason.trim()}
                onClick={() =>
                  void act(
                    () =>
                      reviewPatch(projectId, patch.patchId, "reject", {
                        reviewer: reviewer.trim(),
                        reason: reason.trim(),
                      }),
                    "Could not reject the patch",
                  )
                }
              >
                Confirm reject
              </button>
              <button type="button" onClick={() => setRejecting(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </>
    );
  } else if (
    (step.id === "propose-checklist" || step.id === "approve-checklist" || step.id === "open-checklist") &&
    open
  ) {
    actions = (
      <div className="btn-row">
        <button type="button" className="primary" onClick={() => focus(open.key, "checklist")}>
          {step.action}
        </button>
      </div>
    );
  } else if (step.id === "approve-corrective" && open?.nextStep && state.planId) {
    const planId = state.planId;
    const stepKey = open.nextStep;
    actions = (
      <>
        <div className="btn-row">
          <button
            type="button"
            className="primary"
            aria-expanded={approving}
            onClick={() => setApproving((v) => !v)}
          >
            {step.action}
          </button>
          <button type="button" onClick={() => focus(open.key, "checklist")}>
            Open checklist
          </button>
        </div>
        {approving && (
          <div role="group" aria-label={`Approve corrective step ${stepKey} of ${open.key}`}>
            <label>
              Your name{" "}
              <input value={reviewer} maxLength={100} onChange={(e) => setReviewer(e.target.value)} />
            </label>{" "}
            <label>
              Reason{" "}
              <input value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
            </label>
            <div className="btn-row">
              <button
                type="button"
                disabled={busy || !reviewer.trim() || !reason.trim()}
                onClick={() =>
                  void act(
                    () =>
                      decideCorrectiveStep(projectId, planId, open.key, stepKey, "approve", {
                        by: reviewer.trim(),
                        reason: reason.trim(),
                      }),
                    "Could not approve the corrective step",
                  )
                }
              >
                Confirm approve
              </button>
              <button type="button" onClick={() => setApproving(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </>
    );
  } else if (step.id === "run-next-step" && open?.nextStep && state.planId) {
    const planId = state.planId;
    const stepKey = open.nextStep;
    actions = (
      <div className="btn-row">
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() =>
            void act(
              () =>
                open.resumable
                  ? resumeStep(projectId, planId, open.key, stepKey, false)
                  : runNextStep(projectId, planId, open.key, { acknowledge: false }),
              "Could not start the step",
            )
          }
        >
          {step.action}
        </button>
        <button type="button" onClick={() => focus(open.key, "checklist")}>
          Open checklist
        </button>
        {busy && (
          <span className="hint blocked-reason" role="note" aria-label="Why the next step cannot run">
            {open.resumable ? `Resuming ${stepKey}` : `Starting ${stepKey}`} is in progress; the
            button is enabled again when the request finishes.
          </span>
        )}
      </div>
    );
  } else if ((step.id === "step-running" || step.id === "approve-ci-branch") && running) {
    const loop = run?.ci_loop ?? null;
    const branch = loopInfo?.branch ?? loop?.branch ?? run?.ci?.branch ?? null;
    actions = (
      <>
        <p className="sub" aria-label="Run state">
          {run
            ? `Step ${run.steps_taken}/${run.max_steps}${loop ? ` · CI ${loop.phase.replace(/_/g, " ")}` : ""}`
            : "Running"}
          {run?.stop_requested ? " · stopping" : ""}
        </p>
        {step.id === "approve-ci-branch" && (
          <div className="ci-approval-inline">
            <p className="hint" role="note">
              CI branch <code>{branch ?? "<prefix>ci/<run-id>"}</code>: only this branch is pushed,
              never main or the base branch.
            </p>
            {loopPending && loopInfo && (
              <CiLoopApproval
                info={loopInfo}
                onApprove={(by) => act(() => approveCiLoop(projectId, running.runId, by), "Could not approve the CI branch")}
                onDeny={() => act(() => revokeCiLoop(projectId, running.runId), "Could not deny the CI branch")}
              />
            )}
            {!loopPending && run?.ci && run.ci.approval === "pending" && (
              <CIApproval
                ci={run.ci}
                onAnswer={(approve, by, keep) =>
                  act(
                    () =>
                      answerCiPush(projectId, running.runId, {
                        approve,
                        approved_by: by,
                        keep_branches: keep,
                      }),
                    "Could not answer the CI push",
                  )
                }
              />
            )}
          </div>
        )}
        <div className="btn-row">
          <button
            type="button"
            className="danger"
            disabled={busy || !!run?.stop_requested}
            onClick={() => void act(() => stopAgentRun(projectId, running.runId), "Could not stop the run")}
          >
            {run?.stop_requested ? "Stopping…" : "Stop"}
          </button>
          <button type="button" onClick={() => focus(running.taskKey, "agent")}>
            Open agent run
          </button>
        </div>
      </>
    );
  }

  return (
    <section className="card next-step" aria-label="Next step" data-step={step.id}>
      <p className="eyebrow">Next step</p>
      <h2>{step.title}</h2>
      <p className="sub">{step.detail}</p>
      {actions}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
