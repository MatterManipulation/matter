import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";

import {
  isCodedFailure,
  type MatterFailure,
  matterFailure,
  matterFailureOf,
} from "./coded-error.ts";

import { isIpcFailure } from "./ipc-failure.ts";

/** The call ended through its signal. */
export const ABORTED = "ABORTED";

/** What work that was only interrupted answers, at every edge it crosses (a
 * quark's process to main, main to a window): its outcome is unknown. */
export const INTERRUPTED = {
  code: ABORTED,
  message: "It was stopped.",
  guidance: "Check its outcome before retrying.",
  // A call cut under way may have run (`mayHaveRun`), as the page reads it.
  detail: { mayHaveRun: true },
} as const;

const leafHook: SchemaIssue.LeafHook = (issue) => {
  if (issue._tag === "MissingKey")
    return typeof issue.annotations?.messageMissingKey === "string"
      ? issue.annotations.messageMissingKey
      : "is missing";
  if (issue._tag === "UnexpectedKey") return "isn't a known field";
  return SchemaIssue.defaultLeafHook(issue);
};

/** A text's length as a person counts it: Effect says "code points". */
const checkHook: SchemaIssue.CheckHook = (issue) => {
  const own = SchemaIssue.defaultCheckHook(issue);
  if (own !== undefined) return own;
  const { minCodePoints: least, maxCodePoints: most } = (issue.filter.annotations
    ?.arbitraryConstraint ?? {}) as { minCodePoints?: number; maxCodePoints?: number };
  const characters = (count: number) => `${count} character${count === 1 ? "" : "s"}`;
  if (least !== undefined && most !== undefined) return `Expected ${least} to ${characters(most)}`;
  if (least !== undefined) return `Expected at least ${characters(least)}`;
  if (most !== undefined) return `Expected at most ${characters(most)}`;
  return undefined;
};

const format = SchemaIssue.makeFormatterStandardSchemaV1({ leafHook, checkHook });

interface Line {
  path: readonly PropertyKey[];
  message: string;
  /** It is a field the value names that its shape doesn't have. */
  unknown: boolean;
}

/** How far a value is from a shape: the fields it names that the shape
 * doesn't have, then everything else wrong with it. */
const far = (said: readonly Line[]): [number, number] => [
  said.filter(({ unknown }) => unknown).length,
  said.length,
];

/** An issue's problems, each at its place. A value that fits none of several
 * shapes says the problems of the shape it is nearest (`far`): every shape's
 * together read as a list of fields to add and remove at once. */
function lines(issue: SchemaIssue.Issue, path: readonly PropertyKey[]): Line[] {
  switch (issue._tag) {
    case "Pointer":
      return lines(issue.issue, [...path, ...issue.path]);
    case "Encoding":
      return lines(issue.issue, path);
    case "Composite":
      return issue.issues.flatMap((each) => lines(each, path));
    case "AnyOf":
      if (issue.issues.length)
        return issue.issues
          .map((shape) => lines(shape, path))
          .reduce((nearest, shape) => {
            const [unknown, all] = far(shape);
            const [least, fewest] = far(nearest);
            return unknown < least || (unknown === least && all < fewest) ? shape : nearest;
          });
  }
  const unknown = issue._tag === "UnexpectedKey";
  return format(issue).issues.map((each) => ({
    path: [
      ...path,
      ...(each.path ?? []).map((part) => (typeof part === "object" ? part.key : part)),
    ],
    message: each.message,
    unknown,
  }));
}

/** What a value that failed its schema got wrong, as one line a person or an
 * agent acts on: each problem at its field, the fields the format doesn't
 * have last. The one place a schema's failure becomes words. */
export function issuesText(error: Schema.SchemaError): string {
  const said = lines(error.issue, []);
  return [...said.filter(({ unknown }) => !unknown), ...said.filter(({ unknown }) => unknown)]
    .map(({ path, message }) =>
      path.length ? `${path.map(String).join(".")}: ${message}` : message,
    )
    .join("; ");
}

export type Problem = typeof import("./problems-schema.ts").problemSchema.Type;

const reportOf = (detail: unknown) =>
  detail && typeof detail === "object" && "report" in detail ? detail.report : undefined;

