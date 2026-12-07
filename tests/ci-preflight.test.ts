import { expect, test } from "vitest";
import {
  runPassedWholeCheck,
  type WorkflowJob,
  type WorkflowJobsPage,
  type WorkflowRun,
  wholeCheckPassed,
} from "../scripts/ci/preflight.ts";

const SHA = "7305a3be50000000000000000000000000000000";

const CHECK_JOB_NAMES = [
  "Linux",
  "Linux (matter 1/3)",
  "Linux (matter 2/3)",
  "Linux (matter 3/3)",
  "Linux (builds 1/3)",
  "Linux (builds 2/3)",
  "Linux (builds 3/3)",
  "Linux (electron)",
  "macOS",
  "macOS (matter 2/2)",
  "Windows",
  "Quarks 1/5",
  "Quarks 2/5",
  "Quarks 3/5",
  "Quarks 4/5",
  "Quarks 5/5",
  "Whole check",
] as const;

function greenJobs(
  prefix: string,
  overrides: Record<string, Partial<WorkflowJob>> = {},
): WorkflowJobsPage {
  const jobs: WorkflowJob[] = CHECK_JOB_NAMES.map((name) => ({
    name: `${prefix}${name}`,
    status: "completed",
    conclusion: "success",
    ...overrides[name],
  }));
  return { total_count: jobs.length, jobs };
}

test("refuses a run that only has one green check job (no Whole check gate)", () => {
  const run: WorkflowRun = {
    id: 101,
    path: ".github/workflows/release.yml",
    head_sha: SHA,
    event: "workflow_dispatch",
  };
  const page: WorkflowJobsPage = {
    total_count: 2,
    jobs: [
      { name: "Preflight", status: "completed", conclusion: "success" },
      { name: "whole / Linux", status: "completed", conclusion: "success" },
    ],
  };

  expect(runPassedWholeCheck(run, page, SHA).ok).toBe(false);
  expect(wholeCheckPassed([run], new Map([[run.id, page]]), SHA)).toMatchObject({
    passed: false,
  });
});

test("refuses a run with a cancelled check job among green jobs", () => {
  const run: WorkflowRun = {
    id: 102,
    path: ".github/workflows/ci.yml",
    head_sha: SHA,
    event: "push",
  };
  const page = greenJobs("check / ", {
    Windows: { status: "completed", conclusion: "cancelled" },
    "Whole check": { status: "completed", conclusion: "failure" },
  });

  const decision = wholeCheckPassed([run], new Map([[run.id, page]]), SHA);
  expect(decision.passed).toBe(false);

  // Even if Whole check were somehow marked success, any cancelled check job still refuses.
  const forgedGate = greenJobs("check / ", {
    Windows: { status: "completed", conclusion: "cancelled" },
  });
  expect(runPassedWholeCheck(run, forgedGate, SHA).ok).toBe(false);
});

test("accepts a non-PR CI run where every check job and Whole check succeeded", () => {
  const run: WorkflowRun = {
    id: 103,
    path: ".github/workflows/ci.yml",
    head_sha: SHA,
    event: "push",
  };
  const page = greenJobs("check / ");

  expect(wholeCheckPassed([run], new Map([[run.id, page]]), SHA)).toEqual({
    passed: true,
    runId: 103,
    reason: "verified by .github/workflows/ci.yml run 103",
  });
});

test("keeps reuse of an earlier Release run whose whole check passed when Package later failed", () => {
  const run: WorkflowRun = {
    id: 104,
    path: ".github/workflows/release.yml",
    head_sha: SHA,
    event: "workflow_dispatch",
  };
  const whole = greenJobs("whole / ");
  const page: WorkflowJobsPage = {
    total_count: whole.jobs.length + 4,
    jobs: [
      { name: "Preflight", status: "completed", conclusion: "success" },
      ...whole.jobs,
      { name: "Package linux-x64", status: "completed", conclusion: "success" },
      { name: "Package darwin-arm64", status: "completed", conclusion: "failure" },
      { name: "Package android", status: "completed", conclusion: "skipped" },
    ],
  };

  expect(wholeCheckPassed([run], new Map([[run.id, page]]), SHA)).toEqual({
    passed: true,
    runId: 104,
    reason: "verified by .github/workflows/release.yml run 104",
  });
});

test("refuses a CI run whose Whole check or a group of Quarks skipped, or that has no Quarks", () => {
  const run: WorkflowRun = {
    id: 105,
    path: ".github/workflows/ci.yml",
    head_sha: SHA,
    event: "push",
  };
  const page = greenJobs("check / ", {
    "Whole check": { status: "completed", conclusion: "skipped" },
  });

  expect(wholeCheckPassed([run], new Map([[run.id, page]]), SHA)).toMatchObject({
    passed: false,
  });

  const groupSkipped = greenJobs("check / ", {
    "Quarks 2/5": { status: "completed", conclusion: "skipped" },
  });
  expect(runPassedWholeCheck(run, groupSkipped, SHA).ok).toBe(false);

  const green = greenJobs("check / ");
  const jobs = green.jobs.filter((job) => !job.name.startsWith("check / Quarks"));
  const noQuarks: WorkflowJobsPage = { total_count: jobs.length, jobs };
  expect(runPassedWholeCheck(run, noQuarks, SHA)).toMatchObject({
    ok: false,
    reason: "run 105 has no check / Quarks jobs",
  });
});

test("refuses pull_request runs and truncated job responses", () => {
  const prRun: WorkflowRun = {
    id: 106,
    path: ".github/workflows/ci.yml",
    head_sha: SHA,
    event: "pull_request",
  };
  const page = greenJobs("check / ");
  expect(runPassedWholeCheck(prRun, page, SHA).ok).toBe(false);

  const pushRun: WorkflowRun = {
    id: 107,
    path: ".github/workflows/ci.yml",
    head_sha: SHA,
    event: "push",
  };
  const truncated: WorkflowJobsPage = {
    total_count: page.jobs.length + 5,
    jobs: page.jobs,
  };
  expect(runPassedWholeCheck(pushRun, truncated, SHA).ok).toBe(false);
});

test("refuses a run whose macOS and Windows ran only their short checks, whatever its event", () => {
  const run: WorkflowRun = {
    id: 108,
    path: ".github/workflows/ci.yml",
    head_sha: SHA,
    event: "push",
  };
  const jobs = greenJobs("check / ").jobs.map((job) =>
    job.name === "check / macOS" || job.name === "check / Windows"
      ? { ...job, name: `${job.name} (short)` }
      : job,
  );
  expect(runPassedWholeCheck(run, { total_count: jobs.length, jobs }, SHA)).toEqual({
    ok: false,
    reason: "run 108 has no check / macOS job",
  });
});
