import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import PatchPanel, { type TaskTab } from "./PatchPanel";
import DecisionsCard from "./DecisionsCard";
import ProjectHeader from "./ProjectHeader";
import { StatusBadge } from "./ui";
import { AdvancedDetails, useAdvanced } from "./advanced";
import {
  PROJECT_CHANGED,
  TASK_FOCUS,
  announceProjectChanged,
  takeTaskFocus,
  type ChangeSource,
  type TaskFocus,
} from "./events";
import {
  buildPlan,
  decidePlan,
  editPlanDependency,
  ApiError,
  exportWorkspace,
  getPlan,
  listPlans,
  listProposals,
  listRequirements,
  type ImplementationPlan,
  type PlanSummary,
  type PlanTask,
  type PatchSummary,
  type ProposalSummary,
} from "./api";

const AI_FLAG_PREFIX = "AI recommendation";
// A diagram node without a component (e.g. an identity provider) is information, not an error.
const UNMAPPED_NODE_WARNING = /diagram node\(s\) have no component/i;

const TASK_TABS: [TaskTab, string][] = [
  ["overview", "Overview"],
  ["checklist", "Checklist"],
  ["agent", "Agent"],
  ["patch", "Patch"],
  ["repository", "Repository"],
];

const BULLET_PREFIX = /^\s*(?:[-*•·–—]+|\d+[.)])\s*/;

/** Readable text of a list entry; the payload carries strings but may hold markers or objects. */
function itemText(item: unknown): string {
  if (typeof item === "string") {
    const text = item.replace(BULLET_PREFIX, "").trim();
    return /[\p{L}\p{N}]/u.test(text) ? text : "";
  }
  if (item && typeof item === "object") {
    const o = item as Record<string, unknown>;
    for (const k of ["title", "text", "description", "criterion", "name"]) {
      if (typeof o[k] === "string") return itemText(o[k]);
    }
  }
  return "";
}

function requirementLabel(item: unknown, titles: Map<string, string>): string {
  const id =
    typeof item === "string"
      ? item
      : item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"
        ? (item as { id: string }).id
        : null;
  if (id) {
    const known = titles.get(id)?.trim();
    if (known) return known;
    const own = itemText(item);
    return own && own !== id ? own : id;
  }
  return itemText(item);
}

interface EditorFields {
  reason: string;
  author: string;
  setReason: (v: string) => void;
  setAuthor: (v: string) => void;
}

// Adding task -> target closes a cycle when target already depends on task, directly or not.
function wouldCycle(allTasks: PlanTask[], task: PlanTask, target: PlanTask): boolean {
  const byKey = new Map(allTasks.map((t) => [t.key, t]));
  const seen = new Set<string>();
  const stack = [target.key];
  while (stack.length > 0) {
    const key = stack.pop() as string;
    if (key === task.key) return true;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const next of byKey.get(key)?.depends_on ?? []) stack.push(next);
  }
  return false;
}

function stripTrailingHeading(text: string): string {
  const trimmed = text.trimEnd();
  const idx = trimmed.lastIndexOf("\n");
  const last = trimmed.slice(idx + 1);
  if (!/^\s*\d+\.\s+[A-Z][\w ]+$/.test(last)) return text;
  return trimmed.slice(0, idx < 0 ? 0 : idx).trimEnd();
}

