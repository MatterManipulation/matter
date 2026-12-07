const fs = require("node:fs");
const path = require("node:path");

const ARTIFACT_NAME = "remote-transfer-report";
const REPORT_FILE = "remote-transfer-report.json";
const COMMENT_MARKER = "<!-- matter-remote-transfer-report -->";

/** Hardcoded metric allowlist so untrusted PR artifacts can never inject arbitrary text. */
const METRIC_SPECS = [
  { key: "handshakeHttpRequests", label: "Handshake HTTP RTTs", unit: "count" },
  { key: "handshakeWireBytes", label: "Handshake TCP wire", unit: "bytes" },
  { key: "connectSnapshotWireBytes", label: "Connect snapshot TCP wire", unit: "bytes" },
  { key: "stateReplyWireBytes", label: "`matter.state` TCP wire", unit: "bytes" },
  { key: "stateReplyDecodedBytes", label: "`matter.state` decoded CBOR", unit: "bytes" },
  { key: "singlePushWireBytes", label: "Single `matter.subscribe` TCP wire", unit: "bytes" },
  { key: "singlePushDecodedBytes", label: "Single `matter.subscribe` decoded CBOR", unit: "bytes" },
  { key: "coldConversationReplyBytes", label: "Cold conversation reply CBOR", unit: "bytes" },
  { key: "idleResumeReplyBytes", label: "Idle resume reply CBOR", unit: "bytes" },
];

const METRIC_SPEC_BY_KEY = new Map(METRIC_SPECS.map((spec) => [spec.key, spec]));

function formatBytes(value) {
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(2)} MiB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${Math.round(value)} B`;
}

function formatValue(value, unit) {
  return unit === "bytes" ? formatBytes(value) : String(Math.round(value));
}

function formatDelta(current, baseline, unit) {
  if (baseline === undefined) return "—";
  const diff = current - baseline;
  if (diff === 0) return "0";
  const sign = diff > 0 ? "+" : "-";
  const absFormatted = formatValue(Math.abs(diff), unit);
  if (baseline === 0) return `${sign}${absFormatted}`;
  const pct = ((diff / baseline) * 100).toFixed(1);
  return `${sign}${absFormatted} (${diff > 0 ? "+" : ""}${pct}%)`;
}

/** Parses and strictly validates a report JSON object against `METRIC_SPECS`. */
function parseReport(raw) {
  if (!raw || typeof raw !== "object" || raw.version !== 1) return null;
  if (!raw.metrics || typeof raw.metrics !== "object") return null;
  const metrics = {};
  let count = 0;
  for (const [key, spec] of METRIC_SPEC_BY_KEY) {
    const entry = raw.metrics[key];
    if (!entry || typeof entry !== "object") continue;
    if (typeof entry.value !== "number" || !Number.isFinite(entry.value) || entry.value < 0)
      continue;
    if (typeof entry.budget !== "number" || !Number.isFinite(entry.budget) || entry.budget < 0)
      continue;
    metrics[key] = { value: entry.value, budget: entry.budget, unit: spec.unit };
    count += 1;
  }
  return count > 0 ? { version: 1, metrics } : null;
}

function readReportDir(dir) {
  if (!dir) return null;
  const file = path.join(dir, REPORT_FILE);
  if (!fs.existsSync(file)) return null;
  try {
    return parseReport(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

/** Renders a compact standalone table for `$GITHUB_STEP_SUMMARY` inside CI. */
function renderSummary(report) {
  const rows = [];
  let overBudget = 0;
  for (const spec of METRIC_SPECS) {
    const current = report.metrics[spec.key];
    if (!current) continue;
    const ok = current.value <= current.budget;
    if (!ok) overBudget += 1;
    rows.push(
      `| ${spec.label} | **${formatValue(current.value, spec.unit)}** | ≤ ${formatValue(current.budget, spec.unit)} | ${ok ? "PASS" : "FAIL"} |`,
    );
  }
  const heading =
    overBudget === 0
      ? "### Remote Transfer Budget — PASS"
      : `### Remote Transfer Budget — FAIL (${overBudget} over budget)`;
  return [
    heading,
    "",
    "| Metric | Value | Budget | Status |",
    "|---|---:|---:|:---:|",
    ...rows,
  ].join("\n");
}

function renderComment({
  prReport,
  baselineReport,
  prSha,
  prRunId,
  baselineSha,
  baselineMatchesBase,
  repoFullName,
}) {
  const rows = [];
  let overBudget = 0;
  for (const spec of METRIC_SPECS) {
    const current = prReport.metrics[spec.key];
    if (!current) continue;
    const base = baselineReport?.metrics?.[spec.key];
    const ok = current.value <= current.budget;
    if (!ok) overBudget += 1;
    rows.push(
      `| ${spec.label} | ${base ? formatValue(base.value, spec.unit) : "—"} | **${formatValue(current.value, spec.unit)}** | ${formatDelta(current.value, base?.value, spec.unit)} | ≤ ${formatValue(current.budget, spec.unit)} | ${ok ? "PASS" : "FAIL"} |`,
    );
  }

  const shortPr = prSha ? prSha.slice(0, 7) : "unknown";
  const shortBase = baselineSha ? baselineSha.slice(0, 7) : "";
  const heading =
    overBudget === 0
      ? "### Remote Transfer Budget — PASS"
      : `### Remote Transfer Budget — FAIL (${overBudget} over budget)`;
  const baselineNote = baselineReport
    ? baselineMatchesBase
      ? `Baseline: \`main\` (\`${shortBase}\`)`
      : `Baseline: latest \`main\` run (\`${shortBase}\`)`
    : "Baseline: none on `main` yet (will compare automatically after `main` runs)";
  const runLink =
    repoFullName && prRunId
      ? `[CI run](https://github.com/${repoFullName}/actions/runs/${prRunId})`
      : "";

  return [
    COMMENT_MARKER,
    heading,
    "",
    "| Metric | `main` | PR | Delta | Budget | Status |",
    "|---|---:|---:|---:|---:|:---:|",
    ...rows,
    "",
    `<sub>Commit \`${shortPr}\` · ${baselineNote}${runLink ? ` · ${runLink}` : ""}</sub>`,
  ].join("\n");
}

