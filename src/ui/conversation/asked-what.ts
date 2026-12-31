// Adapted from T3 Code (MIT, © T3 Tools Inc.): apps/web/src/components/chat/TimelinePendingApprovalRow.tsx

import { TOOL_KIND_TITLES } from "../../sdk/agent-tool-kinds.ts";
import { editPatches } from "./edit-patches.ts";
import { fileTargets } from "./target-path.ts";
import { type QuarkTools, servedTool, stepOf } from "./tool-steps.ts";
import type { ConversationApproval as Approval, ConversationTool as ToolEntry } from "./types.ts";

type Kind = NonNullable<ToolEntry["toolKind"]>;

/** What an approval asks, as the panel says it: the kind of thing in a
 * person's words, then the exact thing. */
export interface AskedWhat {
  title: string;
  /** The conversation's folder it reaches outside of: its name, said after
   * the title, and where it is. */
  outside?: { name: string; path: string };
  /** The exact thing, in the code face: the command, the paths, where. */
  exact?: string;
  /** The exact thing by its name, where it has one: a tool's title. */
  named?: string;
  /** Whose tool and which, said quietly beside the title where the title is
   * the call's own line, as its quark described it ("Projects · Edit a
   * project"). */
  aside?: string;
  /** The name Matter serves its tool under, for a call of Matter's endpoint. */
  tool?: string;
}

const count = (one: string, many: (count: number) => string) => (n: number) =>
  n > 1 ? many(n) : one;

/** The engines' kinds of call, as what is asked. */
const KIND_ASKS: Partial<Record<Kind, (count: number) => string>> = {
  read: count(TOOL_KIND_TITLES.read, (n) => `Read ${n} files`),
  edit: count(TOOL_KIND_TITLES.edit, (n) => `Edit ${n} files`),
  delete: count(TOOL_KIND_TITLES.delete, (n) => `Delete ${n} files`),
  move: count(TOOL_KIND_TITLES.move, (n) => `Move ${n} files`),
};

/** What a call that reaches outside the folder does there, by its kind. */
const OUTSIDE_ASKS: Partial<Record<Kind, string>> = {
  read: "Read outside",
  search: "Read outside",
  edit: "Change files outside",
  delete: "Change files outside",
  move: "Change files outside",
  execute: "Run a command outside",
};

/** The kinds whose exact thing is what the call took: a command, an address, a pattern. */
const TAKES_INPUT: ReadonlySet<Kind> = new Set(["execute", "fetch", "search"]);

const folderName = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .at(-1) || path;

/**
 * What `approval` asks, from its structured fields and those of the step it
 * is for (`step`, the call by its record, which carries what an engine's
 * request may not: a quark call's input, the paths a read names). Never from
 * the engine's words, which stand only where nothing structured says what
 * the call is.
 */
export function askedWhat(
  approval: Approval,
  step: ToolEntry | undefined,
  quarkTools?: QuarkTools,
  folder?: string,
): AskedWhat {
  const kind = step?.toolKind ?? approval.toolKind;
  const paths = fileTargets(
    [
      ...(approval.diffs ?? step?.diffs ?? []).map((diff) => diff.path),
      ...(step?.locations ?? []).map((location) => location.path),
      ...(kind === "edit"
        ? editPatches(approval.input ?? step?.input).map((patch) => patch.path)
        : []),
    ],
    folder,
  );
  if (approval.outside !== undefined)
    return {
      title: (kind && OUTSIDE_ASKS[kind]) ?? "Reach outside",
      outside: { name: folderName(approval.outside), path: approval.outside },
      ...exactly(approval.input ?? paths.join("\n")),
    };
  const mcp = approval.mcp ?? step?.mcp;
  if (mcp) {
    // The step carries the input a quark call names its operation by.
    const call = { title: approval.title, mcp, input: step?.input ?? approval.input };
    const { label, owner } = stepOf(call, quarkTools);
    const tool = servedTool(call);
    const whose =
      owner.kind === "quark" ? owner.quark : owner.kind === "server" ? owner.server : "Matter";
    // The quark's own line for the call, once it came, is what is asked; the
    // tool's names step back beside it.
    if (approval.described)
      return { title: approval.described, aside: `${whose} · ${label}`, ...(tool ? { tool } : {}) };
    return { title: `Use ${whose}`, named: label, ...(tool ? { tool } : {}) };
  }
  const asks = kind && (KIND_ASKS[kind] ?? (() => TOOL_KIND_TITLES[kind]));
  if (!asks) return { title: approval.title };
  if (kind && TAKES_INPUT.has(kind))
    return { title: asks(1), ...exactly(approval.input ?? step?.input) };
  if (paths.length) return { title: asks(paths.length), exact: paths.join("\n") };
  return { title: asks(1), ...(approval.title === asks(1) ? {} : { named: approval.title }) };
}

const lowerFirst = (words: string) => words.charAt(0).toLowerCase() + words.slice(1);

/** What `what` asks of the person as what their agent wants to do, under the
 * name of its conversation: "Asks to run a command", "Asks to edit upload.js".
 * With nothing structured to say it by, the engine's own words stand. */
export function asksTo(approval: Approval, what: AskedWhat): string {
  if (what.outside) return `Asks to ${lowerFirst(what.title)} ${what.outside.name}`;
  if (!approval.toolKind && !approval.mcp) return what.title;
  const file = what.exact && !what.exact.includes("\n") ? folderName(what.exact) : undefined;
  return `Asks to ${lowerFirst(file ? what.title.replace(/ a file$/, () => ` ${file}`) : what.title)}`;
}

const exactly = (text: string | undefined) => (text?.trim() ? { exact: text.trim() } : {});

type Option = Approval["options"][number];

/** An approval's options as the panel draws them: allowing once is its one
 * filled button and declining its quiet one, each the engine's first of its
 * kind; the extra choices keep the engine's order. */
export function optionRoles(options: readonly Option[]): {
  allow?: Option;
  decline?: Option;
  more: Option[];
} {
  const allow =
    options.find((option) => option.kind === "allow_once") ??
    options.find((option) => option.kind === "allow_always");
  const decline =
    options.find((option) => option.kind === "reject_once") ??
    options.find((option) => option.kind === "reject_always");
  return {
    ...(allow ? { allow } : {}),
    ...(decline ? { decline } : {}),
    more: options.filter((option) => option !== allow && option !== decline),
  };
}
