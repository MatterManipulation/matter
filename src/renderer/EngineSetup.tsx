import {
  AgentIcon,
  Button,
  CommandBlock,
  Icon,
  ModalBackdrop,
  ModalPanel,
  ProblemNotice,
  TextField,
  Tooltip,
} from "@matter/ui";
import { ConversationHostContext } from "@matter/ui/host";
import { type ReactNode, useContext, useState } from "react";
import { type EngineId, engineChoice, engineSpec } from "../agent/engines.ts";
import { SignInCodeRefused } from "../agent/service-failures.ts";
import type { AgentView, SessionView } from "../agent/view.ts";
import type { AgentState as AgentConversationState } from "../sdk/agent-state.ts";
import { type Problem, problemOf } from "../sdk/errors.ts";
import { Working } from "../ui/conversation/marks.tsx";
import { copyText } from "../ui/copy.ts";
import {
  needsSetup,
  readinessOf,
  type SetupStep,
  type Step,
  setupOf,
  setupWords,
  signsIn,
  standingLine,
  standingOf,
  stepOf,
} from "./engine-standing.ts";
import { useComputer } from "./on-the-computer.tsx";
import { type AgentState, useAgent } from "./shell/agent.ts";

/** Where Run puts a command Settings shows: Matter's own conversation's folder. */
const MATTERS_OWN = { kind: "matter" } as const;

/** What an engine needs before it can talk, with the one thing to do next:
 * install it, sign in, or try again after what failed. The conversation,
 * the first open and Settings → Providers all draw it. In a row that names the
 * engine beside it (`row`), its buttons are quiet and don't name it again. */