async function hasReportArtifact(github, owner, repo, runId) {
  const { data } = await github.rest.actions.listWorkflowRunArtifacts({
    owner,
    repo,
    run_id: runId,
    per_page: 100,
  });
  return data.artifacts.some((artifact) => artifact.name === ARTIFACT_NAME && !artifact.expired);
}

async function findPullRequest(github, owner, repo, workflowRun) {
  const listed = workflowRun.pull_requests?.[0];
  if (listed?.number) {
    const { data } = await github.rest.pulls.get({ owner, repo, pull_number: listed.number });
    return data;
  }
  const headRepo = workflowRun.head_repository?.full_name;
  const pulls = await github.paginate(github.rest.pulls.list, {
    owner,
    repo,
    state: "open",
    per_page: 100,
  });
  return (
    pulls.find(
      (pr) =>
        pr.head?.sha === workflowRun.head_sha &&
        (!headRepo || pr.head?.repo?.full_name === headRepo),
    ) ?? null
  );
}

async function findBaselineRun(github, owner, repo, workflowId, baseSha) {
  const { data } = await github.rest.actions.listWorkflowRuns({
    owner,
    repo,
    workflow_id: workflowId,
    branch: "main",
    event: "push",
    status: "completed",
    per_page: 25,
  });
  const runs = data.workflow_runs ?? [];
  const exact = runs.find((run) => run.head_sha === baseSha);
  if (exact && (await hasReportArtifact(github, owner, repo, exact.id))) {
    return { runId: exact.id, sha: exact.head_sha, matchesBase: true };
  }
  for (const run of runs) {
    if (await hasReportArtifact(github, owner, repo, run.id)) {
      return { runId: run.id, sha: run.head_sha, matchesBase: run.head_sha === baseSha };
    }
  }
  return null;
}

async function resolve({ github, context, core }) {
  const workflowRun = context.payload.workflow_run;
  const { owner, repo } = context.repo;
  if (workflowRun?.event !== "pull_request") {
    core.setOutput("publish", "false");
    return;
  }
  const pr = await findPullRequest(github, owner, repo, workflowRun);
  if (!pr) {
    core.info("No matching pull request found for workflow run.");
    core.setOutput("publish", "false");
    return;
  }
  const prHasArtifact = await hasReportArtifact(github, owner, repo, workflowRun.id);
  if (!prHasArtifact) {
    core.info(`No ${ARTIFACT_NAME} artifact found on run ${workflowRun.id}.`);
    core.setOutput("publish", "false");
    return;
  }
  const baseline = await findBaselineRun(
    github,
    owner,
    repo,
    workflowRun.workflow_id,
    pr.base?.sha ?? "",
  );
  core.setOutput("publish", "true");
  core.setOutput("pull_number", String(pr.number));
  core.setOutput("pr_sha", String(workflowRun.head_sha ?? ""));
  core.setOutput("pr_run_id", String(workflowRun.id));
  core.setOutput("pr_conclusion", String(workflowRun.conclusion ?? ""));
  core.setOutput("pr_artifact", "true");
  core.setOutput("baseline_artifact", baseline ? "true" : "false");
  core.setOutput("baseline_run_id", baseline ? String(baseline.runId) : "");
  core.setOutput("baseline_sha", baseline ? String(baseline.sha) : "");
  core.setOutput("baseline_matches_base", baseline?.matchesBase ? "true" : "false");
}

async function publish({ github, context, core }) {
  const { owner, repo } = context.repo;
  const pullNumber = Number(process.env.PR_NUMBER);
  if (!Number.isInteger(pullNumber) || pullNumber <= 0) {
    core.info("Missing valid PR_NUMBER; skipping comment.");
    return;
  }
  const prReport = readReportDir(process.env.PR_RESULT_DIR);
  if (!prReport) {
    core.info("PR remote transfer report missing or invalid; skipping comment.");
    return;
  }
  const baselineReport = readReportDir(process.env.BASELINE_RESULT_DIR);
  const body = renderComment({
    prReport,
    baselineReport,
    prSha: process.env.PR_SHA ?? "",
    prRunId: process.env.PR_RUN_ID ?? "",
    baselineSha: process.env.BASELINE_SHA ?? "",
    baselineMatchesBase: process.env.BASELINE_MATCHES_BASE === "true",
    repoFullName: `${owner}/${repo}`,
  });

  const comments = await github.paginate(github.rest.issues.listComments, {
    owner,
    repo,
    issue_number: pullNumber,
    per_page: 100,
  });
  const existing = comments.find(
    (comment) => typeof comment.body === "string" && comment.body.includes(COMMENT_MARKER),
  );
  if (existing) {
    await github.rest.issues.updateComment({ owner, repo, comment_id: existing.id, body });
  } else {
    await github.rest.issues.createComment({ owner, repo, issue_number: pullNumber, body });
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${body}\n`);
  }
}

module.exports = {
  ARTIFACT_NAME,
  COMMENT_MARKER,
  METRIC_SPECS,
  parseReport,
  renderSummary,
  renderComment,
  resolve,
  publish,
};
