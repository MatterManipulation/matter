import { useAtomSet, useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Button, ModalBackdrop, ModalPanel } from "@matter/ui";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { workingOf } from "../agent/bridge.ts";
import { problemOf } from "../sdk/errors.ts";
import { preference } from "../sdk/preferences.ts";
import { WaitingWords } from "../ui/waiting.tsx";
import { downloadPage, MATTER_SITE } from "../updates/site.ts";
import type { Device } from "./bridges.ts";
import { BringInButton } from "./changed-quark.tsx";
import { reviewRequests } from "./review-request.ts";
import { agentViewOfAtom } from "./shell/agent.ts";
import { quarkActivityAtom } from "./shell/facts.ts";
import { agentPreferencesAtom } from "./shell/preferences.ts";
import { type OpensOn, openSettingsAtom } from "./shell/settings.ts";
import {
  applyPlan,
  discardReviews,
  type Group,
  type Item,
  type PickUpdates,
  type Progress,
  readPlan,
} from "./update-plan.ts";

export const updateStatus = {
  running: "Updating…",
  review: "Review updates",
  failed: "Updates need attention",
};

type Ask = (on: OpensOn, draft: string) => void;
const trouble = (why: string) => {
  toast.error(why);
};

function ComputerUpdates({
  group,
  checked,
  progress,
  toggle,
  open,
  about,
  ask,
}: {
  group: Group;
  checked: (item: Item) => boolean;
  progress: ReadonlyMap<Item, Progress> | undefined;
  toggle: (item: Item) => void;
  open: (url: string) => void;
  /** Settings → About of this group's computer, which restarts it. */
  about: () => void;
  ask: Ask;
}) {
  const { id, items, name, problems } = group;
  const agent = useAtomValue(agentViewOfAtom(id));
  const activity = useAtomValue(quarkActivityAtom(id));
  const settings = useAtomValue(agentPreferencesAtom(id));
  const matter = items.find((item) => checked(item) && item.action.kind === "matter")?.action;
  const quarks = items.flatMap((item) =>
    item.action.kind === "quark" && checked(item) ? [item.action] : [],
  );
  const affected =
    matter?.kind === "matter"
      ? group.connection
        ? workingOf(agent, activity)
        : matter.working
      : workingOf(
          null,
          activity.filter(({ owner }) => quarks.some((q) => q.installation === owner.installation)),
        );
  const onAsk = (draft: string) => ask({ computer: group.id }, draft);
  return (
    <section className="update-all-computer">
      <h3>
        {name}
        {group.here && <span> · This computer</span>}
      </h3>
      {!progress && affected > 0 && (
        <p className="updates-card-reason" role="status">
          {affected === 1 ? "1 agent" : `${affected} agents`} will be interrupted. Running commands
          will stop.{" "}
          {!settings || !group.connection
            ? "Matter can’t tell whether work will resume."
            : preference(settings, "resume") === "ask"
              ? "After restart, choose Continue in each chat you want to resume."
              : "Interrupted chats will continue automatically after restart."}
        </p>
      )}
      {!items.length && !problems.length && <p>Up to date</p>}
      <ul className="updates-card-rows">
        {items.map((item) => {
          const { action, title, key } = item;
          const changes = action.kind === "quark" ? action.review.changes : undefined;
          const status =
            progress?.get(item) ?? (progress && action.kind !== "manual" ? "Skipped" : undefined);
          const note =
            typeof status === "object"
              ? status.error
              : !status && action.kind !== "engine"
                ? item.note
                : undefined;
          return (
            <li className="updates-card-row" key={key}>
              <label className="updates-card-pick">
                <input
                  className="matter-checkbox"
                  type="checkbox"
                  aria-label={`${title} on ${name}`}
                  checked={checked(item)}
                  disabled={!!progress || action.kind === "manual"}
                  onChange={() => toggle(item)}
                />
                <span className="updates-card-name">
                  {title}
                  {action.kind === "engine" && item.note && <small> · {item.note}</small>}
                </span>
              </label>
              <span className="updates-card-version" role="status">
                {typeof status === "string" ? status : item.version}
              </span>
              {note && (
                <p
                  className="updates-card-note"
                  data-danger={typeof status === "object" ? "" : undefined}
                >
                  {note}
                </p>
              )}
              {action.kind === "manual" && action.download && (
                <p className="updates-card-note">
                  <Button variant="link" onClick={() => open(downloadPage(MATTER_SITE))}>
                    Open download page
                  </Button>
                </p>
              )}
              {action.kind === "manual" && action.about && (
                <p className="updates-card-note">
                  <Button variant="link" aria-label={`Open About on ${name}`} onClick={about}>
                    Open About
                  </Button>
                </p>
              )}
              {action.kind === "manual" && action.changed && !progress && (
                <p className="updates-card-note">
                  <BringInButton quark={action.changed} onAsk={onAsk} />
                </p>
              )}
              {changes && !progress && (
                <>
                  {changes.permissionsAdded.length > 0 && (
                    <p className="updates-card-note" data-warn="">
                      New allowed actions ·{" "}
                      {changes.permissionsAdded.map((p) => p.title).join(", ")}
                    </p>
                  )}
                  {changes.permissionsRemoved.length > 0 && (
                    <p className="updates-card-note">
                      Removed actions · {changes.permissionsRemoved.map((p) => p.title).join(", ")}
                    </p>
                  )}
                  {changes.diff && (
                    <p className="updates-card-note">
                      <Button
                        variant="link"
                        aria-label={`See what changed in ${title}`}
                        onClick={() => {
                          if (changes.diff) open(changes.diff);
                        }}
                      >
                        See changes
                      </Button>
                    </p>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
      {problems.map((problem) => (
        <p key={problem} className="updates-card-reason" role="alert">
          {problem}
        </p>
      ))}
      {!progress && quarks.length > 0 && (
        <Button variant="link" onClick={() => onAsk(reviewRequests(quarks.map((q) => q.review)))}>
          Ask Matter to check the code
        </Button>
      )}
    </section>
  );
}

export function UpdateAllSheet({
  device,
  initial,
  hidden,
  onHide,
  onClose,
  onStatus,
  ask,
}: {
  device: Device;
  initial: PickUpdates;
  hidden: boolean;
  onHide: () => void;
  onClose: () => void;
  onStatus: (status: keyof typeof updateStatus | undefined) => void;
  ask: Ask;
}) {
  const registry = useContext(RegistryContext);
  const openSettings = useAtomSet(openSettingsAtom);
  const heading = useId();
  const [read, refresh] = useState({ pick: initial, skip: new Set<string>() });
  const [groups, setGroups] = useState<Group[]>();
  const [left, setLeft] = useState(new Set<Item>());
  const [progress, setProgress] = useState<Map<Item, Progress>>();
  const [running, setRunning] = useState(false);
  const run = useRef<AbortController | undefined>(undefined);
  const held = useRef<Group[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    void readPlan(registry, device, read.pick, controller.signal).then((result) => {
      if (controller.signal.aborted) return discardReviews(result, trouble);
      held.current = result;
      setLeft(
        new Set(
          result.flatMap((g) =>
            g.items.filter(
              (item) =>
                (!g.connection && item.action.kind === "matter") ||
                read.skip.has(`${g.id}/${item.key}`),
            ),
          ),
        ),
      );
      setGroups(result);
    });
    return () => {
      controller.abort();
      run.current?.abort();
      discardReviews(held.current, trouble);
      held.current = [];
    };
  }, [registry, device, read]);

  const checked = (item: Item) => item.action.kind !== "manual" && !left.has(item);
  const items = groups?.flatMap((group) => group.items) ?? [];
  const selected = items.filter(checked);
  const restarts =
    groups?.filter((g) =>
      g.items.some(
        (i) => i.action.kind === "matter" && i.action.ready.how === "restart" && checked(i),
      ),
    ) ?? [];
  const quarks = selected.some((item) => item.action.kind === "quark");
  const split =
    restarts.length > 0 &&
    groups?.some(
      (g) => g.connection && g.items.some((i) => i.action.kind === "matter" && !checked(i)),
    );
  const failed = progress && [...progress.values()].some((value) => typeof value === "object");
  useEffect(() => {
    if (hidden && progress && !running && !failed) onClose();
  }, [hidden, progress, running, failed, onClose]);
  const close = running ? onHide : onClose;
  const check = () => {
    setGroups(undefined);
    setProgress(undefined);
    onStatus(undefined);
    const skip = new Set<string>();
    for (const g of groups ?? [])
      for (const item of g.items)
        if (left.has(item) || progress?.get(item) === "Updated") skip.add(`${g.id}/${item.key}`);
    refresh({ pick: "check", skip });
  };
  const start = async () => {
    if (!groups || run.current || !selected.length) return;
    const controller = new AbortController();
    run.current = controller;
    held.current = [];
    const chosen = groups.map((g) => ({
      ...g,
      items: g.items.filter((i) => checked(i) || i.action.kind === "manual"),
    }));
    discardReviews(
      groups.map((g) => ({ ...g, items: g.items.filter((i) => !checked(i)) })),
      trouble,
    );
    setRunning(true);
    onStatus("running");
    const result = new Map<Item, Progress>(selected.map((item) => [item, "Queued"]));
    setProgress(new Map(result));
    try {
      await applyPlan(registry, chosen, controller.signal, (item, status) => {
        result.set(item, status);
        setProgress(new Map(result));
      });
    } finally {
      run.current = undefined;
      setRunning(false);
      onStatus([...result.values()].some((v) => typeof v === "object") ? "failed" : undefined);
    }
  };
  if (hidden) return null;
  return (
    <ModalBackdrop onClose={close} label="Close updates">
      <ModalPanel
        className="matter-confirm-modal update-all-sheet"
        width="medium"
        aria-labelledby={heading}
      >
        <div className="update-all-head">
          <h2 className="matter-confirm-title" id={heading}>
            Updates
          </h2>
          {groups && !running && (
            <Button variant="link" onClick={check}>
              {failed ? "Review again" : "Check again"}
            </Button>
          )}
        </div>
        <div className="matter-confirm-body">
          {!groups ? (
            <p role="status">
              <WaitingWords>Checking updates</WaitingWords>
            </p>
          ) : !groups.length ? (
            <p>No connected computers.</p>
          ) : (
            groups.map((g) => (
              <ComputerUpdates
                key={g.id}
                group={g}
                checked={checked}
                progress={progress}
                toggle={(item) =>
                  setLeft((prev) => {
                    const next = new Set(prev);
                    if (!next.delete(item)) next.add(item);
                    return next;
                  })
                }
                open={(url) =>
                  void device
                    .openExternal(url)
                    .catch((cause: unknown) => trouble(problemOf(cause).message))
                }
                about={() => {
                  close();
                  openSettings({
                    target: { page: "about", setting: "version" },
                    on: { computer: g.id },
                  });
                }}
                ask={(on, draft) => {
                  onHide();
                  ask(on, draft);
                  onStatus("review");
                }}
              />
            ))
          )}
        </div>
        {(restarts.length > 0 || quarks) && !progress && (
          <p className="update-all-restart">
            {restarts.length === 0
              ? "Updated quarks will restart."
              : restarts.length === 1
                ? `Matter will restart on ${restarts[0]?.name}.`
                : restarts.some((g) => g.here)
                  ? "Matter will restart on the other computers first, then on this one."
                  : "Matter will restart on the selected computers."}
            {split && " Computers on different versions can’t connect until they match."}
          </p>
        )}
        <div className="matter-confirm-actions">
          <Button onClick={close} data-modal-initial-focus="">
            {running ? "Hide" : progress || !selected.length ? "Close" : "Later"}
          </Button>
          {!progress && selected.length > 0 && (
            <Button variant="primary" onClick={() => void start()}>
              {left.size || items.length !== selected.length
                ? `Update ${selected.length}`
                : "Update everything"}
            </Button>
          )}
        </div>
      </ModalPanel>
    </ModalBackdrop>
  );
}