export function EngineSetup({
  agent,
  engine,
  step,
  openExternal,
  size,
  row = false,
}: {
  agent: AgentState;
  engine: EngineId;
  step: SetupStep;
  openExternal(url: string): void;
  /** Small, on a conversation's line. */
  size?: "sm";
  row?: boolean;
}) {
  const { request } = agent;
  const [checking, setChecking] = useState(false);
  const [details, setDetails] = useState(false);
  const title = engineSpec(engine).title;
  const get = agent.view?.engines[engine]?.get;
  /** Looks again, the person's Check again, waiting in its own button. */
  const checkAgain = (look: { type: "look-again" | "discover-options"; engine: EngineId }) => (
    <Button
      size="sm"
      aria-label={`Check ${title} again`}
      disabled={checking}
      onClick={async () => {
        setChecking(true);
        await request(look);
        setChecking(false);
      }}
    >
      {checking ? <Working label={`Checking ${title}`} /> : "Check again"}
    </Button>
  );
  const act = row
    ? ({ size: "sm" } as const)
    : ({ variant: "primary", ...(size ? { size } : {}) } as const);
  // In a row a button reads short, its engine's name beside it, and is named
  // whole for whoever can't see that, so one row's tells from the next's.
  const says = (short: string, whole: string, elsewhere = short) =>
    row ? { "aria-label": whole, children: short } : { children: elsewhere };
  // In a row, an install's states are its controls alone, at the row's end
  // where Install sat: what it says goes in the row's status line.
  if (row)
    switch (step.kind) {
      case "installing":
        return (
          <>
            <Working label={`Installing ${title}`} />
            <Button
              size="sm"
              aria-label={`Cancel installing ${title}`}
              onClick={() => request({ type: "cancel-install", engine })}
            >
              Cancel
            </Button>
          </>
        );
      case "installFailed":
        return (
          <>
            {get?.by === "installer" && (
              <CopyCommand title={title} command={get.command} iconOnly />
            )}
            <Button
              size="sm"
              aria-label={`Try ${title} again`}
              onClick={() => request({ type: "install", engine })}
            >
              Try again
            </Button>
          </>
        );
      case "signInFailed":
      case "failed": {
        const canSignIn =
          step.kind === "failed" &&
          step.problem.code !== "ENGINE_TOO_OLD" &&
          // A download that failed isn't a sign-in's to mend.
          agent.view?.engines[engine]?.firstUse?.state !== "failed" &&
          signsIn({ signIn: engineSpec(engine).signIn.kind });
        return (
          <>
            {canSignIn && (
              <Button
                size="sm"
                aria-label={`Sign in to ${title}`}
                onClick={() => request({ type: "sign-in", engine })}
              >
                Sign in
              </Button>
            )}
            <Button
              size="sm"
              aria-label={`Try ${title} again`}
              onClick={() =>
                request(
                  step.kind === "signInFailed"
                    ? { type: "sign-in", engine }
                    : { type: "try-again" },
                )
              }
            >
              Try again
            </Button>
          </>
        );
      }
      case "byHand":
        return (
          <>
            <CopyCommand title={title} command={step.command} />
            {checkAgain({ type: "look-again", engine })}
          </>
        );
      case "signIn": {
        const how = engineSpec(engine).signIn;
        if (signsIn({ signIn: how.kind })) break;
        return (
          <>
            <OpenProgram engine={engine} />
            {checkAgain({ type: "discover-options", engine })}
          </>
        );
      }
      case "signingIn":
        return (
          <>
            {step.acceptsCode ? (
              <>
                <Button size="sm" onClick={() => setDetails(true)}>
                  Finish sign-in
                </Button>
                {details && (
                  <ModalBackdrop onClose={() => setDetails(false)}>
                    <ModalPanel width="narrow" aria-label={`Sign in to ${title}`}>
                      <SigningIn
                        agent={agent}
                        engine={engine}
                        step={step}
                        openExternal={openExternal}
                      />
                      <Button size="sm" onClick={() => setDetails(false)}>
                        Close
                      </Button>
                    </ModalPanel>
                  </ModalBackdrop>
                )}
              </>
            ) : (
              <>
                {step.url && (
                  <Button
                    size="sm"
                    aria-label={`Open ${title}'s sign-in page`}
                    onClick={() => step.url && openExternal(step.url)}
                  >
                    Open page
                  </Button>
                )}
                <Button
                  size="sm"
                  aria-label={`Cancel signing in to ${title}`}
                  onClick={() => request({ type: "cancel-sign-in", engine })}
                >
                  Cancel
                </Button>
              </>
            )}
          </>
        );
      case "didntStart":
        return checkAgain({ type: "look-again", engine });
      case "unavailable":
        return null;
    }
  switch (step.kind) {
    case "install": {
      // What Install does, on the button: under it, at Settings' width, it
      // would take the account line's room or lie over it.
      const does = `Runs ${title}'s own installer`;
      return (
        <Tooltip label={does}>
          <Button
            {...act}
            {...says("Install", `Install ${title}`, `Install ${title}`)}
            aria-description={does}
            onClick={() => request({ type: "install", engine })}
          />
        </Tooltip>
      );
    }
    case "installing":
      return (
        <div className="engine-setup-progress">
          <span className="engine-setup-line" title={step.line}>
            {step.line ?? `Installing ${title}…`}
          </span>
          <Working label={`Installing ${title}`} />
          <Button
            size="sm"
            aria-label={`Cancel installing ${title}`}
            onClick={() => request({ type: "cancel-install", engine })}
          >
            Cancel
          </Button>
        </div>
      );
    case "byHand":
      return (
        <div className="engine-setup-elsewhere">
          <p>Install {title} in a terminal:</p>
          <CommandBlock language="sh" code={step.command} owner={MATTERS_OWN} />
          {checkAgain({ type: "look-again", engine })}
        </div>
      );
    case "didntStart":
      return (
        <div className="engine-setup-problem" role="alert">
          <p>
            {engineSpec(engine).program.command} at {step.path} didn't start: {step.line}
          </p>
          {checkAgain({ type: "look-again", engine })}
        </div>
      );
    case "unavailable":
      return (
        <p className="engine-setup-elsewhere">Matter runs {title} on macOS and Linux for now.</p>
      );
    case "signIn": {
      // How it signs in is the engine's own (`EngineSpec.signIn`), whatever
      // list it is or isn't in. One that signs in in its own program: Pi's
      // row in Settings shows the command that opens its program, and
      // what to do there, and elsewhere Matter sends the person to that row;
      // for any other, Matter can only say where.
      const elsewhere = engineSpec(engine).signIn;
      if (!signsIn({ signIn: elsewhere.kind })) {
        return (
          <p className="engine-setup-elsewhere">
            {elsewhere.kind === "external"
              ? `Sign in to ${title} in Settings → Providers.`
              : `Sign in to a provider in ${title} first.`}
          </p>
        );
      }
      return (
        <Button
          {...act}
          {...says("Sign in", `Sign in to ${title}`, `Sign in to ${title}`)}
          onClick={() => request({ type: "sign-in", engine })}
        />
      );
    }
    case "signingIn":
      return <SigningIn agent={agent} engine={engine} step={step} openExternal={openExternal} />;
    case "installFailed":
    case "signInFailed":
    case "failed": {
      const canSignIn =
        step.kind === "failed" &&
        step.problem.code !== "ENGINE_TOO_OLD" &&
        // A download that failed isn't a sign-in's to mend.
        agent.view?.engines[engine]?.firstUse?.state !== "failed" &&
        signsIn({ signIn: engineSpec(engine).signIn.kind });
      return (
        <div className="engine-setup-problem" role="alert">
          <p>{step.problem.message}</p>
          {step.problem.guidance && <p>{step.problem.guidance}</p>}
          <div className="engine-setup-actions">
            <Button
              size="sm"
              {...says("Try again", `Try ${title} again`)}
              onClick={() =>
                request(
                  step.kind === "installFailed"
                    ? { type: "install", engine }
                    : step.kind === "signInFailed"
                      ? { type: "sign-in", engine }
                      : { type: "try-again" },
                )
              }
            />
            {canSignIn && (
              <Button
                size="sm"
                {...says("Sign in", `Sign in to ${title}`)}
                onClick={() => request({ type: "sign-in", engine })}
              />
            )}
          </div>
        </div>
      );
    }
  }
}

