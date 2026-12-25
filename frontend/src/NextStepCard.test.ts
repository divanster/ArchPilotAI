import { describe, expect, it } from "vitest";
import { deriveNextStep, type NextStepState } from "./NextStepCard";

const done: NextStepState = {
  requirements: { total: 4, confirmed: 4 },
  architecture: { drafts: 0, approved: 1 },
  plan: { drafts: 0, approved: 1 },
  planId: "pl1",
  running: null,
  proposedPatch: null,
  changeToReview: false,
  openTask: null,
  acceptedPatches: 0,
  repositoryConnected: true,
};

const PATCH = { taskKey: "T-001", version: 2, patchId: "pa1" };
const RUN = { taskKey: "T-001", runId: "r1", stepKey: "S-01", ciApprovalPending: false };

const derive = (over: Partial<NextStepState>) => deriveNextStep({ ...done, ...over });
const step = (over: Partial<NextStepState>) => derive(over).id;

describe("deriveNextStep", () => {
  it("covers each state in priority order, one blocker at a time", () => {
    expect(step({ requirements: { total: 3, confirmed: 0 } })).toBe("confirm-requirements");
    expect(step({ architecture: { drafts: 1, approved: 0 } })).toBe("approve-architecture");
    expect(step({ plan: { drafts: 1, approved: 0 } })).toBe("approve-plan");
    expect(step({ running: { ...RUN, ciApprovalPending: true }, proposedPatch: PATCH })).toBe(
      "approve-ci-branch",
    );
    expect(step({ running: RUN, proposedPatch: PATCH })).toBe("step-running");
    expect(step({ proposedPatch: PATCH, changeToReview: true })).toBe("review-patch");
    expect(step({ changeToReview: true })).toBe("review-change");
    expect(step({ openTask: { key: "T-001", checklist: "none" } })).toBe("propose-checklist");
    expect(step({ openTask: { key: "T-001", checklist: "proposed" } })).toBe("approve-checklist");
    expect(step({ openTask: { key: "T-001", checklist: "approved", nextStep: "S-01" } })).toBe(
      "run-next-step",
    );
    expect(step({ acceptedPatches: 2 })).toBe("push-pr");
    expect(step({})).toBe("done");
  });

  it("names the patch, the task and the step in the card", () => {
    expect(derive({ proposedPatch: PATCH }).title).toBe("Patch v2 of T-001 waits for your decision");
    expect(derive({ openTask: { key: "T-002", checklist: "proposed" } }).title).toBe(
      "Approve the checklist of T-002",
    );
    expect(derive({ running: RUN }).title).toBe("S-01 is running");
    expect(derive({ running: { ...RUN, ciApprovalPending: true } }).title).toBe(
      "S-01 waits for your CI branch approval",
    );
    const next = derive({ openTask: { key: "T-001", checklist: "approved", nextStep: "S-000" } });
    expect([next.title, next.action]).toEqual(["Run next step (S-000)", "Run next step (S-000)"]);
    const resume = derive({
      openTask: { key: "T-001", checklist: "approved", nextStep: "S-01", resumable: true },
    });
    expect(resume.action).toBe("Resume S-01");
  });

  it("asks to connect a repository before pushing", () => {
    expect(derive({ acceptedPatches: 1, repositoryConnected: false }).page).toBe("repository");
  });
});
