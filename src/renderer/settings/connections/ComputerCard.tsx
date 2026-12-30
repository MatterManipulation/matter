import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import {
  ActionMenu,
  Button,
  ConfirmModal,
  HandRow,
  type MenuAction,
  RenameField,
  SettingRow,
  Tooltip,
  useActionMenu,
  useInHand,
  usePopoverMenu,
} from "@matter/ui";
import { ComputerGlyph } from "@matter/ui/host";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import {
  type Behind,
  connectedShort,
  type ReachedComputer,
  updateAsk,
} from "../../../contract/computers.ts";
import {
  COMPUTER_ICON_LABELS,
  COMPUTER_ICONS,
  type ComputerIcon as ComputerIconKind,
} from "../../../sdk/computer-icons.ts";
import { type Problem, problemOf } from "../../../sdk/errors.ts";
import { Icon } from "../../../ui/icons.tsx";
import { WaitingWords } from "../../../ui/waiting.tsx";
import { type Asking, present } from "../../computer-presentation.ts";
import {
  behindFailed,
  behindNow,
  type ComputerRecord,
  pressUpdate,
} from "../../shell/computers.ts";
import { connectionsAtom } from "../../shell/registry.tsx";
import { openSettingsAtom, SHOWN_NOW } from "../../shell/settings.ts";
import { useTrying } from "../../use-trying.ts";
import { deviceLine } from "../device-line.ts";
import type { AddsByLink } from "./AddComputerSheet.tsx";
import { type ComputerEntry, latest } from "./cards.ts";
import { ComputerIcon } from "./IconPicker.tsx";

/** A card's Connect or Disconnect, where it is offered: whether this
 * device opens that computer now, and what a press does (`ConnectionsPage`
 * decides both). */
export interface Turned {
  readonly checked: boolean;
  readonly disabled?: boolean;
  readonly busy?: boolean;
  onChange(on: boolean): void;
}

/** Whether a computer may open this one, in its card's menu: Revoke access where it may, else Allow access, which is
 * unavailable for `unavailable`'s reason (`ConnectionsPage` decides). */
export interface Access {
  readonly allowed: boolean;
  readonly unavailable?: string | undefined;
  readonly busy?: boolean;
  onChange(allow: boolean): void;
}

/**
 * One computer's card: its icon (which opens the icon picker while connected),
 * its name (renamed in place from the menu while connected), one line of where
 * it stands, Connect or Disconnect where this device can open it (`open`), and
 * its "…" menu: Rename… and Change icon… while connected, Update or Update
 * this computer where a press can work, Revoke access or Allow access where
 * offered (`access`), then Remove. Its line is the roster's words where it is
 * added here (`present`), its host left to its name's hover, and Not
 * connected where this device doesn't open it. A line under it says where
 * that computer can open this one (`access`). Removing, it says so and
 * offers nothing. In the hand it is one press, which opens the menu with all
 * of that in it: Try now, Connect or Disconnect, and its icons.
 */
