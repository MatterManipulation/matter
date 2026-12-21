import { type EngineId, engineSpec } from "../agent/engines.ts";
import type { EngineView, SessionView } from "../agent/view.ts";
import type { AgentEngineChoice } from "../sdk/agents.ts";
import { type Problem, problemLine } from "../sdk/errors.ts";
import { firstUseWords } from "./first-use.ts";

/** Where an engine stands, as every place that sets one up shows it: one step at a time. */
export type Step =
  /** Not on this computer: Install runs its own installer. */
  | { kind: "install" }
  /** Not on this computer, and the person installs it with `command` (Pi). */
  | { kind: "byHand"; command: string }
  /** Not on this computer, and Matter can't run it on this platform yet. */
  | { kind: "unavailable" }
  /** The person's program at `path` didn't start, with what it last said. */
  | { kind: "didntStart"; path: string; line: string }
  /** Its own installer runs, with the last line it printed. */
  | { kind: "installing"; line?: string }
  | { kind: "installFailed"; problem: Problem }
  | { kind: "signIn" }
  | { kind: "signingIn"; url?: string; acceptsCode: boolean }
  | { kind: "signInFailed"; problem: Problem }
  /** `doing`: what Matter does before the engine can start, as a download. */
  | { kind: "connecting"; doing?: string }
  | { kind: "failed"; problem: Problem }
  | { kind: "needsAccess" }
  | { kind: "needsChoice"; option: string; saved: string }
  | { kind: "ready" }
  | { kind: "stopped" };

/** Where `engine` stands, with its conversation when there is one. A signed-out
 * identity needs sign-in even before a conversation connects. */
export function stepOf(engine: EngineView | undefined, session: SessionView | null): Step {
  if (!engine) return { kind: "install" };
  const { install, signIn, get, program } = engine;
  if (install.state === "absent") {
    if (program.by === "none" && program.passed) return { kind: "didntStart", ...program.passed };
    if (get.by === "hand") return { kind: "byHand", command: get.command };
    if (get.by === "none") return { kind: "unavailable" };
    return { kind: "install" };
  }
  if (install.state === "installing")
    return { kind: "installing", ...(install.line ? { line: install.line } : {}) };
  if (install.state === "failed") return { kind: "installFailed", problem: install.problem };
  if (signIn.state === "running")
    return {
      kind: "signingIn",
      acceptsCode: signIn.acceptsCode,
      ...(signIn.url ? { url: signIn.url } : {}),
    };
  if (signIn.state === "failed") return { kind: "signInFailed", problem: signIn.problem };
  if (engine.identity?.signedIn === false) return { kind: "signIn" };
  if (!session) return { kind: "stopped" };
  const { connection, auth } = session;
  if (connection.state === "needsSignIn" || auth.state === "signedOut") return { kind: "signIn" };
  if (connection.state === "connecting")
    return engine.firstUse?.state === "downloading"
      ? { kind: "connecting", doing: firstUseWords(session.engine, engine.firstUse) }
      : { kind: "connecting" };
  if (connection.state === "failed") return { kind: "failed", problem: connection.problem };
  if (connection.state === "needsAccess") return { kind: "needsAccess" };
  if (connection.state === "needsChoice")
    return { kind: "needsChoice", option: connection.option, saved: connection.saved };
  return { kind: connection.state === "ready" ? "ready" : "stopped" };
}

/** A step at which the engine needs the person before it can talk: its
 * program, its sign-in, or what failed. */
export type SetupStep = Exclude<
  Step,
  { kind: "connecting" | "needsAccess" | "needsChoice" | "ready" | "stopped" }
>;
export const needsSetup = (step: Step): step is SetupStep =>
  step.kind !== "connecting" &&
  step.kind !== "needsAccess" &&
  step.kind !== "needsChoice" &&
  step.kind !== "ready" &&
  step.kind !== "stopped";

/** Where an engine stands as its row in Settings and the chosen engine's line
 * say it: what it needs set up, or, needing nothing, who it runs as. */
export type Standing =
  | SetupStep
  /** On this computer, and Matter hasn't heard who it runs as. */
  | { kind: "here" }
  /** The same, while the conversation on it connects, and what Matter does
   * before it can, as a download. */
  | { kind: "connecting"; doing?: string }
  /** It runs: as `as`, when it named an account. */
  | { kind: "ready"; as?: string };

/** `engine`'s standing, with the conversation when it runs on it. Who it runs
 * as is the account that conversation heard, else what the engine said when
 * Matter last asked it. A signed-out identity always needs sign-in. One with
 * no account to sign in to (`choice`) is ready once it is on this computer. It
 * never runs as anyone: what it names is the providers it has keys for. */
export function standingOf(
  engine: EngineView | undefined,
  session: SessionView | null,
  choice: Pick<AgentEngineChoice, "signIn"> | undefined,
): Standing {
  const step = stepOf(engine, session);
  if (needsSetup(step)) return step;
  // What Matter does first is said over who it will run as.
  if (step.kind === "connecting" && step.doing) return step;
  if (choice?.signIn === "none") return { kind: "ready" };
  if (session?.auth.state === "signedIn") return ready(session.auth.label);
  const who = engine?.identity;
  if (!who) return { kind: step.kind === "connecting" ? "connecting" : "here" };
  return ready(who.label);
}
/** Whether a standing is a step the person sets up, rather than one to say. */
export const setupOf = (standing: Standing): standing is SetupStep =>
  standing.kind !== "here" && standing.kind !== "connecting" && standing.kind !== "ready";

