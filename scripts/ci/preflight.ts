// node scripts/ci/preflight.ts: verifies whether an earlier non-PR run of CI
// or Release on GITHUB_SHA already passed the whole check (including the final
// `Whole check` gate job, which only succeeds when every check job succeeded
// and the official quarks check actually ran). Imports nothing outside Node
// built-ins so Release's preflight installs no dependencies.
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface WorkflowRun {
  readonly id: number;
  readonly path: string;
  readonly head_sha: string;
  readonly event: string;
}

export interface WorkflowJob {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
}

export interface WorkflowJobsPage {
  readonly total_count: number;
  readonly jobs: readonly WorkflowJob[];
}

export interface PreflightDecision {
  readonly passed: boolean;
  readonly runId?: number;
  readonly reason: string;
}

const PREFIX_BY_WORKFLOW: Record<string, string> = {
  ".github/workflows/ci.yml": "check / ",
  ".github/workflows/release.yml": "whole / ",
};

/** Evaluates one workflow run's jobs for a release preflight: true only when
 * the run is a non-PR CI or Release run on `sha`, its job list is complete,
 * the final `Whole check` gate job and `Quarks` job are present and succeeded,
 * and every check job in that reusable workflow call succeeded. */
export function runPassedWholeCheck(
  run: WorkflowRun,
  jobsPage: WorkflowJobsPage | undefined,
  sha: string,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const prefix = PREFIX_BY_WORKFLOW[run.path];
  if (!prefix) return { ok: false, reason: `unrelated workflow ${run.path}` };
  if (run.head_sha !== sha) return { ok: false, reason: `run ${run.id} is for ${run.head_sha}` };
  if (run.event === "pull_request")
    return { ok: false, reason: `run ${run.id} is a pull_request run` };
  if (!jobsPage) return { ok: false, reason: `run ${run.id} jobs not available` };
  if (jobsPage.total_count !== jobsPage.jobs.length)
    return {
      ok: false,
      reason: `run ${run.id} job list truncated (${jobsPage.jobs.length}/${jobsPage.total_count})`,
    };
  const checkJobs = jobsPage.jobs.filter((job) => job.name.startsWith(prefix));
  if (checkJobs.length === 0) return { ok: false, reason: `run ${run.id} has no check jobs` };
  const gateName = `${prefix}Whole check`;
  const quarksName = `${prefix}Quarks`;
  const gate = checkJobs.find((job) => job.name === gateName);
  if (!gate) return { ok: false, reason: `run ${run.id} has no ${gateName} job` };
  if (gate.status !== "completed" || gate.conclusion !== "success")
    return {
      ok: false,
      reason: `run ${run.id} ${gateName} did not succeed (${gate.status}/${gate.conclusion ?? "none"})`,
    };
  const quarks = checkJobs.find((job) => job.name === quarksName);
  if (quarks?.status !== "completed" || quarks.conclusion !== "success")
    return {
      ok: false,
      reason: `run ${run.id} ${quarksName} did not succeed (${quarks ? `${quarks.status}/${quarks.conclusion ?? "none"}` : "missing"})`,
    };
  const notGreen = checkJobs.find(
    (job) => job.status !== "completed" || job.conclusion !== "success",
  );
  if (notGreen)
    return {
      ok: false,
      reason: `run ${run.id} job ${notGreen.name} did not succeed (${notGreen.status}/${notGreen.conclusion ?? "none"})`,
    };
  return { ok: true };
}

/** Picks the first eligible non-PR CI or Release run on `sha` that passed the
 * whole check. Keeps reuse of an earlier Release run whose `whole` check passed
 * even if a later `Package` or `Publish` job failed. */
export function wholeCheckPassed(
  runs: readonly WorkflowRun[],
  jobsByRun: ReadonlyMap<number, WorkflowJobsPage>,
  sha: string,
): PreflightDecision {
  const reasons: string[] = [];
  for (const run of runs) {
    if (!Object.hasOwn(PREFIX_BY_WORKFLOW, run.path)) continue;
    const verdict = runPassedWholeCheck(run, jobsByRun.get(run.id), sha);
    if (verdict.ok) {
      return {
        passed: true,
        runId: run.id,
        reason: `verified by ${run.path} run ${run.id}`,
      };
    }
    reasons.push(verdict.reason);
  }
  return {
    passed: false,
    reason: reasons.length > 0 ? reasons.join("; ") : `no CI or Release run found for ${sha}`,
  };
}

async function githubJson<T>(url: string, token: string): Promise<T> {
  const response = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok)
    throw new Error(`GitHub API ${response.status} for ${url}: ${await response.text()}`);
  return (await response.json()) as T;
}

async function main() {
  const apiUrl = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = process.env.GITHUB_SHA;
  const token = process.env.GH_TOKEN;
  if (!repo || !sha || !token)
    throw new Error("GITHUB_REPOSITORY, GITHUB_SHA, and GH_TOKEN must be set");

  const currentRunId = process.env.GITHUB_RUN_ID ? Number(process.env.GITHUB_RUN_ID) : undefined;
  const runsPage = await githubJson<{ workflow_runs: WorkflowRun[] }>(
    `${apiUrl}/repos/${repo}/actions/runs?head_sha=${sha}&per_page=20`,
    token,
  );
  const candidates = runsPage.workflow_runs.filter(
    (run) =>
      run.id !== currentRunId &&
      Object.hasOwn(PREFIX_BY_WORKFLOW, run.path) &&
      run.head_sha === sha &&
      run.event !== "pull_request",
  );
  const jobsByRun = new Map<number, WorkflowJobsPage>();
  for (const run of candidates) {
    const page = await githubJson<WorkflowJobsPage>(
      `${apiUrl}/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`,
      token,
    );
    jobsByRun.set(run.id, page);
  }
  const decision = wholeCheckPassed(candidates, jobsByRun, sha);
  console.log(`Whole check verified: ${decision.passed} (${decision.reason})`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `checked=${decision.passed}\n`);
}

const isEntry =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntry) await main();
