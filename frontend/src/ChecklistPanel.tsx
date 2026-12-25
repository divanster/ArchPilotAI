import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  addCorrectiveStep,
  agentReviseChecklist,
  buildChecklist,
  decideChecklist,
  decideCorrectiveStep,
  getChecklist,
  resumeStep,
  reviseChecklist,
  runNextStep,
  stopAgentRun,
  type ChecklistStatus,
  type ChecklistStep,
  type ChecklistView,
  type PlanTask,
} from "./api";
import { stopLabel } from "./stopReasons";

const POLL_MS = 1500;

interface Problem {
  code: string;
  step: string | null;
  message: string;
}

function problemsOf(e: unknown): Problem[] {
  if (!(e instanceof ApiError)) return [];
  const d = e.detail as { problems?: unknown } | null;
  return d && Array.isArray(d.problems) ? (d.problems as Problem[]) : [];
}

function parseKeys(text: string): string[] {
  return text
    .split(",")
    .map((k) => k.trim())
    .filter((k) => k !== "");
}

const skipped = (step: ChecklistStep) =>
  step.correction?.status === "rejected";

function StepStatus({ step }: { step: ChecklistStep }) {
  return (
    <span className="sub" aria-label={`Status of ${step.key}`}>
      {" "}
      <span className="badge">{skipped(step) ? "skipped" : step.status}</span>
      {step.patch ? ` · patch v${step.patch.version} ${step.patch.status}` : ""}
      {step.checks.tests ? ` · tests ${step.checks.tests}` : ""}
      {step.checks.finding_total !== null
        ? ` · ${step.checks.finding_total} finding(s)`
        : ""}
      {step.run?.stop_reason && step.run.status !== "finished"
        ? ` · ${stopLabel(step.run.stop_reason)}`
        : ""}
      {step.run?.resumed_from_run_id ? " · resumed" : ""}
      {step.resumable ? " · checkpoint saved" : ""}
    </span>
  );
}

