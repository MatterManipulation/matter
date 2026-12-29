import { useAtomValue } from "@effect/atom-react/Hooks";
import {
  Button,
  ProblemNotice,
  RenameField,
  SettingRow,
  SettingsCard,
  Switch,
  usePopoverMenu,
} from "@matter/ui";
import { useCallback, useEffect, useRef, useState } from "react";
import { systemOf } from "../../../contract/computers.ts";
import {
  ADDRESS_TAKEN,
  FUNNEL_ON,
  PROGRAM_TAKEN,
  REFUSED,
  type ReadOn,
  SERVE_UNREAD,
  stepLine,
  stepPage,
} from "../../../contract/devices-reach.ts";
import type { ComputerIcon as ComputerIconKind } from "../../../sdk/computer-icons.ts";
import type { DesktopBridge } from "../../../sdk/desktop.ts";
import type { DevicesReach } from "../../../sdk/devices.ts";
import { type Problem, problemOf } from "../../../sdk/errors.ts";
import { connectionsAtom } from "../../shell/registry.tsx";
import { settingOf } from "../catalog.ts";
import { Setting } from "../Setting.tsx";
import { Copyable } from "./copy.tsx";
import { ComputerIcon } from "./IconPicker.tsx";

/** What the person can press while Tailscale isn't ready: a step's page in
 * the computer's browser, and Matter's agent asked to do the set-up. */
export interface SetUp {
  openExternal(url: string): void;
  /** Puts `draft` in Matter's conversation and opens it: nothing is sent. */
  onAsk(draft: string): void;
}

/** What "Ask Matter to set it up" puts in Matter's conversation, as the
 * person would write it. */
const SET_UP_DRAFT = "Set up Matter so I can open it from my phone.";

/** Reach as the page holds it: what Tailscale said, or why it couldn't be asked. */
type Said = DevicesReach | { problem: Problem };

/** Whether Tailscale said the forward is not what the person turned it to:
 * neither a step nor a failure to ask settles that it refused. */
const unlike = (said: Said, on: boolean) =>
  "kind" in said && said.kind !== "step" && (said.kind === "address") !== on;

/** The switch's last turn: what it was turned to, and whether Tailscale is
 * still running it. Once run, it stays only while Tailscale says otherwise,
 * which is its refusal, until Tailscale says what it was turned to or the
 * next turn. */
interface Turn {
  readonly to: boolean;
  readonly running: boolean;
}

/** Whether the person's devices reach the computer, as Tailscale says it:
 * read as the page opens and each time its window comes back to the front,
 * and after each turn of the switch, this page's or an agent's at the
 * person's yes. The last read asked is the one shown: an older answer
 * arriving late is dropped. `forwarding`: a link pairs only through the
 * forward, on and not turning. */
