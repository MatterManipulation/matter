const assert = require("node:assert/strict");
const { test } = require("node:test");
const {
  COMMENT_MARKER,
  parseReport,
  renderComment,
  renderSummary,
} = require("./remote-transfer-report.cjs");

test("parseReport accepts valid allowlisted metrics and drops unknown or invalid entries", () => {
  const parsed = parseReport({
    version: 1,
    metrics: {
      handshakeHttpRequests: { value: 1, budget: 1, unit: "count" },
      stateReplyWireBytes: { value: 2822, budget: 4608, unit: "bytes" },
      evilInjection: { value: 1, budget: 1, unit: "<script>alert(1)</script>" },
      singlePushWireBytes: { value: -5, budget: 4608, unit: "bytes" },
      handshakeWireBytes: { value: Number.NaN, budget: 2048, unit: "bytes" },
    },
  });
  assert.deepEqual(parsed, {
    version: 1,
    metrics: {
      handshakeHttpRequests: { value: 1, budget: 1, unit: "count" },
      stateReplyWireBytes: { value: 2822, budget: 4608, unit: "bytes" },
    },
  });
  assert.equal(parseReport({ version: 2, metrics: {} }), null);
  assert.equal(parseReport(null), null);
});

test("renderComment formats baseline diff, deltas, and pass/fail status", () => {
  const prReport = parseReport({
    version: 1,
    metrics: {
      handshakeHttpRequests: { value: 1, budget: 1 },
      stateReplyWireBytes: { value: 2822, budget: 4608 },
      singlePushWireBytes: { value: 5120, budget: 4608 },
    },
  });
  const baselineReport = parseReport({
    version: 1,
    metrics: {
      handshakeHttpRequests: { value: 2, budget: 1 },
      stateReplyWireBytes: { value: 56097, budget: 4608 },
      singlePushWireBytes: { value: 2439, budget: 4608 },
    },
  });

  const body = renderComment({
    prReport,
    baselineReport,
    prSha: "abcdef1234567890",
    prRunId: "999",
    baselineSha: "1234567890abcdef",
    baselineMatchesBase: true,
    repoFullName: "MatterManipulation/matter",
  });

  assert.ok(body.startsWith(COMMENT_MARKER));
  assert.ok(body.includes("Remote Transfer Budget — FAIL (1 over budget)"));
  assert.ok(body.includes("| Handshake HTTP RTTs | 2 | **1** | -1 (-50.0%) | ≤ 1 | PASS |"));
  assert.ok(body.includes("`matter.state` TCP wire"));
  assert.ok(body.includes("-95.0%"));
  assert.ok(
    body.includes(
      "| Single `matter.subscribe` TCP wire | 2.4 KiB | **5.0 KiB** | +2.6 KiB (+109.9%) | ≤ 4.5 KiB | FAIL |",
    ),
  );
  assert.ok(body.includes("Baseline: `main` (`1234567`)"));
  assert.ok(body.includes("https://github.com/MatterManipulation/matter/actions/runs/999"));
});

test("renderComment works cleanly before main has a baseline artifact", () => {
  const prReport = parseReport({
    version: 1,
    metrics: {
      handshakeHttpRequests: { value: 1, budget: 1 },
      stateReplyWireBytes: { value: 2822, budget: 4608 },
    },
  });
  const body = renderComment({
    prReport,
    baselineReport: null,
    prSha: "abcdef1234567890",
    prRunId: "1001",
    baselineSha: "",
    baselineMatchesBase: false,
    repoFullName: "MatterManipulation/matter",
  });
  assert.ok(body.includes("Remote Transfer Budget — PASS"));
  assert.ok(body.includes("| Handshake HTTP RTTs | — | **1** | — | ≤ 1 | PASS |"));
  assert.ok(body.includes("Baseline: none on `main` yet"));
});

test("renderSummary produces a standalone pass/fail markdown table for step summaries", () => {
  const report = parseReport({
    version: 1,
    metrics: {
      handshakeHttpRequests: { value: 1, budget: 1 },
      coldConversationReplyBytes: { value: 14028, budget: 32768 },
    },
  });
  const summary = renderSummary(report);
  assert.ok(summary.includes("Remote Transfer Budget — PASS"));
  assert.ok(
    summary.includes("| Cold conversation reply CBOR | **13.7 KiB** | ≤ 32.0 KiB | PASS |"),
  );
});