/** Opens the engine's own program in the terminal of the computer it is on,
 * where a quark there runs one; with none, only its command to copy. */
export function OpenProgram({ engine, onOpen }: { engine: EngineId; onOpen?(): void }) {
  const { view } = useAgent();
  const runShell = useContext(ConversationHostContext)?.runShell;
  const [problem, setProblem] = useState<Problem>();
  const { title } = engineSpec(engine);
  const code = view?.engines[engine]?.openCommand?.code;
  if (!code) return null;
  return (
    <span className="engine-open">
      <CopyCommand title={title} command={code} opens iconOnly={!!runShell} />
      {runShell && (
        <Button
          size="sm"
          onClick={async () => {
            try {
              await runShell(code, MATTERS_OWN);
              onOpen?.();
            } catch (error) {
              setProblem(problemOf(error));
            }
          }}
        >
          Open {title}
        </Button>
      )}
      {problem && (
        <ModalBackdrop onClose={() => setProblem(undefined)}>
          <ModalPanel width="narrow" aria-label={`Couldn't open ${title}`}>
            <ProblemNotice problem={problem} />
            <Button onClick={() => setProblem(undefined)}>Close</Button>
          </ModalPanel>
        </ModalBackdrop>
      )}
    </span>
  );
}

/** A terminal command stays behind its small Copy command control. */
function CopyCommand({
  title,
  command,
  opens = false,
  iconOnly = false,
}: {
  title: string;
  command: string;
  opens?: boolean;
  iconOnly?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  /** The last press couldn't copy: said beside the button, where the first
   * open, which shows no notices, shows it too. */
  const [failed, setFailed] = useState(false);
  const label = copied
    ? "Copied"
    : `Copy the command that ${opens ? "opens" : "installs"} ${title}`;
  return (
    <>
      <Tooltip label={command}>
        <Button
          size="sm"
          aria-label={label}
          icon={iconOnly ? <Icon name={copied ? "check" : "copy"} /> : undefined}
          onClick={() => {
            setFailed(false);
            void copyText(command).then(
              () => setCopied(true),
              () => setFailed(true),
            );
          }}
        >
          {!iconOnly && (copied ? "Copied" : "Copy command")}
        </Button>
      </Tooltip>
      {failed && (
        <span className="matter-copy-failed" role="alert">
          Matter couldn't copy the command.
        </span>
      )}
    </>
  );
}

/** The chosen engine's state in the first open, beside its name: what it
 * needs set up with the one thing to do, or, needing nothing, where it stands. */
export function EngineStatus({
  agent,
  session,
  openExternal,
}: {
  agent: AgentState;
  /** The conversation, on the engine chosen. */
  session: SessionView;
  openExternal(url: string): void;
}) {
  const computer = useComputer();
  const standing = standingOf(
    agent.view?.engines[session.engine],
    session,
    engineChoice(session.engine),
  );
  const title = engineSpec(session.engine).title;
  const shown = setupOf(standing)
    ? setupWords(session.engine, standing, computer)
    : { line: standingLine(standing, computer).words };
  const busy = standing.kind === "connecting" || standing.kind === "signingIn";
  return (
    <div className="engine-status-row">
      <span
        className="engine-status"
        role="status"
        aria-label={`${title} setup`}
        title={shown.line}
        data-problem={shown.problem || undefined}
        data-ready={standing.kind === "ready" ? "" : undefined}
      >
        {busy && <Working label={shown.line} />}
        <span role={shown.problem ? "alert" : undefined}>{shown.line}</span>
      </span>
      {setupOf(standing) && (
        <EngineSetup
          agent={agent}
          engine={session.engine}
          step={standing}
          openExternal={openExternal}
          row
        />
      )}
    </div>
  );
}

/** A sign-in under way: the browser page, a pasted code when the engine
 * takes one, and Cancel. A code main couldn't take says why under the field,
 * which keeps it. */
function SigningIn({
  agent,
  engine,
  step,
  openExternal,
}: {
  agent: AgentState;
  engine: EngineId;
  step: Extract<Step, { kind: "signingIn" }>;
  openExternal(url: string): void;
}) {
  const [code, setCode] = useState("");
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  return (
    <div className="engine-setup-signin">
      <p>
        Continue in your browser <Working label="Signing in" />
      </p>
      {step.url && (
        <Button size="sm" onClick={() => step.url && openExternal(step.url)}>
          Open sign-in page
        </Button>
      )}
      {step.acceptsCode && (
        <form
          className="engine-setup-code"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!code.trim() || sending) return;
            // The engine's own check (Antigravity's), said here: the page's
            // requests carry no reply from the agent, which checks it again.
            const how = engineSpec(engine).signIn;
            const checks = how.kind === "command" ? how.checks : undefined;
            if (checks && !(step.url && checks.code(code, step.url))) {
              setProblem(problemOf(new SignInCodeRefused()));
              return;
            }
            setSending(true);
            setProblem(undefined);
            const refused = await agent.request({
              type: "sign-in-code",
              engine,
              code: code.trim(),
            });
            setSending(false);
            if (refused) setProblem(refused);
            else setCode("");
          }}
        >
          <TextField
            size="sm"
            aria-label="Code from the sign-in page"
            placeholder="Paste the code from the sign-in page"
            value={code}
            // What it shows is what was sent until main answers.
            readOnly={sending}
            invalid={problem !== undefined}
            onChange={(event) => setCode(event.target.value)}
          />
          <Button size="sm" type="submit" disabled={sending}>
            {sending ? <span role="status">Sending…</span> : "Send code"}
          </Button>
        </form>
      )}
      {problem && <ProblemNotice problem={problem} />}
      <Button size="sm" onClick={() => agent.request({ type: "cancel-sign-in", engine })}>
        Cancel
      </Button>
    </div>
  );
}