const ready = (as: string | undefined): Standing =>
  as ? { kind: "ready", as } : { kind: "ready" };

/** A standing that needs nothing set up, in the words of the chosen engine's
 * line, beside its name: Settings → Providers's rows say it the same. */
export function standingLine(
  standing: Exclude<Standing, SetupStep>,
  computer: string,
): {
  words: string;
  ready: boolean;
} {
  if (standing.kind === "here") return { words: `On ${computer}`, ready: false };
  if (standing.kind === "connecting")
    return { words: `${standing.doing ?? "Connecting"}…`, ready: false };
  return { words: standing.as ? `Signed in as ${standing.as}` : "Ready", ready: true };
}

/** What an engine's row says of the program it runs, under its name and
 * account: its version and where it is, or that it isn't here; a program of
 * the person's that didn't start says so in its own step. The terminal's
 * PATH Matter couldn't read is the page's to say (`PathUnread`). */
export function programWords(view: EngineView, computer: string): { line?: string } {
  const { program } = view;
  if (program.by === "person") return { line: `${program.version} · ${program.path}` };
  if (program.passed) return {};
  return {
    line:
      view.get.by === "none" ? "Matter runs it on macOS and Linux for now" : `Not on ${computer}`,
  };
}

/** An update changes the same status line as installation and discovery. */
export function updateWords(
  view: EngineView,
  name: string,
):
  | {
      line?: string;
      control?: "update" | "cancel";
    }
  | undefined {
  const { program, update, signIn, install } = view;
  if (update?.state === "running")
    return {
      line: [`Updating ${name}…`, update.line].filter(Boolean).join(" "),
      control: "cancel",
    };
  const offered = program.by === "person" && view.release?.latest && view.release.by;
  const busy = signIn.state === "running" || install.state === "installing";
  const control = offered && !busy ? { control: "update" as const } : undefined;
  return update?.state === "failed"
    ? { line: update.line ?? `${name} wasn't updated`, ...control }
    : control;
}

/** The setup's one changing line, shared by Settings and the first open. */
export function setupWords(
  engine: EngineId,
  step: SetupStep,
  computer: string,
): { line: string; problem?: true } {
  const { title, program, signIn } = engineSpec(engine);
  switch (step.kind) {
    case "install":
      return { line: `Not on ${computer}` };
    case "byHand":
      return { line: `Install ${title} in a terminal` };
    case "unavailable":
      return { line: "Matter runs it on macOS and Linux for now" };
    case "didntStart":
      return {
        line: `${program.command} at ${step.path} didn't start: ${step.line}`,
        problem: true,
      };
    case "installing":
      return { line: step.line ?? `Installing ${title}…` };
    case "installFailed":
    case "signInFailed":
    case "failed":
      return {
        line: problemLine(step.problem),
        problem: true,
      };
    case "signIn":
      return {
        line:
          signIn.kind === "external"
            ? `Run ${title}, then ${signIn.step}.`
            : signIn.kind === "none"
              ? `Sign in to a provider in ${title} first.`
              : `Sign in to ${title}`,
      };
    case "signingIn":
      return { line: "Continue in your browser" };
  }
}

/** Whether an engine signs in through Matter, by its own command. One with no
 * account, or with another program's, doesn't. */
export const signsIn = (choice: Pick<AgentEngineChoice, "signIn">): boolean =>
  choice.signIn === "command";

/** Whether a conversation on an engine at `step` waits on the person
 * (`ConversationHost.engineReadiness`): an install under way, or Matter
 * still checking, ask nothing of them, and Send says why it is off; any other
 * step blocks the box with words that name what to do. */
export function readinessOf(
  title: string,
  step: SetupStep | undefined,
): { kind: "waiting"; why: string } | { kind: "blocked"; placeholder: string } {
  const blocked = (placeholder: string) => ({ kind: "blocked", placeholder }) as const;
  switch (step?.kind) {
    case undefined:
      return { kind: "waiting", why: `Checking ${title}` };
    case "installing":
      return { kind: "waiting", why: `${title} is still installing` };
    case "install":
    case "byHand":
      return blocked(`Install ${title} to start`);
    case "installFailed":
      return blocked(`Install ${title} again to start`);
    case "didntStart":
      return blocked(`${title} didn't start: check it in Settings → Providers`);
    case "unavailable":
      return blocked(`Choose another agent to start`);
    case "signIn":
      return blocked(`Sign in to ${title} to start`);
    case "signingIn":
      return blocked(`Finish signing in to ${title} in your browser`);
    case "signInFailed":
      return blocked(`Sign in to ${title} again to start`);
    case "failed":
      return blocked(`Try ${title} again to start`);
    default:
      return step satisfies never;
  }
}