export function ComputerCard({
  entry,
  name,
  asking,
  link,
  now,
  removing,
  open,
  access,
  onRemove,
  onProblem,
}: {
  entry: ComputerEntry;
  name: string;
  asking: Asking;
  /** Matter's window's roster, which alone updates a computer. */
  link: AddsByLink | undefined;
  now: number;
  removing: boolean;
  open?: Turned | undefined;
  access?: Access | undefined;
  onRemove(): void;
  onProblem(problem: Problem | undefined): void;
}) {
  const { record } = entry;
  const connection = record?.connection;
  const live = connection?.state.kind === "live" ? connection : undefined;
  const icon = connection?.computer.icon ?? record?.computer.icon;
  const platform = live?.computer.platform;
  const canRename =
    !removing && live !== undefined && typeof live.matter.computers?.rename === "function";
  const canPickIcon =
    !removing &&
    live !== undefined &&
    live.computer.icon !== undefined &&
    typeof live.matter.computers?.icon === "function";
  const [renaming, setRenaming] = useState(false);
  /** The rename field ended by a key, so the keyboard goes back to "…". */
  const byKey = useRef(false);
  const hand = useInHand();
  const iconMenu = usePopoverMenu(!canPickIcon);
  const more = useActionMenu({ disabled: removing || renaming });
  useEffect(() => {
    if (!canRename) setRenaming(false);
  }, [canRename]);
  useEffect(() => {
    if (renaming || !byKey.current) return;
    byKey.current = false;
    more.state.button.current?.focus();
  }, [renaming, more.state.button]);

  const trying = useTrying(record);
  const shown = record ? present(record, asking, trying) : undefined;
  const update = useUpdate(record, shown?.standing, link, onProblem);
  const pairing = latest(entry.devices);
  // Unpaired there, or another at its address: its words say why Connect pairs again.
  const ended = shown?.standing.kind === "unpaired" || shown?.standing.kind === "another";
  const line: ReactNode = removing ? (
    <WaitingWords>Removing</WaitingWords>
  ) : access?.busy ? (
    <WaitingWords>Allowing access</WaitingWords>
  ) : open && !open.checked && !ended ? (
    "Not connected"
  ) : shown ? (
    // Offline, the page's one line says it for every computer it explains.
    shown.offline ? undefined : shown.waits ? (
      <WaitingWords>{shown.line}</WaitingWords>
    ) : shown.standing.kind === "connected" ? (
      connectedShort(shown.standing.platform)
    ) : (
      shown.line
    )
  ) : pairing?.connected ? (
    "Connected"
  ) : pairing ? (
    deviceLine(pairing, now)
  ) : undefined;
  const doneRename = (next: string | null, keyed: boolean) => {
    byKey.current = keyed;
    setRenaming(false);
    if (next === null || !live) return;
    onProblem(undefined);
    live.matter.computers.rename(next).catch((cause: unknown) => onProblem(problemOf(cause)));
  };
  const pickIcon = (next: ComputerIconKind) => {
    if (!live) return;
    onProblem(undefined);
    live.matter.computers.icon(next).catch((cause: unknown) => onProblem(problemOf(cause)));
  };
  const accessAct = accessOf(access);
  const lets = access?.allowed === true;
  const label = (
    <span
      className={record?.computer.off ? "connections-name connections-off" : "connections-name"}
    >
      {name}
    </span>
  );
  if (hand) {
    const said = (
      <>
        {line}
        {lets && !removing && <span className="connections-lets">Can open this computer</span>}
      </>
    );
    const reachIt = [
      ...(shown?.tryNow
        ? [{ label: "Try now", icon: "reload" as const, onSelect: shown.tryNow }]
        : []),
      ...(open
        ? [
            {
              label: open.checked ? "Disconnect" : "Connect",
              icon: open.checked ? ("away" as const) : ("link" as const),
              disabled: open.disabled || open.busy,
              onSelect: () => open.onChange(!open.checked),
            },
          ]
        : []),
      ...(update.action ? [{ ...update.action, icon: "arrowUp" as const }] : []),
    ];
    const itself = [
      ...(canRename
        ? [{ label: "Rename", icon: "pencil" as const, onSelect: () => setRenaming(true) }]
        : []),
      ...(canPickIcon
        ? [
            {
              kind: "submenu" as const,
              label: "Change icon",
              icon: "laptop" as const,
              groups: [
                COMPUTER_ICONS.map((kind) => ({
                  kind: "choice" as const,
                  label: COMPUTER_ICON_LABELS[kind],
                  checked: kind === icon,
                  onSelect: () => pickIcon(kind),
                })),
              ],
            },
          ]
        : []),
    ];
    const letIn = accessAct ? [{ ...accessAct, icon: "access" as const }] : [];
    return (
      <>
        <HandRow
          {...(renaming || removing ? {} : more.button)}
          icon={icon ? <ComputerGlyph icon={icon} /> : <Icon name="desktop" />}
          name={
            renaming ? (
              <RenameField name={name} label={`${name}'s name`} onDone={doneRename} />
            ) : (
              name
            )
          }
          // What to check is read whole; where it stands is one line.
          {...(lets || (shown && shown.standing.kind !== "connected") ? { note: said } : { line })}
        />
        <ActionMenu
          menu={more}
          label={name}
          groups={[
            reachIt,
            itself,
            [...letIn, { label: "Remove", icon: "delete", danger: true, onSelect: onRemove }],
          ]}
        />
        {update.modal}
      </>
    );
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a card of rows, named by its computer; a fieldset is each row's own.
    <div className="connections-computer" role="group" aria-label={name}>
      <SettingRow
        icon={
          <ComputerIcon
            id={entry.id}
            name={name}
            icon={icon}
            platform={platform}
            menu={canPickIcon ? iconMenu : undefined}
            onPick={canPickIcon ? pickIcon : undefined}
          />
        }
        name={
          renaming ? (
            <RenameField
              name={name}
              label={`${name}'s name`}
              className="connections-rename-field"
              onDone={doneRename}
            />
          ) : (
            // Its full name on hover, and where it is added, its address's host.
            <Tooltip
              label={record ? `${name} · ${new URL(record.computer.origin).hostname}` : name}
            >
              {label}
            </Tooltip>
          )
        }
        {...(line === undefined ? {} : { description: line })}
        {...(lets && !removing ? { note: "Can open this computer" } : {})}
      >
        {!renaming && !removing && shown?.tryNow && (
          <Button size="sm" variant="ghost" aria-label={`Try ${name} now`} onClick={shown.tryNow}>
            Try now
          </Button>
        )}
        {!renaming && open && <Connect name={name} turned={open} removing={removing} />}
        {!renaming && !removing && (
          <More
            menu={more}
            name={name}
            rename={canRename ? { label: "Rename…", onSelect: () => setRenaming(true) } : undefined}
            changeIcon={
              canPickIcon
                ? { label: "Change icon…", onSelect: () => iconMenu.setOpen(true) }
                : undefined
            }
            update={update.action}
            access={accessAct}
            onRemove={onRemove}
          />
        )}
      </SettingRow>
      {update.modal}
    </div>
  );
}