/** What the conversation's engine needs before it can talk, where its first
 * words will show: its icon, what it is doing or needs in words, the one
 * thing to do as a small button at the line's end, and a command to copy
 * under it. A step that says itself (a sign-in under way,
 * what failed beyond an install) is the setup's own. */
function EngineSetupLine({
  agent,
  engine,
  step,
  openExternal,
}: {
  agent: AgentState;
  engine: EngineId;
  step: SetupStep;
  openExternal(url: string): void;
}) {
  const title = engineSpec(engine).title;
  const computer = useComputer();
  const icon = <AgentIcon engine={engine} />;
  const line = (words: ReactNode, action?: ReactNode, under?: ReactNode, failed = false) => (
    <section
      className="conversation-setup-line"
      aria-label={`Set up ${title}`}
      data-failed={failed || undefined}
    >
      <div className="conversation-setup-row">
        {icon}
        <span className="conversation-setup-words">{words}</span>
        {action}
      </div>
      {under}
    </section>
  );
  switch (step.kind) {
    case "installing": {
      const doing = `Installing ${title} with its own installer`;
      return line(
        <>
          <span>{doing}</span>
          {step.line && <span className="conversation-setup-far">· {step.line}</span>}
          <Working label={doing} />
        </>,
        <Button
          size="sm"
          aria-label={`Cancel installing ${title}`}
          onClick={() => agent.request({ type: "cancel-install", engine })}
        >
          Cancel
        </Button>,
      );
    }
    case "installFailed": {
      return line(
        <>
          <span className="conversation-setup-problem">{step.problem.message}</span>
          {step.problem.guidance && <span>{step.problem.guidance}</span>}
        </>,
        <Button
          size="sm"
          aria-label={`Try ${title} again`}
          onClick={() => agent.request({ type: "install", engine })}
        >
          Try again
        </Button>,
        undefined,
        true,
      );
    }
    case "byHand":
    case "didntStart":
    case "unavailable":
      return line(
        step.kind === "didntStart" ? `${title} didn't start` : `${title} isn't on ${computer}`,
        undefined,
        <EngineSetup agent={agent} engine={engine} step={step} openExternal={openExternal} />,
        step.kind === "didntStart",
      );
    default: {
      const lead =
        step.kind === "install"
          ? `${title} isn't on ${computer}`
          : step.kind === "signIn"
            ? `Sign in to use ${title}`
            : undefined;
      return line(
        lead,
        <EngineSetup
          agent={agent}
          engine={engine}
          step={step}
          openExternal={openExternal}
          size="sm"
        />,
      );
    }
  }
}