function DependencyEditor({
  task,
  allTasks,
  fields,
  onClose,
  onEdit,
}: {
  task: PlanTask;
  allTasks: PlanTask[];
  fields: EditorFields;
  onClose: () => void;
  onEdit: (
    action: "add" | "remove",
    task: PlanTask,
    target: PlanTask,
    reason: string,
    author: string,
  ) => Promise<void>;
}) {
  const [target, setTarget] = useState("");
  const [confirmKey, setConfirmKey] = useState<string | null>(null);
  const { reason, author, setReason, setAuthor } = fields;
  const candidates = allTasks.filter((t) => t.id !== task.id && !task.depends_on.includes(t.key));
  const ready = reason.trim() !== "" && author.trim() !== "";
  const byKey = new Map(allTasks.map((t) => [t.key, t]));
  const sourceOf = new Map(task.dependencies.map((d) => [d.key, d.source]));

  return (
    <div
      role="group"
      aria-label={`Edit dependencies for ${task.key}`}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="stack">
        <label>
          Depends on
          <select
            aria-label={`Dependency for ${task.key}`}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          >
            <option value="">Select a task…</option>
            {candidates.map((t) => (
              <option
                key={t.id}
                value={t.id}
                disabled={wouldCycle(allTasks, task, t)}
                title={wouldCycle(allTasks, task, t) ? "Would create a cycle" : undefined}
              >
                {t.key} · {t.title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Reason
          <input
            aria-label={`Reason for ${task.key}`}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <label>
          Your name
          <input
            aria-label={`Author for ${task.key}`}
            maxLength={100}
            value={author}
            onChange={(e) => setAuthor(e.target.value)}
          />
        </label>
        <div className="btn-row">
          <button
            type="button"
            disabled={!target || !ready}
            onClick={() => {
              const chosen = allTasks.find((t) => t.id === target);
              if (chosen) void onEdit("add", task, chosen, reason, author).then(() => setTarget(""));
            }}
          >
            Add
          </button>
          {task.depends_on.map((key) => {
            const other = byKey.get(key);
            const derived = sourceOf.get(key) === "diagram" || sourceOf.get(key) === "nfr rule";
            return (
              <button
                key={key}
                type="button"
                disabled={!ready || !other}
                onClick={() => {
                  if (!other) return;
                  if (derived) setConfirmKey(key);
                  else void onEdit("remove", task, other, reason, author);
                }}
              >
                {derived ? `Remove derived dependency ${key}` : `Remove ${key}`}
              </button>
            );
          })}
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
        {confirmKey && (
          <div role="alert">
            <p>The next Rebuild will restore {confirmKey}. Remove it anyway?</p>
            <div className="btn-row">
              <button
                type="button"
                onClick={() => {
                  const other = byKey.get(confirmKey);
                  setConfirmKey(null);
                  if (other) void onEdit("remove", task, other, reason, author);
                }}
              >
                Confirm removal
              </button>
              <button type="button" onClick={() => setConfirmKey(null)}>
                Keep dependency
              </button>
            </div>
          </div>
        )}
        <p className="hint">Add and remove need a reason and your name; they are recorded.</p>
      </div>
    </div>
  );
}

function TaskCard({
  task,
  titles,
  allTasks,
  editable,
  editing,
  onToggleEditor,
  fields,
  open,
  onToggleSection,
  onEdit,
  approved,
  focus,
  children,
}: {
  children: (
    tab: TaskTab,
    reportLatestPatch: (latest: PatchSummary | null) => void,
    showTab: (tab: TaskTab) => void,
  ) => ReactNode;
  approved: boolean;
  /** A request (from the Next step card) to show one tab of this task and scroll to it. */
  focus: { tab: TaskTab; nonce: number } | null;
  task: PlanTask;
  titles: Map<string, string>;
  allTasks: PlanTask[];
  editable: boolean;
  editing: boolean;
  onToggleEditor: (open: boolean) => void;
  fields: EditorFields;
  open: Set<string>;
  onToggleSection: (key: string, isOpen: boolean) => void;
  onEdit: (
    action: "add" | "remove",
    task: PlanTask,
    target: PlanTask,
    reason: string,
    author: string,
  ) => Promise<void>;
}) {
  const editButton = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLLIElement>(null);
  const advanced = useAdvanced();
  const [tab, setTab] = useState<TaskTab>("overview");
  const [latestPatch, setLatestPatch] = useState<PatchSummary | null>(null);
  useEffect(() => {
    if (!focus) return;
    setTab(focus.tab);
    card.current?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [focus]);
  const reqKey = `${task.id}:req`;
  const acKey = `${task.id}:ac`;
  const criteria = (task.acceptance_criteria as unknown[])
    .map(itemText)
    .filter((c) => c !== "");
  const linked = (task.requirement_ids as unknown[])
    .map((r) => requirementLabel(r, titles))
    .filter((r) => r !== "");
  return (
    <li className="card" data-testid={`task-${task.key}`} ref={card}>
      <div className="title-row">
        <h3>
          {task.key} · {task.title}
        </h3>
        <span className="badge badge-type">{task.kind}</span>
        <span className="badge" data-testid={`task-status-${task.key}`}>
          {task.status}
        </span>
      </div>
      {latestPatch && (
        <p className="sub" data-testid={`latest-patch-${task.key}`}>
          <strong>Latest patch:</strong> v{latestPatch.version}{" "}
          <StatusBadge status={latestPatch.status} />{" "}
          <button type="button" className="link-button" onClick={() => setTab("patch")}>
            open
          </button>
        </p>
      )}
      <div className="task-tabs" role="tablist" aria-label={`Sections of ${task.key}`}>
        {TASK_TABS.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            className="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "overview" && (
        <div role="tabpanel" aria-label={`Overview of ${task.key}`}>
      {task.description && <p className="sub">{task.description}</p>}
      {task.flags.length > 0 && (
        <ul aria-label={`Flags for ${task.key}`}>
          {task.flags.map((f) => (
            <li key={f}>
              <span
                className={`badge ${f.startsWith(AI_FLAG_PREFIX) ? "badge-ai" : "badge-warn"}`}
              >
                {f}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p>
        <strong>Depends on:</strong>{" "}
        {task.dependencies.length === 0
          ? "none"
          : task.dependencies.map((d, i) => (
              <span key={d.key}>
                {i > 0 && ", "}
                {d.key}
                {d.source === "nfr rule" && (
                  <>
                    {" "}
                    <span className="badge badge-type">derived: nfr rule</span>
                  </>
                )}
                {d.source === "manual" && (
                  <>
                    {" "}
                    <span
                      className="badge badge-warn"
                      title={`${d.reason ?? ""}${d.author ? ` (${d.author})` : ""}`}
                    >
                      edited
                    </span>
                  </>
                )}
              </span>
            ))}
      </p>
      {editable && advanced && (
        <>
          <button
            type="button"
            ref={editButton}
            aria-expanded={editing}
            onClick={() => onToggleEditor(!editing)}
          >
            Edit dependencies
          </button>
          {editing && (
            <DependencyEditor
              task={task}
              allTasks={allTasks}
              fields={fields}
              onEdit={onEdit}
              onClose={() => {
                onToggleEditor(false);
                editButton.current?.focus();
              }}
            />
          )}
        </>
      )}
      {task.notes.length > 0 && (
        <ul aria-label={`Dependency notes for ${task.key}`}>
          {task.notes.map((n, i) => (
            <li key={i}>
              <span className="badge badge-warn">Unmapped dependency</span>{" "}
              {n.replace(/^Unmapped dependency:\s*/, "")}
            </li>
          ))}
        </ul>
      )}
      {task.related.length > 0 && (
        <p className="muted">Related: {task.related.join(", ")}</p>
      )}
      <details
        open={open.has(reqKey)}
        onToggle={(e) => onToggleSection(reqKey, e.currentTarget.open)}
      >
        <summary>Linked requirements ({linked.length})</summary>
        {linked.length === 0 ? (
          <p className="muted">None.</p>
        ) : (
          <ul aria-label={`Requirements for ${task.key}`}>
            {linked.map((label, i) => (
              <li key={i}>{label}</li>
            ))}
          </ul>
        )}
      </details>
      <details open={open.has(acKey)} onToggle={(e) => onToggleSection(acKey, e.currentTarget.open)}>
        <summary>Acceptance criteria ({criteria.length})</summary>
        {criteria.length === 0 ? (
          <p className="muted">None recorded.</p>
        ) : (
          <ul aria-label={`Acceptance criteria for ${task.key}`}>
            {criteria.map((c, i) => (
              <li key={i}>
                {c}
                {c.includes("needs clarification") && (
                  <>
                    {" "}
                    <span className="badge badge-warn">Needs clarification</span>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
      </details>
      {task.blocking_questions.length > 0 && (
        <div role="note">
          <strong>Blocking questions</strong>
          <ul aria-label={`Blocking questions for ${task.key}`}>
            {task.blocking_questions.map((q, i) => (
              <li key={i}>{q}</li>
            ))}
          </ul>
        </div>
      )}
        </div>
      )}
      {tab !== "overview" && !approved && (
        <p className="muted">
          Approve the plan to use the checklist, agent, patches and repository for this task.
        </p>
      )}
      {children(tab, setLatestPatch, setTab)}
    </li>
  );
}

export default function PlanSection({
  projectId,
  projectName,
  projectDescription,
}: {
  projectId: string;
  projectName?: string | null;
  projectDescription?: string | null;
}) {
  const [summaries, setSummaries] = useState<PlanSummary[] | null>(null);
  const [selected, setSelected] = useState<ImplementationPlan | null>(null);
  const [proposals, setProposals] = useState<ProposalSummary[]>([]);
  const [titles, setTitles] = useState<Map<string, string>>(new Map());
  const [confirmedCount, setConfirmedCount] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [author, setAuthor] = useState("");
  const [openSections, setOpenSections] = useState<Set<string>>(new Set());
  const [showOlder, setShowOlder] = useState(false);
  const [confirmRebuild, setConfirmRebuild] = useState(false);
  const advanced = useAdvanced();
  const [foreign, setForeign] = useState<string | null>(null);
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [focus, setFocus] = useState<
    { taskKey: string; tab: TaskTab; nonce: number } | null
  >(null);
  // Bumped when the Next step card changed something: the task panels load again.
  const [tick, setTick] = useState(0);
  const selectedRef = useRef<ImplementationPlan | null>(null);
  useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);
  const fields: EditorFields = { reason, author, setReason, setAuthor };

  const applyFocus = useCallback(
    async (f: TaskFocus) => {
      try {
        if (selectedRef.current?.id !== f.planId) {
          const plan = await getPlan(projectId, f.planId);
          selectedRef.current = plan;
          setSelected(plan);
        }
        setFocus({ taskKey: f.taskKey, tab: f.tab, nonce: Date.now() });
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load plan");
      }
    },
    [projectId],
  );

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [list, props, reqs] = await Promise.all([
        listPlans(projectId),
        listProposals(projectId),
        listRequirements(projectId),
      ]);
      setTitles(new Map(reqs.map((r) => [r.id, r.title])));
      setConfirmedCount(reqs.filter((r) => r.status === "confirmed").length);
      setProposals(props);
      setSummaries(list);
      const first = list.length > 0 ? await getPlan(projectId, list[0].id) : null;
      selectedRef.current = first;
      setSelected(first);
      const pending = takeTaskFocus();
      if (pending) await applyFocus(pending);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Failed to load plan");
    }
  }, [projectId, applyFocus]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onFocus = () => {
      const pending = takeTaskFocus();
      if (pending) void applyFocus(pending);
    };
    const onChanged = (e: Event) => {
      if ((e as CustomEvent<ChangeSource>).detail !== "card") return;
      setFocus(null);
      setTick((n) => n + 1);
      const current = selectedRef.current;
      if (current) void getPlan(projectId, current.id).then(setSelected).catch(() => undefined);
    };
    window.addEventListener(TASK_FOCUS, onFocus);
    window.addEventListener(PROJECT_CHANGED, onChanged);
    return () => {
      window.removeEventListener(TASK_FOCUS, onFocus);
      window.removeEventListener(PROJECT_CHANGED, onChanged);
    };
  }, [projectId, applyFocus]);

  function select(id: string) {
    void getPlan(projectId, id)
      .then(setSelected)
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load plan"));
  }

  async function act(fn: () => Promise<ImplementationPlan>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      const plan = await fn();
      setSelected(plan);
      setSummaries((cur) => {
        const summary: PlanSummary = {
          id: plan.id,
          project_id: plan.project_id,
          proposal_id: plan.proposal_id,
          version: plan.version,
          status: plan.status,
          generated_at: plan.generated_at,
          source_graph_built_at: plan.source_graph_built_at,
          task_count: plan.tasks.length,
        };
        const rest = (cur ?? []).filter((s) => s.id !== plan.id);
        return [summary, ...rest].sort((a, b) => b.version - a.version);
      });
      announceProjectChanged("plan");
    } catch (e) {
      setError(e instanceof Error ? e.message : fallback);
    } finally {
      setBusy(false);
    }
  }

  async function edit(
    action: "add" | "remove",
    task: PlanTask,
    target: PlanTask,
    reason: string,
    author: string,
  ) {
    if (!selected) return;
    const planId = selected.id;
    await act(
      () =>
        editPlanDependency(projectId, planId, action, {
          task_id: task.id,
          depends_on_task_id: target.id,
          reason: reason.trim(),
          author: author.trim(),
        }),
      "Dependency edit failed",
    );
  }

  async function refreshPlan() {
    announceProjectChanged("plan");
    if (!selected) return;
    try {
      setSelected(await getPlan(projectId, selected.id));
    } catch {
      // keep the current view; the next load will retry
    }
  }

  async function doExport(confirm: boolean) {
    setBusy(true);
    setError(null);
    setExportMsg(null);
    try {
      const r = await exportWorkspace(projectId, confirm);
      setForeign(null);
      setExportMsg(
        `Exported to ${r.folder}: ${r.written.length} written, ${r.unchanged.length} unchanged.`,
      );
    } catch (e) {
      if (e instanceof ApiError && (e.detail as { code?: string } | null)?.code === "foreign_files") {
        setForeign(e.message);
      } else {
        setError(e instanceof Error ? e.message : "Export failed");
      }
    } finally {
      setBusy(false);
    }
  }

  const draft = selected?.status === "draft";
  const unmappedNotes = selected
    ? selected.tasks.reduce((n, t) => n + t.notes.length, 0)
    : 0;
  const sectionKeys = (selected?.tasks ?? []).flatMap((t) => [`${t.id}:req`, `${t.id}:ac`]);
  const allOpen = sectionKeys.length > 0 && sectionKeys.every((k) => openSections.has(k));
  const sortedSummaries = [...(summaries ?? [])].sort((a, b) => b.version - a.version);
  const latestIds = new Set(sortedSummaries.slice(0, 3).map((s) => s.id));
  // Advanced keeps the full version tabs; otherwise only the current plan (and the one being
  // looked at) is a tab and every other version sits under "Older versions".
  const isVisible = (s: PlanSummary) =>
    advanced
      ? latestIds.has(s.id) || s.status !== "draft" || s.id === selected?.id
      : s.id === sortedSummaries[0]?.id || s.id === selected?.id;
  const older = sortedSummaries.filter((s) => !isVisible(s));
  const shownVersions =
    advanced && showOlder ? sortedSummaries : sortedSummaries.filter(isVisible);
  const notes = (selected?.warnings ?? []).filter((w) => UNMAPPED_NODE_WARNING.test(w));
  const warnings = (selected?.warnings ?? []).filter((w) => !UNMAPPED_NODE_WARNING.test(w));
  const hasPlan = !!summaries && summaries.length > 0;
  const description = projectDescription ? stripTrailingHeading(projectDescription) : projectDescription;

  return (
    <section aria-label="Plan" className="stack">
      <ProjectHeader
        projectId={projectId}
        name={projectName}
        description={description}
        proposals={proposals}
        confirmedCount={confirmedCount}
        plans={summaries ?? undefined}
      />
      <DecisionsCard projectId={projectId} />
      <div className="card">
        <h2>Implementation plan</h2>
        <p className="sub">
          Built deterministically from the latest approved architecture. Each build creates a new
          draft version; approved plans are never edited. No code is generated.
        </p>
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={() =>
            hasPlan ? setConfirmRebuild(true) : void act(() => buildPlan(projectId), "Plan build failed")
          }
        >
          {busy ? "Working…" : hasPlan ? "Rebuild plan" : "Build plan"}
        </button>
        {confirmRebuild && (
          <div role="alertdialog" aria-label="Confirm rebuild" className="warn-box">
            <p>
              Rebuilding creates a <strong>new plan version</strong>. Tasks in the new version are
              detached from patches accepted on the current version; the approved plan itself is
              not changed. Drafts older than the last 3 are archived (hidden from the list).
            </p>
            <div className="btn-row">
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setConfirmRebuild(false);
                  void act(() => buildPlan(projectId), "Plan build failed");
                }}
              >
                Rebuild anyway
              </button>
              <button type="button" onClick={() => setConfirmRebuild(false)}>
                Cancel
              </button>
            </div>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </div>

      {loadError && (
        <div role="alert">
          <p>{loadError}</p>
          <button type="button" onClick={() => void load()}>
            Retry plan
          </button>
        </div>
      )}
      {!loadError && summaries === null && <p className="muted">Loading plan…</p>}
      {summaries && summaries.length === 0 && <p className="state">No plan built yet.</p>}

      {selected && (
        <div data-testid="plan">
          <div className="card">
            <ul className="arch-tabs" aria-label="Plan versions">
              {shownVersions.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className="tab"
                    aria-pressed={selected.id === s.id}
                    onClick={() => select(s.id)}
                  >
                    V{s.version}
                    <span className="visually-hidden"> ({s.status})</span>
                  </button>
                </li>
              ))}
              {advanced && older.length > 0 && (
                <li>
                  <button
                    type="button"
                    className="tab"
                    aria-expanded={showOlder}
                    onClick={() => setShowOlder((v) => !v)}
                  >
                    {showOlder
                      ? "Hide archived drafts"
                      : `Show ${older.length} archived drafts`}
                  </button>
                </li>
              )}
            </ul>
            {!advanced && older.length > 0 && (
              <details className="older-versions">
                <summary>Older versions ({older.length})</summary>
                <ul aria-label="Older plan versions">
                  {older.map((s) => (
                    <li key={s.id}>
                      <button type="button" className="link-button" onClick={() => select(s.id)}>
                        V{s.version} · {s.status}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="title-row">
              <h2>Plan version {selected.version}</h2>
              <StatusBadge status={selected.status} testId="plan-status" />
            </div>
            <p className="sub">
              {selected.tasks.length} task(s) in implementation order ·{" "}
              {selected.dependency_count} dependencies derived · {selected.unmapped_node_count}{" "}
              diagram node(s) unmapped
            </p>
            {warnings.length > 0 && (
              <ul aria-label="Plan warnings">
                {warnings.map((w, i) => (
                  <li key={i} role="alert">
                    <span className="badge badge-warn">Warning</span> {w}
                  </li>
                ))}
              </ul>
            )}
            {notes.length > 0 && (
              <ul aria-label="Plan notes" className="plan-notes">
                {notes.map((w, i) => (
                  <li key={i} role="note" className="neutral-note">
                    <span className="badge">Note</span> {w}
                  </li>
                ))}
              </ul>
            )}
            {draft && unmappedNotes > 0 && (
              <p role="note" className="neutral-note" data-testid="unmapped-banner">
                <span className="badge">Unmapped dependency</span> {unmappedNotes}{" "}
                unmapped dependency note(s) remain. Approving keeps the plan order as derived from
                the mapped components only.
              </p>
            )}
            {draft && (
              <div className="btn-row">
                <button
                  type="button"
                  className="approve"
                  disabled={busy}
                  onClick={() => void act(() => decidePlan(projectId, selected.id, "approve"), "Approve failed")}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="danger"
                  disabled={busy}
                  onClick={() => void act(() => decidePlan(projectId, selected.id, "reject"), "Reject failed")}
                >
                  Reject
                </button>
              </div>
            )}
            {!draft && <p className="hint">Reviewed plans are read-only. Rebuild to create a new version.</p>}
          </div>

          {selected.previous_manual_edits.length > 0 && (
            <AdvancedDetails
              summary={`${selected.previous_manual_edits.length} manual dependency edit(s) of version ${selected.previous_version} were not carried over.`}
            >
              <div className="card" role="note">
                <h3>Manual edits of version {selected.previous_version} (not carried over)</h3>
                <p className="sub">
                  A rebuild never copies manual dependency edits. Re-apply any that still matter.
                </p>
                <ul aria-label="Previous manual edits">
                  {selected.previous_manual_edits.map((e, i) => (
                    <li key={i}>
                      {e.action === "add" ? "Added" : "Removed"} {e.task_key} → {e.depends_on_key}:{" "}
                      {e.reason} ({e.author})
                    </li>
                  ))}
                </ul>
              </div>
            </AdvancedDetails>
          )}

          {selected.unattached_questions.length > 0 && (
            <div className="card">
              <h3>Open questions not tied to a task</h3>
              <ul aria-label="Unattached questions">
                {selected.unattached_questions.map((q, i) => (
                  <li key={i}>{q}</li>
                ))}
              </ul>
            </div>
          )}

          {selected.not_for_client.length > 0 && (
            <div className="card">
              <h3>Not for the client</h3>
              <p className="sub">
                Questions about the proposal itself, not about the project. They block no task.
              </p>
              <ul aria-label="Not for the client">
                {selected.not_for_client.map((q, i) => (
                  <li key={i}>{q}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="btn-row">
            <button
              type="button"
              onClick={() => setOpenSections(allOpen ? new Set() : new Set(sectionKeys))}
            >
              {allOpen ? "Collapse all" : "Expand all"}
            </button>
          </div>
          <ol className="stack" aria-label="Plan tasks" key={tick}>
            {selected.tasks.map((t) => (
              <TaskCard
                key={t.id}
                task={t}
                focus={focus && focus.taskKey === t.key ? focus : null}
                titles={titles}
                allTasks={selected.tasks}
                editable={!!draft}
                editing={editingId === t.id}
                onToggleEditor={(o) => setEditingId(o ? t.id : null)}
                fields={fields}
                open={openSections}
                onToggleSection={(k, o) =>
                  setOpenSections((cur) => {
                    if (cur.has(k) === o) return cur;
                    const next = new Set(cur);
                    if (o) next.add(k);
                    else next.delete(k);
                    return next;
                  })
                }
                onEdit={edit}
                approved={selected.status === "approved"}
              >
                {(tab, reportLatest, showTab) => (
                  <PatchPanel
                    projectId={projectId}
                    planId={selected.id}
                    task={t}
                    approved={selected.status === "approved"}
                    tab={tab}
                    onLatestPatch={reportLatest}
                    onShowTab={showTab}
                    onChanged={() => void refreshPlan()}
                  />
                )}
              </TaskCard>
            ))}
          </ol>
          {selected.status === "approved" && (
            <div className="card">
              <h3>Workspace export</h3>
              <p className="sub">
                Writes accepted files to the configured workspace folder. Nothing is executed.
              </p>
              <button type="button" disabled={busy} onClick={() => void doExport(false)}>
                Export workspace
              </button>
              {foreign && (
                <div role="alert">
                  <p>{foreign}</p>
                  <button type="button" onClick={() => void doExport(true)}>
                    Confirm overwrite
                  </button>
                </div>
              )}
              {exportMsg && <p role="status">{exportMsg}</p>}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