/** Revoke access, or Allow access, as its menu
 * offers it: none while an allow runs, whose wait the card's line says. */
const accessOf = (access: Access | undefined): MenuAction | undefined =>
  access === undefined || access.busy
    ? undefined
    : access.allowed
      ? { label: "Revoke access", onSelect: () => access.onChange(false) }
      : {
          label: "Allow access",
          disabled: access.unavailable,
          onSelect: () => access.onChange(true),
        };

/** Connect, or Disconnect where this device opens it: as wide as its word. */
function Connect({ name, turned, removing }: { name: string; turned: Turned; removing: boolean }) {
  const word = turned.checked ? "Disconnect" : "Connect";
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={`${word} ${name}`}
      disabled={removing || turned.disabled === true}
      busy={turned.busy === true}
      onClick={() => turned.onChange(!turned.checked)}
    >
      {word}
    </Button>
  );
}

function More({
  menu,
  name,
  rename,
  changeIcon,
  update,
  access,
  onRemove,
}: {
  menu: ReturnType<typeof useActionMenu>;
  name: string;
  rename: MenuAction | undefined;
  changeIcon: MenuAction | undefined;
  /** Update or Update this computer, where a press can work. */
  update: MenuAction | undefined;
  /** Revoke access, or Allow access. */
  access: MenuAction | undefined;
  onRemove(): void;
}) {
  const identity = [...(rename ? [rename] : []), ...(changeIcon ? [changeIcon] : [])];
  return (
    <>
      <Tooltip label="More">
        <Button
          {...menu.button}
          size="sm"
          variant="ghost"
          icon={<Icon name="more" />}
          aria-label={`More for ${name}`}
        />
      </Tooltip>
      <ActionMenu
        menu={menu}
        label={`More for ${name}`}
        groups={[
          ...(identity.length > 0 ? [identity] : []),
          ...(update ? [[update]] : []),
          [...(access ? [access] : []), { label: "Remove", danger: true, onSelect: onRemove }],
        ]}
      />
    </>
  );
}

/** What a press of Update shows first: the releases it asks from and to,
 * and the agents working there, read just before. */
interface Asked {
  readonly from: string;
  readonly to: string;
  readonly working: number;
}

/**
 * A computer's own action for another release, in its menu: Update where a
 * press can work there, which first reads again how many agents are working
 * there and asks, Cancel first; Update this computer where this computer is
 * the older one, which opens Settings at what updates it (its Restart or
 * Install). None where a press can't work: its line says
 * what to do instead. Only Matter's window (`link`) updates.
 */
function useUpdate(
  record: ComputerRecord | undefined,
  standing: ReturnType<typeof present>["standing"] | undefined,
  link: AddsByLink | undefined,
  onProblem: (problem: Problem | undefined) => void,
): { action?: MenuAction; modal: ReactNode } {
  const registry = useContext(RegistryContext);
  const openSettings = useAtomSet(openSettingsAtom);
  const here = useAtomValue(connectionsAtom).here;
  const [reading, setReading] = useState(false);
  const [asked, setAsked] = useState<Asked>();
  if (!record || !link || standing?.kind !== "outdated" || !standing.behind) return { modal: null };
  const computer: ReachedComputer = record.computer;
  const { behind } = standing;
  if (behind.older === "here")
    return {
      action: {
        label: "Update this computer",
        onSelect: () =>
          openSettings({
            target: { page: "about", setting: "version" },
            on: here ? { computer: here.computer.id } : SHOWN_NOW,
          }),
      },
      modal: null,
    };
  if (behind.older !== "there" || behind.press.kind !== "ready") return { modal: null };
  /** Read again as it is pressed: what the card says is what is there now. */
  const ask = async () => {
    onProblem(undefined);
    setReading(true);
    let now: Behind | null;
    try {
      now = await link.behind(computer.id);
    } catch (cause) {
      // Its line says an unpairing itself; anything else is said here too.
      if (!behindFailed(registry, computer.id, cause)) onProblem(problemOf(cause));
      return;
    } finally {
      setReading(false);
    }
    if (now?.older === "there" && now.press.kind === "ready" && now.there !== undefined)
      return setAsked({ from: now.there, to: now.here, working: now.press.working });
    // It changed: its line says what it is now.
    behindNow(registry, computer.id, now);
  };
  const update = ({ from, to }: Asked) => {
    setAsked(undefined);
    pressUpdate(registry, link, computer.id, from, to).catch((cause: unknown) =>
      onProblem(problemOf(cause)),
    );
  };
  return {
    ...(reading ? {} : { action: { label: "Update", onSelect: () => void ask() } }),
    modal: asked && (
      <ConfirmModal
        title={updateAsk(computer.name, asked.to, asked.working).title}
        body={<p>{updateAsk(computer.name, asked.to, asked.working).line}</p>}
        confirmLabel="Update"
        onConfirm={() => update(asked)}
        onCancel={() => setAsked(undefined)}
      />
    ),
  };
}