export function problemOf(error: unknown): Problem {
  // A request main refused, as the window's bridge rejects with it.
  if (isIpcFailure(error)) {
    const { code, message, guidance } = error;
    return { ...(code ? { code } : {}), message, ...(guidance ? { guidance } : {}) };
  }
  if (isCodedFailure(error)) {
    const report = reportOf(error.detail);
    return {
      code: error.code,
      message: error.message,
      ...(error.guidance ? { guidance: error.guidance } : {}),
      ...(error.agentGuidance ? { agentGuidance: error.agentGuidance } : {}),
      ...(typeof report === "string" ? { report } : {}),
    };
  }
  if (error instanceof Error || typeof error === "string") return { message: problemText(error) };
  return wordsOf(error);
}

/** What a failure that is neither an `Error` nor coded says: its own words,
 * code and guidance where it has them as strings (a plain object, as a
 * stand-in client in a quark's test rejects with), else one plain sentence,
 * never a stringified object or "undefined". */
function wordsOf(failure: unknown): Problem {
  const { code, message, guidance } = (
    typeof failure === "object" && failure !== null ? failure : {}
  ) as { code?: unknown; message?: unknown; guidance?: unknown };
  if (typeof message !== "string" || !message) return { message: SAID_NOTHING };
  return {
    ...(typeof code === "string" ? { code } : {}),
    message,
    ...(typeof guidance === "string" ? { guidance } : {}),
  };
}

/** A failure's words when it brought none of its own. */
const SAID_NOTHING = "That didn't work.";

/** Everything a failure says, for Matter's log and agents and never a
 * screen: its code and words, the agent's next step and what the tools said. */
export function failureAccount(error: unknown): string {
  return problemAccount(problemOf(error));
}

/** `failureAccount` of a failure already read as a problem. */
export function problemAccount({
  code,
  message,
  guidance,
  agentGuidance,
  report,
}: Problem): string {
  const next = agentGuidance ?? guidance;
  return [code ? `${code}: ${message}` : message, next, report].filter(Boolean).join("\n");
}

/** A failure as one readable line: every problem a parse found, each at its
 * field, or the error's message. */
export function problemText(error: unknown): string {
  if (error && typeof error === "object" && "_tag" in error && error._tag === "SchemaError")
    return issuesText(error as Schema.SchemaError);
  return error instanceof Error ? error.message : String(error);
}

/** Input an agent gave a tool that doesn't fit what the tool declares:
 * which tool, what is wrong with it (`problem`), how to give it where the
 * tool says more than its schema does (`hint`), and the schema itself where
 * the agent may not have it. Only the schema is sent beside its words: its
 * caller named the tool, and the rest is in the sentence. */
class InputInvalid extends matterFailure<InputInvalid>()("INVALID_INPUT", {
  fields: {
    tool: Schema.String,
    problem: Schema.String,
    hint: Schema.optionalKey(Schema.String),
    inputSchema: Schema.optionalKey(Schema.Json),
  },
  unsent: ["tool", "problem", "hint"],
  message: "The tool could not use those details.",
  guidance: "Ask your agent to check the request.",
  agentGuidance: ({ tool, problem, hint }) =>
    `${hint ?? "Give the input in the shape of the tool's inputSchema."}\nThat input doesn't fit ${tool}: ${problem}.`,
}) {}

/** Input an agent gave a tool that doesn't fit what the tool declares. */
export const invalidInput = (
  tool: string,
  problem: string,
  { detail, guidance }: { detail?: { inputSchema: object }; guidance?: string } = {},
) =>
  new InputInvalid({
    tool,
    problem,
    hint: guidance,
    // A tool's schema as its manifest holds it, which is JSON.
    inputSchema: detail?.inputSchema as typeof Schema.Json.Type | undefined,
  });

export type CodedEnvelope = typeof import("./problems-schema.ts").codedFailureSchema.Type;

/** A coded failure as the error a tool throws, which reaches the agent as it was. */
export function refusal({
  code,
  message,
  guidance,
  userNote,
  report,
}: CodedEnvelope): MatterFailure {
  const detail = { ...(userNote ? { userNote } : {}), ...(report ? { report } : {}) };
  return matterFailureOf({
    code,
    message,
    ...(guidance ? { guidance } : {}),
    ...(Object.keys(detail).length ? { detail } : {}),
  });
}

/** A problem's message as the first of two sentences: with a full stop when
 * it ends without one, as Matter's messages are written. */
export const sentence = (message: string) => {
  const said = message.trimEnd();
  return /[.!?…:]$/.test(said) ? said : `${said}.`;
};

/** A problem's message and its guidance as one line a person reads, with a
 * full stop between them: the one way the two are joined on screen. */
export const problemLine = ({ message, guidance }: { message: string; guidance?: string }) =>
  guidance ? `${sentence(message)} ${guidance}` : message;