/** Whether a conversation on `engine` in `connection` waits on the person
 * (`ConversationHost.engineReadiness`); none when its engine needs nothing. */
export function engineReadiness(
  view: AgentView | null,
  engine: EngineId,
  connection: AgentConversationState["connection"],
) {
  if (!engineSetupShows(view, engine, connection)) return undefined;
  const step = stepHere(view, engine, connection);
  return readinessOf(engineSpec(engine).title, step && needsSetup(step) ? step : undefined);
}

/** The step an engine is at where a conversation on it in `connection` is, or
 * its sign-in when that conversation found it signed out: none it needs the
 * person for, or while Matter doesn't know, unless the conversation waits on it. */
function stepHere(
  view: AgentView | null,
  engine: EngineId,
  connection: AgentConversationState["connection"],
): Step | undefined {
  const at = view ? stepOf(view.engines[engine], null) : undefined;
  const signedOut =
    connection === "needsSignIn" ||
    (view?.session?.engine === engine && view.session.auth.state === "signedOut");
  return !at || needsSetup(at) || !signedOut ? at : { kind: "signIn" };
}

/** Whether a conversation on `engine` has anything to say of it (`EngineSetupHere`). */
export function engineSetupShows(
  view: AgentView | null,
  engine: EngineId,
  connection: AgentConversationState["connection"],
): boolean {
  const step = stepHere(view, engine, connection);
  return (step && needsSetup(step)) || connection === "needsSetup" || connection === "needsSignIn";
}

/** What an engine needs of the person where a conversation on it is: the step
 * it is at, followed as it moves. */
export function EngineSetupHere({
  engine,
  connection,
  openExternal,
}: {
  engine: EngineId;
  connection: AgentConversationState["connection"];
  openExternal(url: string): void;
}) {
  const agent = useAgent();
  const title = engineSpec(engine).title;
  const step = stepHere(agent.view, engine, connection);
  if (step && needsSetup(step))
    return (
      <EngineSetupLine agent={agent} engine={engine} step={step} openExternal={openExternal} />
    );
  if (connection !== "needsSetup" && connection !== "needsSignIn") return null;
  // Until Matter knows where the engine stands, or the agent hears it's set up.
  return (
    <section className="conversation-setup-line" aria-label={`Set up ${title}`}>
      <div className="conversation-setup-row">
        <AgentIcon engine={engine} />
        <span className="conversation-setup-words">
          Checking {title} <Working label={`Checking ${title}`} />
        </span>
      </div>
    </section>
  );
}
