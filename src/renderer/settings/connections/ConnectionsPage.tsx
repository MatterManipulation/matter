import { useAtom, useAtomValue } from "@effect/atom-react/Hooks";
import {
  Button,
  ConfirmModal,
  HandRow,
  Icon,
  ListState,
  ModalBackdrop,
  ModalPanel,
  ProblemNotice,
  SettingsCard,
  useInHand,
  useNow,
  WindowDock,
} from "@matter/ui";
import { waitingBack, waitingOn } from "@matter/ui/host";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type ReactNode, useEffect, useId, useState } from "react";
import {
  type ReachedComputer,
  removeAsk,
  removedWords,
  shownDeviceName,
} from "../../../contract/computers.ts";
import type { ReadOn } from "../../../contract/devices-reach.ts";
import type { DesktopBridge } from "../../../sdk/desktop.ts";
import type { DevicesView, PairedDevice } from "../../../sdk/devices.ts";
import { type Problem, problemOf } from "../../../sdk/errors.ts";
import type { Roster } from "../../bridges.ts";
import { type Asking, OFFLINE, present } from "../../computer-presentation.ts";
import { NavIcon } from "../../nav-icon.tsx";
import {
  addAskedAtom,
  type ComputerRecord,
  computersAtom,
  onlineAtom,
  recordsAtom,
  removingAtom,
  sayRemoved,
} from "../../shell/computers.ts";
import { devicesAtom, linkAtom } from "../../shell/devices.ts";
import { refusal } from "../../shell/main.ts";
import { connectionsAtom } from "../../shell/registry.tsx";
import { settingsTargetAtom } from "../../shell/settings.ts";
import { waitingWords } from "../../shell/waiting-back.ts";
import { deviceLine } from "../device-line.ts";
import { HeldWhileAway } from "../Setting.tsx";
import { AddComputerSheet, type Knocked } from "./AddComputerSheet.tsx";
import { type Access, ComputerCard, type Turned } from "./ComputerCard.tsx";
import { type ComputerEntry, joined, latest } from "./cards.ts";
import { PhoneRow } from "./PhoneRow.tsx";
import { usePairingLink } from "./pairing-link.tsx";
import { type SetUp, ThisComputerCard, useReach } from "./ThisComputer.tsx";

/** The computer Settings is at, as the page reaches it: its devices'
 * bridge, its ID, and in place of its parts while it is away, `away`. */
interface At {
  readonly computer: string | null;
  readonly devices: DesktopBridge["devices"] | undefined;
  readonly away: ReactNode;
}

/**
 * Settings → Connections: the computer Settings is at, its Remote access,
 * the computers this device opens, and that computer's phones. A computer
 * is one card whether this device added it (its roster), this computer let
 * it in (its devices), or both, joined by the ID it says it has. With
 * Settings at another computer, the page is that computer's alone, said
 * away in its place while it is: no Computers, which are this computer's,
 * and its Devices are all it let in, computers among them, so that any of
 * them can be removed from here.
 * A phone, which is no computer, lists its own roster there.
 */
export function ConnectionsPage({ roster, at, ...setUp }: { roster: Roster; at: At } & SetUp) {
  const [problem, setProblem] = useState<Problem>();
  const page = (side: Side | undefined) => (
    <Connections
      roster={roster}
      at={at}
      side={side}
      problem={problem}
      onProblem={setProblem}
      {...setUp}
    />
  );
  return at.devices && at.computer !== null ? (
    <WithComputer computer={at.computer} devices={at.devices} onProblem={setProblem}>
      {page}
    </WithComputer>
  ) : (
    page(undefined)
  );
}

/** What the page holds of the computer Settings is at while it reaches it. */
interface Side {
  readonly devices: DesktopBridge["devices"];
  /** Its paired devices: none until read, or why they can't be. */
  readonly view: DevicesView | { readonly ok: false; readonly problem: Problem } | undefined;
  readonly reached: ReturnType<typeof useReach>;
  readonly link: ReturnType<typeof usePairingLink>;
  /** Where the page is drawn: Matter's window there, or a device it let in. */
  readonly on: ReadOn;
}

