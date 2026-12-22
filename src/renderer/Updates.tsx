import { useAtomValue } from "@effect/atom-react/Hooks";
import { ConfirmModal } from "@matter/ui";
import { type ReactNode, useEffect, useEffectEvent, useState } from "react";
import { toast } from "sonner";
import { workingOf } from "../agent/bridge.ts";
import { type Computer, restartAsk, unpressed } from "../contract/computers.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { problemOf } from "../sdk/errors.ts";
import { isIpcFailure } from "../sdk/ipc-failure.ts";
import type { UpdatesView } from "../sdk/updates.ts";
import { COMPUTER_DIDNT_ANSWER } from "../ui/conversation/unknown-outcome.ts";
import type { Device, UpdatesBridge } from "./bridges.ts";
import { notSent, pageLife } from "./reach.ts";
import { agentViewOfAtom } from "./shell/agent.ts";
import { quarkActivityAtom, quarkChangesAtom, updatesAtom } from "./shell/facts.ts";
import type { OpensOn } from "./shell/settings.ts";
import { UpdateAllSheet, updateStatus } from "./UpdateAllSheet.tsx";
import {
  type PickUpdates,
  REVIEW_AFTER_RESTART,
  updateCountAtom,
  updatesLabel,
  waitingUpdates,
} from "./update-plan.ts";

/** All entry points share one review and the same in-flight work. Closing
 * a running sheet hides it, so the person can answer a waiting agent. */
export function useUpdates({
  device,
  own,
  ownId,
}: {
  device: Device;
  own: DesktopBridge | undefined;
  ownId: string;
}) {
  const snapshot = useAtomValue(quarkChangesAtom(ownId));
  const version = useAtomValue(updatesAtom(ownId))?.version;
  const count = useAtomValue(updateCountAtom);
  const [pick, setPick] = useState<PickUpdates>();
  const [hidden, hide] = useState(false);
  const [status, setStatus] = useState<keyof typeof updateStatus>();
  const show = (choice: PickUpdates) => {
    setPick((now) => now ?? choice);
    hide(false);
  };
  useEffect(() => {
    if (!version || !device.inApp) return;
    try {
      const expected = localStorage.getItem(REVIEW_AFTER_RESTART);
      localStorage.removeItem(REVIEW_AFTER_RESTART);
      if (expected === version) setPick("check");
    } catch {
      /* The mark still offers updates without window storage. */
    }
  }, [version, device.inApp]);
  const review = (computer: string, ids: readonly string[]) => show({ computer, ids });
  const reviewUpdates = (ids: readonly string[]) => review(ownId, ids);
  const showUpdates = () => show("all");
  const error = (cause: unknown) => toast.error(problemOf(cause).message);
  return {
    pick,
    hidden,
    hide,
    setStatus,
    close: () => {
      setPick(undefined);
      setStatus(undefined);
      hide(false);
    },
    label: status ? updateStatus[status] : count ? updatesLabel(count) : undefined,
    showUpdates,
    reviewUpdates,
    reviewUpdate: (id: string) => reviewUpdates([id]),
    updatable: new Set(
      snapshot
        ? waitingUpdates(snapshot)
            .filter((q) => q.update)
            .map((q) => q.id)
        : [],
    ),
    applying: false,
    updateActions: {
      review,
      check: () => show("check"),
      ...(device.inApp && own ? { apply: showUpdates } : {}),
      download: () => void own?.updates.download().catch(error),
    },
  };
}

export function UpdateAllWhenAsked({
  device,
  ask,
  updates,
}: {
  device: Device;
  ask(on: OpensOn, draft?: string): void;
  updates: ReturnType<typeof useUpdates>;
}) {
  const { pick, hidden, hide, setStatus, close } = updates;
  return pick ? (
    <UpdateAllSheet
      device={device}
      initial={pick}
      hidden={hidden}
      onHide={() => hide(true)}
      onClose={close}
      onStatus={setStatus}
      ask={ask}
    />
  ) : null;
}

/** How long a restart asked of another computer reads as restarting while
 * that computer is quiet: still away after it, the page says so. */
export const RESTART_BACK_MS = 120_000;

/** Whether that computer refused, or the request never left: any other
 * failure is the quiet the restart itself makes. */
const refusedOrUnsent = (cause: unknown): boolean =>
  isIpcFailure(cause) && cause.code !== undefined && cause.code !== COMPUTER_DIDNT_ANSWER;

type Named = Pick<Computer, "id" | "name">;

function RestartQuestion({
  computer,
  to,
  onConfirm,
  onCancel,
}: {
  computer: Named;
  to: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const working = workingOf(
    useAtomValue(agentViewOfAtom(computer.id)),
    useAtomValue(quarkActivityAtom(computer.id)),
  );
  const { title, line } = restartAsk(computer.name, to, working);
  return (
    <ConfirmModal
      title={title}
      body={<p>{line}</p>}
      confirmLabel="Restart"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

/** Restart into the update ready on a computer, from a page with no Matter
 * window (a phone, a paired browser). From the yes it reads as restarting
 * until that version isn't ready there any more, that computer is back from
 * away, or `RESTART_BACK_MS` passed. */
export function useRestartThere({
  computer,
  away,
  view,
  updates,
}: {
  computer: Named | undefined;
  away: boolean;
  view: UpdatesView | undefined;
  /** None where this page doesn't offer that computer's restart. */
  updates: UpdatesBridge | undefined;
}): { restarting: boolean; restart?: () => void; modal?: ReactNode } {
  /** The version the question names. */
  const [asked, setAsked] = useState<string>();
  /** The restart a yes asked, and whether that computer went away since. */
  const [taken, setTaken] = useState<{ to: string; of: Named; quiet: boolean }>();
  const ready = view?.ready?.how === "restart" ? view.ready.version : undefined;
  const restarting = taken !== undefined && ready === taken.to;
  const late = useEffectEvent((of: Named) => {
    setTaken(undefined);
    if (away) toast.error(notSent(of).message);
  });
  useEffect(() => {
    if (!taken) return;
    if (!restarting || (!away && taken.quiet)) setTaken(undefined);
    else if (away && !taken.quiet) setTaken({ ...taken, quiet: true });
  }, [taken, restarting, away]);
  const { to, of } = taken ?? {};
  useEffect(() => {
    if (to && of) return pageLife.after(RESTART_BACK_MS, () => late(of));
  }, [to, of]);
  if (!updates || !computer || !ready) return { restarting };
  const restart = (version: string) => {
    const refused = (why: string) => {
      setTaken((now) => (now?.to === version ? undefined : now));
      toast.error(why);
    };
    setAsked(undefined);
    setTaken({ to: version, of: computer, quiet: false });
    updates.restart(version).then(
      (took) => took || refused(unpressed("busy", version)),
      (cause) => refusedOrUnsent(cause) && refused(problemOf(cause).message),
    );
  };
  return {
    restarting,
    restart: () => setAsked(ready),
    modal: asked && (
      <RestartQuestion
        computer={computer}
        to={asked}
        onConfirm={() => restart(asked)}
        onCancel={() => setAsked(undefined)}
      />
    ),
  };
}
