import { Button, ProblemNotice } from "@matter/ui";
import type { QuarkSourceView } from "../sdk/desktop.ts";
import type { Problem } from "../sdk/errors.ts";

/** What the person's message to Matter's agent says of a failure they hand it:
 * the plain line they read, and the ask. The agent reads the rest itself. */
export const fixRequest = (what: string) =>
  `${what.replace(/[.\s]+$/, "")}. Can you find out why and fix it?`;

/** Only a folder is the person's to bring up to date; a Git quark needs its maker. */
/** Failures nothing on this computer fixes: Matter's marketplace refusing a
 * listing or a download, or one waiting on a newer Matter. */
const NOBODY_FIXES: ReadonlySet<string> = new Set([
  "QUARK_ARCHIVE_MISMATCH",
  "MARKETPLACE_UNTRUSTED",
  "MARKETPLACE_KEY_NOT_SET",
  "MARKETPLACE_NEEDS_NEWER_MATTER",
  "MARKETPLACE_LISTING_OLDER",
  "MARKETPLACE_UNLISTED",
]);

export const canAskToFix = (problem: Problem, source?: Pick<QuarkSourceView, "kind">) =>
  !(problem.code !== undefined && NOBODY_FIXES.has(problem.code)) &&
  (problem.code !== "QUARK_NEEDS_UPDATE" || source?.kind === "folder");

/** A failure as the person reads it: its plain line and what guides the next
 * step. What the tools said (`report`) never shows: it is for agents, and
 * `onAskToFix`, when given, hands a failure the agent can fix to them. */
export function QuarkProblem({
  problem,
  className,
  onAskToFix,
  source,
}: {
  problem: Problem;
  className?: string;
  onAskToFix?: () => void;
  source?: Pick<QuarkSourceView, "kind">;
}) {
  const ask = canAskToFix(problem, source) ? onAskToFix : undefined;
  if (!ask) return <ProblemNotice problem={problem} {...(className ? { className } : {})} />;
  return (
    <div className={["quark-problem", className].filter(Boolean).join(" ")} role="alert">
      <ProblemNotice problem={problem} />
      <Button size="sm" onClick={ask}>
        Ask Matter to fix it
      </Button>
    </div>
  );
}