function WithComputer({
  computer,
  devices,
  onProblem,
  children,
}: {
  computer: string;
  devices: DesktopBridge["devices"];
  onProblem(problem: Problem | undefined): void;
  children(side: Side): ReactNode;
}) {
  const said = useAtomValue(devicesAtom(computer));
  const until = useAtomValue(linkAtom(computer));
  const reached = useReach(devices);
  const link = usePairingLink({
    computer,
    devices,
    until: AsyncResult.isSuccess(until) ? until.value : null,
    read: reached.read,
    onProblem,
  });
  const refused = refusal(said);
  const view = AsyncResult.isSuccess(said)
    ? said.value
    : refused
      ? ({ ok: false, problem: refused } as const)
      : undefined;
  return children({
    devices,
    view,
    reached,
    link,
    on: devices.here === null ? "computer" : "device",
  });
}

/** The device's roster as the page has it: read, not read yet, or why it can't be. */
type Listed =
  | { readonly kind: "read"; readonly helpers?: Readonly<Record<string, number>> }
  | { readonly kind: "loading" }
  | { readonly kind: "unreadable"; readonly problem: Problem };

/** What a confirmation asks about now. */
type Asked =
  /** A card's Remove. */
  | {
      readonly kind: "remove";
      readonly entry: ComputerEntry;
      readonly name: string;
    }
  /** Revoke access, or at another computer, a computer's Remove there. */
  | { readonly kind: "unpair"; readonly entry: ComputerEntry; readonly name: string }
  | { readonly kind: "revoke"; readonly device: PairedDevice };