export function useReach(devices: DesktopBridge["devices"]) {
  const [reach, setReach] = useState<Said>();
  const [turn, setTurn] = useState<Turn>();
  // The last read asked is the one shown: an older answer arriving late is dropped.
  const reads = useRef(0);
  const heard = useCallback((said: Said) => {
    setReach(said);
    setTurn((last) => (last && !last.running && !unlike(said, last.to) ? undefined : last));
  }, []);
  const read = useCallback(async () => {
    const mine = ++reads.current;
    const answered = await devices.reach().then(
      (value) => value,
      (cause: unknown) => ({ problem: problemOf(cause) }),
    );
    if (mine === reads.current) heard(answered);
    return answered;
  }, [devices, heard]);
  // The switch says what Tailscale says after its turn, never what it hoped:
  // a turn refused, or one that left the forward as it was, is the refusal.
  const turnTo = async (to: boolean) => {
    setTurn({ to, running: true });
    const said = await devices.serve(to).then(
      (answered) => {
        // Newer than any read asked before it.
        ++reads.current;
        setReach(answered);
        return answered;
      },
      // Whatever failed, what Tailscale says now is the truth the page shows;
      // a read that fails says so.
      () => read(),
    );
    setTurn(unlike(said, to) ? { to, running: false } : undefined);
  };
  useEffect(() => {
    void read();
    const again = () => void read();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [read]);
  // A turn of the forward, this page's or an agent's at the person's yes,
  // is told every page: newer than any read asked before it.
  useEffect(
    () =>
      devices.onTurned((said) => {
        ++reads.current;
        heard(said);
      }),
    [devices, heard],
  );
  const forwarding =
    reach !== undefined && "kind" in reach && reach.kind === "address" && turn?.running !== true;
  return { reach, turn, read, turnTo, forwarding };
}

/** What the reach's hook answers (`useReach`). */
type Reached = ReturnType<typeof useReach>;

/**
 * The computer Settings is at, first: on its own window, "This computer",
 * with the name other computers and phones show for it, which the person
 * changes in place, and its system; elsewhere it is titled by its name. Then
 * its Remote access (`Reach`), whose line names it there (`named`).
 */
export function ThisComputerCard({
  title,
  own,
  named,
  reached,
  on,
  ...setUp
}: {
  title: string | undefined;
  /** Settings is at the page's own computer, whose name it renames. */
  own: boolean;
  /** The computer's name, where Settings is at another and has it. */
  named?: string | undefined;
  reached: Reached;
  on: ReadOn;
} & SetUp) {
  return (
    <SettingsCard {...(title === undefined ? {} : { title })}>
      {own && <ThisComputer />}
      <Reach
        help={
          own || named === undefined
            ? undefined
            : `Use Matter on ${named} from your phone or another computer.`
        }
        reach={reached.reach}
        on={on}
        turn={reached.turn}
        onTurn={(to) => void reached.turnTo(to)}
        onRead={() => void reached.read()}
        {...setUp}
      />
    </SettingsCard>
  );
}

/** The page's own computer's icon, name (changed in place), and system. */
function ThisComputer() {
  // As the page's own connection says it, which follows each rename or icon pick.
  const here = useAtomValue(connectionsAtom).here;
  const [renaming, setRenaming] = useState(false);
  const [problem, setProblem] = useState<Problem>();
  const renameButton = useRef<HTMLButtonElement>(null);
  /** The field ended by a key, so the keyboard goes back to Rename. */
  const byKey = useRef(false);
  const canPickIcon =
    here !== null &&
    here.computer.icon !== undefined &&
    typeof here.matter.computers?.icon === "function";
  const iconMenu = usePopoverMenu(!canPickIcon);
  useEffect(() => {
    if (renaming || !byKey.current) return;
    byKey.current = false;
    renameButton.current?.focus();
  }, [renaming]);
  if (!here) return null;
  const { id, name, icon, platform } = here.computer;
  const done = (next: string | null, keyed: boolean) => {
    byKey.current = keyed;
    setRenaming(false);
    if (next === null) return;
    setProblem(undefined);
    here.matter.computers.rename(next).catch((cause: unknown) => setProblem(problemOf(cause)));
  };
  const pickIcon = (next: ComputerIconKind) => {
    setProblem(undefined);
    here.matter.computers.icon(next).catch((cause: unknown) => setProblem(problemOf(cause)));
  };
  return (
    <div className="connections-this-computer">
      <SettingRow
        icon={
          <ComputerIcon
            id={id}
            name={name}
            icon={icon}
            platform={platform}
            menu={canPickIcon ? iconMenu : undefined}
            onPick={canPickIcon ? pickIcon : undefined}
          />
        }
        name={name}
        description={systemOf(platform)}
        {...(problem ? { note: <ProblemNotice problem={problem} /> } : {})}
      >
        {renaming ? (
          <RenameField name={name} label="This computer's name" onDone={done} />
        ) : (
          <Button ref={renameButton} size="sm" variant="ghost" onClick={() => setRenaming(true)}>
            Rename
          </Button>
        )}
      </SettingRow>
    </div>
  );
}

/** Remote access, as one row that keeps its shape: its name and one quiet
 * line (the step to take, else what it does, and on, the address to copy
 * under it, shown without its scheme and copied whole), the
 * switch at its end, dimmed until Tailscale answers and while it turns. A
 * refusal says under it, as a failure, the command that does what Tailscale
 * didn't. While a step is left or after a refusal, a quiet line under it
 * offers what can be pressed: the step's page, where one does it, and
 * Matter's agent asked to set it up. A device's page has neither, nor a
 * switch: it reaches Matter through this forward, and turned off there it
 * would be cut off with no way back. */
function Reach({
  help,
  reach,
  on,
  turn,
  onTurn,
  onRead,
  openExternal,
  onAsk,
}: {
  /** What the row does, where the catalog's words would name the wrong computer. */
  help: string | undefined;
  /** Undefined until Tailscale first answers. */
  reach: Said | undefined;
  on: ReadOn;
  turn: Turn | undefined;
  onTurn(on: boolean): void;
  /** Reads the reach again: a Serve set-up that couldn't be read. */
  onRead(): void;
} & SetUp) {
  const said = reach !== undefined && "kind" in reach ? reach : undefined;
  const forwarding = said?.kind === "address";
  // What a terminal runs to do what Tailscale didn't: the other way from now.
  // Refused as Matter started reads as a turn refused.
  const refused =
    said !== undefined &&
    said.kind !== "step" &&
    said.kind !== "funnel" &&
    said.kind !== "taken" &&
    said.kind !== "unknown" &&
    ((turn !== undefined && !turn.running) || (said.kind === "command" && said.refused))
      ? said.command
      : undefined;
  // Only the computer's page sets Tailscale up: a device reaches Matter
  // through it already.
  const step = on === "computer" && said?.kind === "step" ? said.step : undefined;
  const page = step && stepPage(step);
  // After a refusal to turn it on, too, by this page's turn or as Matter
  // started: the draft asks to open Matter, so not after one to turn it off.
  const setUp = (step !== undefined || (refused !== undefined && said?.kind === "command")) && (
    <p className="devices-set-up">
      {page && (
        <Button variant="link" onClick={() => openExternal(page.url)}>
          {page.label}
        </Button>
      )}
      <Button variant="link" onClick={() => onAsk(SET_UP_DRAFT)}>
        Ask Matter to set it up
      </Button>
    </p>
  );
  return (
    <Setting
      id="deviceAddress"
      description={
        said?.kind === "step" ? (
          stepLine(said.step, on)
        ) : said?.kind === "address" ? (
          <>
            {help ?? settingOf("deviceAddress").help}
            <span className="devices-address">
              <Copyable
                text={said.address}
                shown={said.address.replace(/^https:\/\//u, "")}
                label="Copy the address"
              />
            </span>
          </>
        ) : (
          help
        )
      }
      note={
        reach !== undefined && !("kind" in reach) ? (
          <ProblemNotice problem={reach.problem} />
        ) : said?.kind === "funnel" ? (
          // On the internet: a failure, with the command that closes it.
          <>
            <ProblemNotice problem={{ message: FUNNEL_ON }} />
            <code className="devices-command">
              <Copyable text={said.command} label="Copy the command" />
            </code>
          </>
        ) : said?.kind === "unknown" ? (
          // Not read: never shown as off, and never turned; read again on a press.
          <>
            <ProblemNotice problem={{ message: SERVE_UNREAD }} />
            <p className="devices-set-up">
              <Button variant="link" onClick={onRead}>
                Try again
              </Button>
            </p>
          </>
        ) : said?.kind === "taken" ? (
          // Another's forward: a failure, which Matter leaves as it is;
          // another program's with the command that frees it.
          said.command === undefined ? (
            <ProblemNotice problem={{ message: ADDRESS_TAKEN }} />
          ) : (
            <>
              <ProblemNotice problem={{ message: PROGRAM_TAKEN }} />
              <code className="devices-command">
                <Copyable text={said.command} label="Copy the command" />
              </code>
            </>
          )
        ) : refused !== undefined ? (
          <>
            <ProblemNotice problem={{ message: REFUSED }} />
            <code className="devices-command">
              <Copyable text={refused} label="Copy the command" />
            </code>
            {setUp}
          </>
        ) : (
          setUp || undefined
        )
      }
    >
      {on === "device"
        ? null
        : (name: string) => (
            <Switch
              label={name}
              checked={turn?.running ? turn.to : forwarding}
              disabled={
                said === undefined ||
                said.kind === "step" ||
                said.kind === "funnel" ||
                said.kind === "taken" ||
                said.kind === "unknown"
              }
              busy={turn?.running}
              onChange={onTurn}
            />
          )}
    </Setting>
  );
}