/** A button that asks for the person's name and a reason before it acts. */
function NamedAction({
  label,
  confirm,
  danger = false,
  disabled,
  onConfirm,
}: {
  label: string;
  confirm: string;
  danger?: boolean;
  disabled: boolean;
  /** Resolves true when the action succeeded (the form then closes). */
  onConfirm: (by: string, reason: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [by, setBy] = useState("");
  const [why, setWhy] = useState("");
  return (
    <>
      <button
        type="button"
        className={danger ? "danger" : undefined}
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
      >
        {label}
      </button>
      {open && (
        <span role="group" aria-label={label}>
          {" "}
          <label>
            Your name{" "}
            <input
              value={by}
              maxLength={100}
              onChange={(e) => setBy(e.target.value)}
            />
          </label>{" "}
          <label>
            Reason{" "}
            <input
              value={why}
              maxLength={1000}
              onChange={(e) => setWhy(e.target.value)}
            />
          </label>{" "}
          <button
            type="button"
            className={danger ? "danger" : undefined}
            disabled={disabled || !by.trim() || !why.trim()}
            onClick={() =>
              void onConfirm(by.trim(), why.trim()).then((ok) => {
                if (ok) setOpen(false);
              })
            }
          >
            {confirm}
          </button>{" "}
          <button type="button" onClick={() => setOpen(false)}>
            Cancel
          </button>
        </span>
      )}
    </>
  );
}

export default function ChecklistPanel({
  projectId,
  planId,
  task,
  acknowledge,
  disabled,
  refreshKey = 0,
  onOpenPatch,
  onChanged,
  onStatusChange,
  onShowTab,
}: {
  projectId: string;
  planId: string;
  task: PlanTask;
  acknowledge: boolean;
  disabled: boolean;
  refreshKey?: number;
  onOpenPatch: (patchId: string) => void;
  onChanged?: () => void;
  /** The status of the current checklist version (null: no checklist). */
  onStatusChange?: (status: ChecklistStatus | null) => void;
  /** Shows another tab of the task (the agent run of a running step). */
  onShowTab?: (tab: "agent" | "patch") => void;
}) {
  const [view, setView] = useState<ChecklistView | null>(null);
  const [busy, setBusy] = useState(false);
  // What the request in flight does, shown when it is why the next step cannot run.
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [name, setName] = useState("");
  const [reason, setReason] = useState("");
  const [instruction, setInstruction] = useState("");
  // Unsaved dependency edits of one checklist version: step key -> comma-separated keys.
  const [edits, setEdits] = useState<{
    id: string | null;
    depends: Record<string, string>;
  }>({ id: null, depends: {} });
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const load = useCallback(async () => {
    try {
      const next = await getChecklist(projectId, planId, task.key);
      if (mounted.current && next && "checklist" in next) setView(next);
    } catch {
      // A missing checklist endpoint leaves the panel empty; task-level runs still work.
    }
  }, [projectId, planId, task.key]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const checklist = view?.checklist ?? null;
  const steps = checklist?.steps ?? [];
  const status = view ? (checklist?.status ?? null) : undefined;

  useEffect(() => {
    if (status !== undefined) onStatusChange?.(status);
  }, [status, onStatusChange]);
  const running = steps.some((s) => s.status === "running");

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, load]);

  const edited = checklist && edits.id === checklist.id ? edits.depends : {};
  const dependsText = (s: ChecklistStep) =>
    edited[s.key] ?? s.depends_on.join(", ");
  const editDepends = (key: string, value: string) =>
    setEdits({
      id: checklist?.id ?? null,
      depends: { ...edited, [key]: value },
    });

  const act = async (
    fn: () => Promise<unknown>,
    fallback: string,
    label = "Saving a change to the checklist",
  ): Promise<boolean> => {
    setBusy(true);
    setPending(label);
    setError(null);
    setProblems([]);
    try {
      await fn();
      await load();
      onChanged?.();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : fallback);
      setProblems(problemsOf(e));
      return false;
    } finally {
      if (mounted.current) {
        setBusy(false);
        setPending(null);
      }
    }
  };

  const propose = () =>
    act(async () => {
      setView(await buildChecklist(projectId, planId, task.key));
    }, "Could not propose a checklist");

  const agentRevise = () =>
    act(async () => {
      setView(
        await agentReviseChecklist(projectId, planId, task.key, instruction),
      );
      setInstruction("");
    }, "The agent revision failed");

  const saveRevision = () =>
    act(async () => {
      setView(
        await reviseChecklist(projectId, planId, task.key, {
          author: name.trim(),
          reason: reason.trim(),
          steps: steps.map((s) => ({
            key: s.key,
            title: s.title,
            goal: s.goal,
            acceptance_criteria: s.acceptance_criteria,
            expected_files: s.expected_files,
            depends_on: parseKeys(dependsText(s)),
            grouping_reason: s.grouping_reason,
            discovery_note: s.discovery_note,
            shared_criteria: s.shared_criteria,
          })),
          manual_verification: checklist?.manual_verification ?? [],
        }),
      );
    }, "Could not save the revision");

  const decide = (decision: "approve" | "reject") =>
    act(async () => {
      setView(
        await decideChecklist(projectId, planId, task.key, decision, {
          by: name.trim(),
          reason: reason.trim(),
        }),
      );
      setReason("");
    }, "Could not record the decision");

  const runNext = (restart = false) =>
    act(
      () => runNextStep(projectId, planId, task.key, { acknowledge, restart }),
      "Could not start the step",
      restart ? "Restarting the step" : "Starting the next step",
    );

  const resume = (stepKey: string) =>
    act(
      () => resumeStep(projectId, planId, task.key, stepKey, acknowledge),
      "Could not resume the step",
      `Resuming ${stepKey}`,
    );

  const stopRun = (runId: string) =>
    act(
      () => stopAgentRun(projectId, runId),
      "Could not stop the run",
      "Stopping the run",
    );

  const addCorrective = (stepKey: string, by: string, why: string) =>
    act(
      async () => {
        setView(
          await addCorrectiveStep(projectId, planId, task.key, {
            by,
            reason: why,
            step_key: stepKey,
          }),
        );
      },
      "Could not add the corrective step",
      "Adding a corrective step",
    );

  const decideCorrective = (
    stepKey: string,
    decision: "approve" | "reject",
    by: string,
    why: string,
  ) =>
    act(
      async () => {
        setView(
          await decideCorrectiveStep(
            projectId,
            planId,
            task.key,
            stepKey,
            decision,
            { by, reason: why },
          ),
        );
      },
      "Could not record the decision",
      `Recording the decision on ${stepKey}`,
    );

  const proposed = checklist?.status === "proposed";
  const approved = checklist?.status === "approved";
  const next = steps.find((s) => s.key === view?.next_step) ?? null;
  const incomplete = approved ? (view?.incomplete ?? []) : [];
  // A corrective step runs only after a person approves it.
  const unapproved =
    next?.correction && next.correction.status !== "approved" ? next : null;
  const inProgress = steps.some(
    (s) => s.status === "running" || s.status === "proposed",
  );
  const runningStep = steps.find((s) => s.status === "running") ?? null;
  const reviewStep = steps.find((s) => s.status === "proposed") ?? null;
  const runBlocked = disabled || busy || inProgress || !!unapproved;
  const named = name.trim() !== "" && reason.trim() !== "";
  const depsChanged = steps.some(
    (s) => dependsText(s) !== s.depends_on.join(", "),
  );

  return (
    <div data-testid={`checklist-${task.key}`}>
      <h4>Coding checklist</h4>
      <p className="sub">
        The task is split into ordered coding steps from its acceptance
        criteria. A person approves the checklist before the first coding run;
        the agent then works on one step at a time, starting from the files
        accepted for earlier steps.
      </p>
      {!checklist && (
        <div className="btn-row">
          <button
            type="button"
            disabled={disabled || busy}
            onClick={() => void propose()}
          >
            Propose checklist
          </button>
        </div>
      )}
      {checklist && (
        <div aria-label={`Checklist of ${task.key}`}>
          <p>
            <strong>v{checklist.version}</strong>{" "}
            <span className="badge">{checklist.status}</span> · proposed by{" "}
            {checklist.proposed_by}
            {checklist.proposal_reason ? ` (${checklist.proposal_reason})` : ""}
            {checklist.decided_by
              ? ` · ${checklist.status} by ${checklist.decided_by}`
              : ""}
            {checklist.decision_reason ? `: ${checklist.decision_reason}` : ""}
          </p>
          {checklist.read_only && (
            <p className="sub">This checklist version is read-only.</p>
          )}
          {checklist.warnings.length > 0 && (
            <ul className="hint" aria-label="Checklist warnings">
              {checklist.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          {incomplete.length > 0 && (
            <div aria-label="Incomplete accepted steps">
              {incomplete.map((g) => (
                <div
                  key={g.step_key}
                  className="hint"
                  aria-label={`Incomplete ${g.step_key}`}
                >
                  {g.missing.length > 0 && (
                    <p>
                      {g.step_key} was accepted without:{" "}
                      {g.missing.join(", ")}
                    </p>
                  )}
                  {g.to_delete.length > 0 && (
                    <p>Not deleted: {g.to_delete.join(", ")}</p>
                  )}
                  <NamedAction
                    label={`Add corrective step for ${g.step_key}`}
                    confirm="Add corrective step"
                    disabled={disabled || busy || !!runningStep}
                    onConfirm={(by, why) => addCorrective(g.step_key, by, why)}
                  />
                </div>
              ))}
            </div>
          )}
          <ol aria-label="Checklist steps">
            {steps.map((s) => (
              <li key={s.key} data-testid={`step-${s.key}`}>
                <strong>
                  {s.key} {s.title}
                </strong>{" "}
                {s.correction ? (
                  <span className="badge" aria-label={`Corrective ${s.key}`}>
                    corrective
                  </span>
                ) : (
                  <span
                    className="badge"
                    aria-label={`Criteria count of ${s.key}`}
                  >
                    {s.criteria_count} criteria
                  </span>
                )}
                <StepStatus step={s} />
                <p className="sub">{s.goal}</p>
                {s.correction && (
                  <div aria-label={`Correction of ${s.key}`}>
                    <p className="sub">
                      Completes {s.correction.corrects}
                      {s.correction.missing.length > 0
                        ? ` · create ${s.correction.missing.join(", ")}`
                        : ""}
                      {s.correction.to_delete.length > 0
                        ? ` · delete ${s.correction.to_delete.join(", ")}`
                        : ""}
                      . Added by {s.correction.proposed_by}:{" "}
                      {s.correction.reason}
                    </p>
                    {s.correction.status === "proposed" ? (
                      <p className="sub">
                        Waits for a person&apos;s approval before it runs.{" "}
                        <NamedAction
                          label={`Approve ${s.key}`}
                          confirm="Confirm approve"
                          disabled={disabled || busy}
                          onConfirm={(by, why) =>
                            decideCorrective(s.key, "approve", by, why)
                          }
                        />{" "}
                        <NamedAction
                          label={`Reject ${s.key}`}
                          confirm="Confirm reject"
                          danger
                          disabled={disabled || busy}
                          onConfirm={(by, why) =>
                            decideCorrective(s.key, "reject", by, why)
                          }
                        />
                      </p>
                    ) : (
                      <p className="sub">
                        {s.correction.status === "approved"
                          ? "Approved"
                          : "Rejected"}{" "}
                        by {s.correction.decided_by}
                        {s.correction.decision_reason
                          ? `: ${s.correction.decision_reason}`
                          : ""}
                        {s.correction.status === "rejected"
                          ? " · skipped, it does not run"
                          : ""}
                      </p>
                    )}
                  </div>
                )}
                {s.grouping_reason && (
                  <p className="sub" aria-label={`Why grouped ${s.key}`}>
                    Why grouped: {s.grouping_reason}
                  </p>
                )}
                {proposed ? (
                  <label>
                    Depends on{" "}
                    <input
                      aria-label={`Depends on of ${s.key}`}
                      value={dependsText(s)}
                      disabled={busy}
                      onChange={(e) => editDepends(s.key, e.target.value)}
                    />
                  </label>
                ) : (
                  <p className="sub">
                    Depends on: {s.depends_on.join(", ") || "nothing"}
                  </p>
                )}
                {s.acceptance_criteria.length > 0 && (
                  <ul aria-label={`Criteria of ${s.key}`}>
                    {s.acceptance_criteria.map((c) => (
                      <li key={c}>{c}</li>
                    ))}
                  </ul>
                )}
                {s.shared_criteria.length > 0 && (
                  <ul aria-label={`Shared criteria of ${s.key}`}>
                    {s.shared_criteria.map((c) => (
                      <li key={c.criterion}>
                        Also in another step: {c.criterion} ({c.reason})
                      </li>
                    ))}
                  </ul>
                )}
                <p className="sub" aria-label={`Expected files of ${s.key}`}>
                  Expected files:{" "}
                  {s.expected_files.length > 0
                    ? s.expected_files.map((f, i) => (
                        <span key={f.path}>
                          {i > 0 ? ", " : ""}
                          <code>{f.path}</code> ({f.source})
                        </span>
                      ))
                    : "discover during run"}
                  {s.expected_files.length === 0 && s.discovery_note
                    ? ` (${s.discovery_note})`
                    : ""}
                </p>
                {s.warnings.length > 0 && (
                  <ul className="hint" aria-label={`Warnings of ${s.key}`}>
                    {s.warnings.map((w) => (
                      <li key={w}>{w}</li>
                    ))}
                  </ul>
                )}
                {s.patch && (
                  <button
                    type="button"
                    onClick={() => onOpenPatch(s.patch?.id as string)}
                  >
                    Open patch of {s.key}
                  </button>
                )}
              </li>
            ))}
          </ol>
          {checklist.manual_verification.length > 0 && (
            <>
              <p className="sub">Verified manually (no coding step):</p>
              <ul aria-label="Manual verification">
                {checklist.manual_verification.map((m) => (
                  <li key={m.criterion}>
                    {m.criterion} <span className="sub">({m.reason})</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          {proposed && (
            <fieldset disabled={busy || disabled}>
              <legend>Review the checklist</legend>
              <p className="hint" role="note">
                Approving switches this task to step-based mode: task-level
                Generate patch and Run agent will be blocked, and only the
                approved coding steps can run.
              </p>
              <label>
                Your name{" "}
                <input
                  value={name}
                  maxLength={100}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>{" "}
              <label>
                Reason{" "}
                <input
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                />
              </label>
              <div className="btn-row">
                <button
                  type="button"
                  disabled={!named || depsChanged}
                  onClick={() => void decide("approve")}
                >
                  Approve checklist
                </button>
                <button
                  type="button"
                  className="danger"
                  disabled={!named}
                  onClick={() => void decide("reject")}
                >
                  Reject checklist
                </button>
                <button
                  type="button"
                  disabled={!named || !depsChanged}
                  onClick={() => void saveRevision()}
                >
                  Save revision
                </button>
              </div>
              <label>
                Instruction for the agent{" "}
                <input
                  value={instruction}
                  maxLength={2000}
                  onChange={(e) => setInstruction(e.target.value)}
                />
              </label>{" "}
              <button type="button" onClick={() => void agentRevise()}>
                Ask the agent to propose a revision
              </button>
              <p className="sub">
                The agent can only propose; a person approves.
              </p>
            </fieldset>
          )}
          {(checklist.status === "rejected" ||
            checklist.status === "superseded") && (
            <div className="btn-row">
              <button
                type="button"
                disabled={disabled || busy}
                onClick={() => void propose()}
              >
                Propose a new version
              </button>
            </div>
          )}
          {approved && (
            <div className="btn-row">
              {next?.resumable ? (
                <>
                  <button
                    type="button"
                    disabled={runBlocked}
                    onClick={() => void resume(next.key)}
                  >
                    Resume {next.key}
                  </button>
                  <button
                    type="button"
                    disabled={runBlocked}
                    onClick={() => void runNext(true)}
                  >
                    Restart {next.key}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={runBlocked || !next}
                  onClick={() => void runNext()}
                >
                  {next ? `Run next step (${next.key})` : "All steps accepted"}
                </button>
              )}
              {(next || inProgress) && runBlocked && (
                <span
                  className="hint blocked-reason"
                  role="note"
                  aria-label="Why the next step cannot run"
                >
                  {runningStep ? (
                    <>
                      {runningStep.key} is running; the next step starts after
                      its patch is accepted.{" "}
                      {runningStep.run && (
                        <button
                          type="button"
                          className="danger"
                          onClick={() =>
                            void stopRun(runningStep.run?.id as string)
                          }
                        >
                          Stop {runningStep.key}
                        </button>
                      )}{" "}
                      {onShowTab && (
                        <button type="button" onClick={() => onShowTab("agent")}>
                          Open agent run
                        </button>
                      )}
                    </>
                  ) : reviewStep ? (
                    <>
                      The patch of {reviewStep.key}
                      {reviewStep.patch ? ` (v${reviewStep.patch.version})` : ""}{" "}
                      waits for your review; the next step starts after it is
                      accepted.{" "}
                      {reviewStep.patch && (
                        <button
                          type="button"
                          onClick={() =>
                            onOpenPatch(reviewStep.patch?.id as string)
                          }
                        >
                          Review patch of {reviewStep.key}
                        </button>
                      )}
                    </>
                  ) : unapproved?.correction ? (
                    <>
                      {unapproved.key} is a corrective step for{" "}
                      {unapproved.correction.corrects}; it runs only after a
                      person approves it. Approve or reject it in the step
                      above.
                    </>
                  ) : busy ? (
                    <>
                      {pending ?? "A request"} is in progress; the next step can
                      run when it finishes.{" "}
                      <button type="button" onClick={() => void load()}>
                        Reload checklist
                      </button>
                    </>
                  ) : (
                    <>
                      A patch action of {task.key} is in progress on the Patch
                      tab; the next step can run when it finishes.{" "}
                      {onShowTab && (
                        <button
                          type="button"
                          onClick={() => onShowTab("patch")}
                        >
                          Open Patch tab
                        </button>
                      )}
                    </>
                  )}
                </span>
              )}
            </div>
          )}
          {view && view.history.length > 1 && (
            <details>
              <summary>Checklist history</summary>
              <ul aria-label="Checklist history">
                {view.history.map((h) => (
                  <li key={h.id}>
                    v{h.version} <span className="badge">{h.status}</span> ·{" "}
                    {h.proposed_by}
                    {h.decided_by ? ` · ${h.decided_by}` : ""}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {problems.length > 0 && (
        <ul aria-label="Checklist problems">
          {problems.map((p, i) => (
            <li key={`${p.code}:${i}`}>
              <code>{p.code}</code> {p.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