function Connections({
  roster,
  at,
  side,
  problem,
  onProblem,
  ...setUp
}: {
  roster: Roster;
  at: At;
  side: Side | undefined;
  problem: Problem | undefined;
  onProblem(problem: Problem | undefined): void;
} & SetUp) {
  const now = useNow();
  const hand = useInHand();
  /** In the hand, the sheet that asks which of the two to add is open. */
  const [choosing, setChoosing] = useState(false);
  const held = useAtomValue(connectionsAtom);
  const here = held.here;
  const records = useAtomValue(recordsAtom);
  const online = useAtomValue(onlineAtom);
  const listedSaid = useAtomValue(computersAtom);
  const refused = refusal(listedSaid);
  const listed: Listed = AsyncResult.isSuccess(listedSaid)
    ? listedSaid.value.ok
      ? { kind: "read", ...(listedSaid.value.helpers ? { helpers: listedSaid.value.helpers } : {}) }
      : { kind: "unreadable", problem: listedSaid.value.problem }
    : refused
      ? { kind: "unreadable", problem: refused }
      : { kind: "loading" };
  const asking: Asking = {
    adds: roster.kind === "pairing" ? "pairing" : "link",
    online,
    link: roster.kind === "link",
  };
  const link = roster.kind === "link" ? roster : undefined;
  /** Whether Settings is at the computer the person sits at. */
  const atHere = at.computer === here?.computer.id;
  /** Whether the page lists the computers this device opens: at the
   * computer the person sits at, or on a phone, which is no computer and
   * whose roster it is. A browser has none. */
  const listsComputers = here === null ? roster.kind !== "none" : atHere;
  const devices = side?.view?.ok ? side.view.devices : [];
  // Only this computer's own pairings join its cards: another's are its own.
  const { computers } = joined(records, atHere ? devices : []);
  // What has no card here: at this computer its phones, at another every
  // device let in there. The page's own computer is told by its session,
  // never by the ID a device says, or one saying it couldn't be removed.
  const own = devices.find(
    ({ id, computer }) => computer !== undefined && id === side?.devices.here,
  );
  const { computers: letIn, phones } = joined(
    [],
    devices.filter((device) => device !== own),
  );
  const [adding, setAdding] = useState(false);
  /** The computer whose Pair again the sheet is, if it is: its link alone. */
  const [pairs, setPairs] = useState<ReachedComputer>();
  /** The computer only let in here that the sheet asks with no link, if it does. */
  const [knocks, setKnocks] = useState<Knocked>();
  // An agent's ask opens the same sheet, which takes it up; only Matter's
  // window is asked, which adds by link.
  const addAsked = useAtomValue(addAskedAtom);
  useEffect(() => {
    if (addAsked?.live && roster.kind === "link") setAdding(true);
  }, [addAsked, roster.kind]);
  const [asked, setAsked] = useState<Asked>();
  /** The computers whose Remove is under way: their cards say so from the press. */
  const [leaving, setLeaving] = useAtom(removingAtom);
  /** The computers whose Connect or Disconnect is under way. */
  const [turning, setTurning] = useState<Readonly<Record<string, true>>>({});
  /** The computers being let in here by their own add-back. */
  const [letting, setLetting] = useState<Readonly<Record<string, true>>>({});

  /** Adds a computer as this device does: its link's sheet, or the app's
   * pairing screen, whose new computer the roster then carries. */
  const add = () => {
    onProblem(undefined);
    setPairs(undefined);
    setKnocks(undefined);
    if (roster.kind === "link") return setAdding(true);
    if (roster.kind !== "pairing" || adding) return;
    setAdding(true);
    roster
      .pair()
      .catch((cause: unknown) => onProblem(problemOf(cause)))
      .finally(() => setAdding(false));
  };
  /** Pairs `computer` again: its link's sheet, for its card alone, or the
   * app's pairing screen. */
  const pairAgain = (computer: ReachedComputer) => {
    if (roster.kind !== "link") return add();
    onProblem(undefined);
    setKnocks(undefined);
    setPairs(computer);
    setAdding(true);
  };
  /** Asks a computer only let in here, at the address its pairing came
   * from, with no link: its sheet shows the code at once. */
  const knock = (knocked: Knocked) => {
    onProblem(undefined);
    setPairs(undefined);
    setKnocks(knocked);
    setAdding(true);
  };
  // Opened to pair a computer again, as a window of it asks (`AwayWindow`):
  // its card's own, once.
  const [target, navigate] = useAtom(settingsTargetAtom);
  const askedAgain = "page" in target ? target.pairAgain : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per ask, as its card's press
  useEffect(() => {
    if (askedAgain === undefined) return;
    const record = records.find((each) => each.computer.id === askedAgain);
    if (!record) return;
    navigate({ page: "connections" });
    pairAgain(record.computer);
  }, [askedAgain, records]);

  // Asked here, in the page that stays: a card is gone before its answer comes.
  const unpairAll = (entry: ComputerEntry) =>
    side ? Promise.all(entry.devices.map((device) => side.devices.unpair(device.id))) : undefined;
  /** Remove ends both ways: its session here, having asked that computer to
   * end this one's pairing there, and each of its pairings here. */
  const remove = ({ entry, name }: Extract<Asked, { kind: "remove" }>) => {
    setAsked(undefined);
    onProblem(undefined);
    setLeaving((was) => ({ ...was, [entry.id]: true }));
    const over = () => setLeaving(({ [entry.id]: _over, ...rest }) => rest);
    const added = entry.record !== undefined && roster.kind !== "none" ? roster : undefined;
    // Its ask said so: what waited for it goes back into its boxes first.
    if (added) waitingBack(entry.id);
    Promise.all([added?.remove(entry.id), unpairAll(entry)])
      .finally(over)
      .then(
        ([removed]) => {
          // What the person may still have to do there, in Remove's last words.
          const words =
            removed && removedWords(removed, name, added?.kind === "link" ? "computer" : "device");
          if (words) sayRemoved({ message: words });
        },
        (cause: unknown) => sayRemoved(problemOf(cause), "error"),
      );
  };
  const unpair = (entry: ComputerEntry) => {
    setAsked(undefined);
    onProblem(undefined);
    unpairAll(entry)?.catch((cause: unknown) => onProblem(problemOf(cause)));
  };
  const revoke = (device: PairedDevice) => {
    setAsked(undefined);
    onProblem(undefined);
    side?.devices.unpair(device.id).catch((cause: unknown) => onProblem(problemOf(cause)));
  };
  const turn = (id: string, on: boolean) => {
    if (roster.kind !== "link") return;
    onProblem(undefined);
    setTurning((was) => ({ ...was, [id]: true }));
    roster
      .turn(id, on)
      .catch((cause: unknown) => onProblem(problemOf(cause)))
      .finally(() => setTurning(({ [id]: _done, ...rest }) => rest));
  };

  /** Connect or Disconnect, where this device can open it: none for the
   * page's own computer, or where the device keeps no roster (a browser). */
  const openOf = (entry: ComputerEntry, name: string): Turned | undefined => {
    if (roster.kind === "none" || entry.id === here?.computer.id) return undefined;
    const { record } = entry;
    const standing = record && present(record, asking, false).standing.kind;
    // Unpaired there, or another answering at its address: off until paired again.
    const ended = standing === "unpaired" || standing === "another";
    const checked = record !== undefined && !record.computer.off && !ended;
    // On a phone, don't present a Disconnect button that permanently removes the
    // computer; Remove lives in the "…" menu, and Connect appears only to pair again.
    if (roster.kind === "pairing" && checked) return undefined;
    return {
      checked,
      busy: turning[entry.id] === true,
      onChange: (on) => {
        if (!on) return turn(entry.id, false);
        if (roster.kind === "pairing") return add();
        if (!record) {
          // Only let in here: asked where Tailscale said it came from.
          const from = latest(entry.devices)?.from;
          return from === undefined ? add() : knock({ peer: from, name, expects: entry.id });
        }
        if (ended) return pairAgain(record.computer);
        turn(entry.id, true);
      },
    };
  };
  const atName = held.all.find((each) => each.computer.id === at.computer)?.computer.name;
  /** The computer Settings is at, as the page's words name it. */
  const there = atHere ? "this computer" : (atName ?? "that computer");
  /** Whether a computer may open this one, the computer the person sits
   * at, for any computer but this one: Revoke access, or Allow access. */
  const accessOf = (entry: ComputerEntry, name: string): Access | undefined => {
    if (!side || !atHere || entry.id === here?.computer.id) return undefined;
    const allowed = entry.devices.length > 0;
    /** Allowed in Matter's window here, for a computer added here: that
     * computer is handed a link of this one's to add it back, with no
     * sheet. Any other card is let in already, a pairing of its own here. */
    const back = entry.record !== undefined && roster.kind === "link" ? roster : undefined;
    if (!allowed && !back) return undefined;
    const allow = () => {
      if (!back) return;
      onProblem(undefined);
      setLetting((was) => ({ ...was, [entry.id]: true }));
      back
        .letIn(entry.id)
        .catch((cause: unknown) => onProblem(problemOf(cause)))
        .finally(() => setLetting(({ [entry.id]: _done, ...rest }) => rest));
    };
    return {
      allowed,
      // Allowing makes a link, which pairs only through the forward.
      unavailable:
        allowed || (side.view?.ok && side.reached.forwarding)
          ? undefined
          : "Turn on Remote access first.",
      busy: !allowed && letting[entry.id] === true,
      onChange: (on) => (on ? allow() : setAsked({ kind: "unpair", entry, name })),
    };
  };
  /** A card's name: as its connection says it now where it is added here,
   * else as its pairing here names it. */
  const nameOf = ({ record, devices }: ComputerEntry) => {
    if (record)
      return (
        held.all.find((each) => each.computer.id === record.computer.id)?.computer.name ??
        record.computer.name
      );
    const pairing = latest(devices);
    return pairing ? shownDeviceName(pairing) : "";
  };
  /** A computer as a question about it names it: its name, and where another
   * computer has that name too, its host, else its ID. */
  const askedAs = (entry: ComputerEntry, name: string): string => {
    const hostOf = ({ record, devices }: ComputerEntry) =>
      record ? new URL(record.computer.origin).hostname : latest(devices)?.from;
    const same = [...computers, ...letIn].filter(
      (each) => each.id !== entry.id && nameOf(each) === name,
    );
    const taken =
      same.length > 0 || (here?.computer.id !== entry.id && here?.computer.name === name);
    if (!taken) return name;
    const host = hostOf(entry);
    return host !== undefined && same.every((each) => hostOf(each) !== host)
      ? `${name} (${host})`
      : `${name} (${entry.id})`;
  };
  const stateOf = (device: PairedDevice, connected = device.connected) =>
    connected ? "Connected" : deviceLine(device, now);
  /** The rows under the computers' cards: at another computer the page's
   * own computer, with no Remove, then each computer let in there, one row
   * for its pairings (one Remove ends them all); then each phone. */
  const rows = [
    ...(own && !atHere
      ? [<PhoneRow key={own.id} device={own} state="This computer" onRemove={undefined} />]
      : []),
    ...(atHere ? [] : letIn).flatMap((entry) => {
      const device = latest(entry.devices);
      if (!device) return [];
      const name = shownDeviceName(device);
      return [
        <PhoneRow
          key={entry.id}
          device={device}
          state={stateOf(
            device,
            entry.devices.some(({ connected }) => connected),
          )}
          onRemove={() => setAsked({ kind: "unpair", entry, name })}
        />,
      ];
    }),
    ...phones.map((device) => (
      <PhoneRow
        key={device.id}
        device={device}
        state={device.id === side?.devices.here ? "This device" : stateOf(device)}
        onRemove={() => setAsked({ kind: "revoke", device })}
      />
    )),
  ];

  return (
    <>
      {/* The network's one line is the device's: a try doesn't change it. */}
      {records.some((record) => present(record, asking, false).offline) && (
        <p className="computers-offline" role="status">
          {OFFLINE.said} {OFFLINE.check}
        </p>
      )}
      {side ? (
        <HeldWhileAway>
          <div className="connections-this">
            <ThisComputerCard
              // In the hand the page's head names the computer it is at.
              title={atHere ? "This computer" : hand ? undefined : (atName ?? "Computer")}
              own={atHere}
              named={atHere ? undefined : atName}
              reached={side.reached}
              on={side.on}
              {...setUp}
            />
          </div>
        </HeldWhileAway>
      ) : (
        !listsComputers && at.away
      )}
      {listsComputers && (
        <div className="connections-computers">
          <SettingsCard
            title="Computers"
            {...(roster.kind === "none" || hand
              ? {}
              : {
                  action: (
                    <Button size="sm" variant="ghost" icon={<NavIcon name="add" />} onClick={add}>
                      Add a computer
                    </Button>
                  ),
                })}
          >
            {!hand && (
              <p className="connections-lead">
                {roster.kind === "pairing"
                  ? "Work on your computers from this phone."
                  : "Work on your other computers from this one."}
              </p>
            )}
            {listed.kind === "loading" ? (
              <ListState tone="loading">Loading computers…</ListState>
            ) : listed.kind === "unreadable" && computers.length === 0 ? (
              <div className="computers-none">
                <ProblemNotice problem={listed.problem} />
              </div>
            ) : computers.length === 0 ? (
              <p className="computers-none">
                {roster.kind === "link" ? "No other computers yet." : "No computers yet."}
              </p>
            ) : (
              computers.map((entry) => {
                const name = nameOf(entry);
                return (
                  <ComputerCard
                    key={entry.id}
                    entry={entry}
                    name={name}
                    asking={asking}
                    link={link}
                    now={now}
                    removing={leaving[entry.id] === true}
                    open={openOf(entry, name)}
                    access={accessOf(entry, name)}
                    onRemove={() => setAsked({ kind: "remove", entry, name })}
                    onProblem={onProblem}
                  />
                );
              })
            )}
          </SettingsCard>
        </div>
      )}
      {side && (
        <HeldWhileAway>
          <div className="connections-phones">
            <SettingsCard
              title={atHere ? "Phones" : "Devices"}
              action={
                !hand && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<NavIcon name="add" />}
                    busy={side.link.asking}
                    disabled={!side.view?.ok || !side.reached.forwarding}
                    onClick={() => side.link.pair("Pair a phone")}
                  >
                    {side.link.asking ? "Making a link…" : "Pair a phone"}
                  </Button>
                )
              }
            >
              {/* Pair a phone is off until the forward is: said, as a disabled button shows no tooltip. */}
              {!hand &&
                side.reached.reach !== undefined &&
                "kind" in side.reached.reach &&
                (side.reached.reach.kind === "step" || side.reached.reach.kind === "command") &&
                side.reached.turn?.running !== true && (
                  <p className="computers-none">Turn on Remote access to pair a phone.</p>
                )}
              {side.view === undefined ? (
                <ListState tone="loading">
                  {atHere ? "Loading phones…" : "Loading devices…"}
                </ListState>
              ) : !side.view.ok ? (
                <div className="computers-none">
                  <ProblemNotice problem={side.view.problem} />
                </div>
              ) : rows.length === 0 ? (
                <p className="computers-none">{atHere ? "No phones yet." : "No devices yet."}</p>
              ) : (
                rows
              )}
            </SettingsCard>
          </div>
        </HeldWhileAway>
      )}
      {side?.link.linkLeft}
      {hand && (roster.kind !== "none" || side) && (
        <WindowDock
          label="Connections"
          lead={{
            label: "Add a computer or phone",
            quiet: true,
            busy: side?.link.asking,
            onSelect: () => setChoosing(true),
          }}
        />
      )}
      {choosing && (
        <AddWhich
          onComputer={roster.kind === "none" ? undefined : add}
          onPhone={side ? () => side.link.pair("Pair a phone") : undefined}
          phoneOff={
            side?.view?.ok && side.reached.forwarding ? undefined : "Turn on Remote access first."
          }
          onClose={() => setChoosing(false)}
        />
      )}
      {problem && <ProblemNotice problem={problem} />}
      {asked && (
        <Confirmation
          asked={asked}
          askedAs={asked.kind === "revoke" ? asked.device.name : askedAs(asked.entry, asked.name)}
          roster={roster}
          hereName={here?.computer.name}
          there={atHere ? undefined : there}
          records={records}
          helpers={listed.kind === "read" ? listed.helpers : undefined}
          onRemove={remove}
          onUnpair={unpair}
          onRevoke={revoke}
          onCancel={() => setAsked(undefined)}
        />
      )}
      {adding && roster.kind === "link" && (
        <AddComputerSheet
          computers={roster}
          {...(pairs ? { pairs } : {})}
          {...(knocks ? { knocks } : {})}
          onClose={() => {
            setAdding(false);
            setPairs(undefined);
            setKnocks(undefined);
          }}
        />
      )}
      {side?.link.sheets}
    </>
  );
}

/** In the hand, what Add a computer or phone asks first: which of the two. */
function AddWhich({
  onComputer,
  onPhone,
  phoneOff,
  onClose,
}: {
  onComputer: (() => void) | undefined;
  onPhone: (() => void) | undefined;
  /** Why a phone can't be paired now. */
  phoneOff: string | undefined;
  onClose(): void;
}) {
  const title = useId();
  const then = (act: () => void) => () => {
    onClose();
    act();
  };
  return (
    <ModalBackdrop label="Close Add a computer or phone" onClose={onClose}>
      <ModalPanel width="medium" className="connections-add" aria-labelledby={title}>
        <h2 id={title} className="matter-confirm-title">
          Add a computer or phone
        </h2>
        <div className="matter-hand-rows">
          {onComputer && (
            <HandRow
              icon={<Icon name="laptop" />}
              name="Add a computer"
              onClick={then(onComputer)}
            />
          )}
          {onPhone && (
            <HandRow
              icon={<Icon name="devices" />}
              name="Pair a phone"
              line={phoneOff}
              disabled={phoneOff !== undefined}
              onClick={then(onPhone)}
            />
          )}
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}

/** What it asks before a computer's Remove, Revoke access (a computer's
 * Remove at another computer), and a phone's Remove: a computer's Remove with the subagents at work on it
 * there where it is added here, and what waits for it; else its pairing
 * here ending. */
function Confirmation({
  asked,
  askedAs,
  roster,
  hereName,
  there,
  records,
  helpers,
  onRemove,
  onUnpair,
  onRevoke,
  onCancel,
}: {
  asked: Asked;
  /** What it asks about, as the question names it. */
  askedAs: string;
  roster: Roster;
  /** The computer the person sits at, by name, where this page runs on one. */
  hereName: string | undefined;
  /** The computer Settings is at, by name, where it isn't the one the person sits at. */
  there: string | undefined;
  records: readonly ComputerRecord[];
  helpers: Readonly<Record<string, number>> | undefined;
  onRemove(asked: Extract<Asked, { kind: "remove" }>): void;
  onUnpair(entry: ComputerEntry): void;
  onRevoke(device: PairedDevice): void;
  onCancel(): void;
}) {
  if (asked.kind === "revoke")
    return (
      <ConfirmModal
        title={`Remove ${askedAs}?`}
        body={
          <p>
            It can't open Matter again until it is paired again. What Matter's phone app kept of
            conversations there goes the next time it tries {there ?? "this computer"}, or after
            seven days.
          </p>
        }
        destructive
        confirmLabel="Remove"
        onConfirm={() => onRevoke(asked.device)}
        onCancel={onCancel}
      />
    );
  const { entry, name } = asked;
  const target = there ?? hereName ?? "this computer";
  const unpairLine = `${name} can't open Matter on ${target} until paired again.`;
  if (asked.kind === "unpair")
    return (
      <ConfirmModal
        // Its row's word at another computer, its card's menu's here.
        title={
          there !== undefined
            ? `Remove ${askedAs}?`
            : askedAs === name
              ? `Revoke ${name}'s access?`
              : `Revoke access for ${askedAs}?`
        }
        body={<p>{unpairLine}</p>}
        destructive
        confirmLabel={there === undefined ? "Revoke access" : "Remove"}
        onConfirm={() => onUnpair(entry)}
        onCancel={onCancel}
      />
    );
  const record = entry.record;
  const waiting = waitingOn(entry.id);
  return (
    <ConfirmModal
      title={`Remove ${askedAs}?`}
      body={
        <p>
          {record
            ? removeAsk(
                name,
                roster.kind === "pairing" ? "pairing" : "link",
                helpers?.[entry.id] ?? 0,
                records.find((each) => each.computer.id === entry.id)?.reach?.kind === "connected"
                  ? "answers"
                  : "away",
              ).line
            : unpairLine}
          {/* Remove unpairs it here too: let in, it says so. */}
          {record && entry.devices.length > 0 && ` ${name} can no longer open ${target}.`}
          {record && waiting.count > 0 && ` ${waitingWords(waiting)}`}
        </p>
      }
      destructive
      confirmLabel="Remove"
      onConfirm={() => onRemove(asked)}
      onCancel={onCancel}
    />
  );
}
