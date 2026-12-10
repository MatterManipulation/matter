import { useAtomValue } from "@effect/atom-react/Hooks";
import { ConfirmModal } from "@matter/ui";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { PageUpdatesView } from "../contract/channels.ts";
import { type Computer, restartAsk } from "../contract/computers.ts";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { problemOf } from "../sdk/errors.ts";
import { isIpcFailure } from "../sdk/ipc-failure.ts";
import type { UpdateReady } from "../sdk/updates.ts";
import { COMPUTER_DIDNT_ANSWER } from "../ui/conversation/unknown-outcome.ts";
import { type Device, type UpdatesBridge, updatesOf } from "./bridges.ts";
import { notSent, pageLife } from "./reach.ts";
import { addedAtom } from "./shell/computers.ts";
import { quarkChangesAtom, updatesAtom } from "./shell/facts.ts";
import type { OpensOn } from "./shell/settings.ts";
import { asksFirst, UpdateAllSheet } from "./UpdateAllSheet.tsx";
import { waitingUpdates } from "./UpdatesCard.tsx";
import type { usePersonOpens } from "./use-person-opens.ts";

/**
 * Updates as the page offers them: the quarks' waiting on this computer and
 * the review the person takes them through, and Matter's own, which
 * restarts or installs it here, asking first which other computers update
 * too (`UpdateAllWhenAsked`).
 */
export function useUpdates({
  device,
  own,
  ownId,
  opens: { showSettings },
  atHere,
}: {
  device: Device;
  /** The page's own computer's bridge, if it has one. */
  own: DesktopBridge | undefined;
  ownId: string;
  opens: ReturnType<typeof usePersonOpens>;
  atHere: OpensOn;
}) {
  const quarkChanges = useAtomValue(quarkChangesAtom(ownId));
  const matterUpdates = useAtomValue(updatesAtom(ownId));
  // With other computers added, Restart asks first which of them update too.
  const others = useAtomValue(addedAtom);
  const [updatingAll, setUpdatingAll] = useState<string>();
  const [applying, setApplying] = useState(false);
  const updatesWaiting = quarkChanges ? waitingUpdates(quarkChanges) : [];
  const updates = updatesWaiting.length;
  /** Settings → Quarks with the updates' card for `quarkIds`, the review the person takes them through. */
  const reviewUpdates = useCallback(
    (quarkIds: readonly string[]) =>
      showSettings({ target: { page: "quarks", updates: quarkIds }, on: atHere }),
    [showSettings, atHere],
  );
  const reviewUpdate = useCallback((quarkId: string) => reviewUpdates([quarkId]), [reviewUpdates]);
  /** The quarks whose marketplace offers an update not on its way, which a window that can't run offers. */
  const updatable = new Set(
    updatesWaiting.filter((quark) => quark.update).map((quark) => quark.id),
  );
  const toastError = (cause: unknown) => toast.error(problemOf(cause).message);
  // Taking an update shows at once, in the mark's menu and Settings, and a
  // second press does nothing; a refusal gives the button back. It carries
  // the update shown, which main refuses once it isn't what's ready.
  const restartInto = (shown: UpdateReady) => {
    setApplying(true);
    own?.updates.apply(shown).catch((cause: unknown) => {
      setApplying(false);
      toastError(cause);
    });
  };
  const apply = () => {
    const shown = matterUpdates?.ready;
    if (applying || !shown) return;
    if (device.computers.kind === "link" && asksFirst(shown, others))
      return setUpdatingAll(shown.version);
    restartInto(shown);
  };
  // Leaving test builds restarts Matter too, shown and refused as Restart is.
  const leaveTestBuilds = () => {
    if (applying || !own) return;
    setApplying(true);
    updatesOf(own)
      .leaveTestBuilds()
      .catch((cause: unknown) => {
        setApplying(false);
        toastError(cause);
      });
  };
  // Taken here, it restarts or installs Matter on this computer's own window;
  // another page restarts a computer with `useRestartThere`.
  const updateActions = {
    ...(device.inApp && own ? { apply, leaveTestBuilds } : {}),
    download: () => void own?.updates.download().catch(toastError),
  };
  return {
    matterUpdates,
    others,
    updatingAll,
    setUpdatingAll,
    applying,
    setApplying,
    updatesWaiting,
    updates,
    reviewUpdates,
    reviewUpdate,
    updatable,
    updateActions,
  };
}

/** Asks which other computers update too, once Restart was pressed with some added. */
export function UpdateAllWhenAsked({
  device,
  own,
  updates: { updatingAll, setUpdatingAll, others, setApplying },
}: {
  device: Device;
  own: DesktopBridge | undefined;
  updates: ReturnType<typeof useUpdates>;
}) {
  return updatingAll !== undefined && device.computers.kind === "link" ? (
    <UpdateAllSheet
      release={updatingAll}
      computers={others}
      roster={device.computers}
      // Refused, the sheet says why in place: no notice over it.
      onRestart={async () => {
        if (!own) throw new Error("No computer of this page's own to restart");
        setApplying(true);
        try {
          await own.updates.apply({ version: updatingAll, how: "restart" });
        } catch (cause) {
          setApplying(false);
          throw cause;
        }
      }}
      onClose={() => setUpdatingAll(undefined)}
    />
  ) : null;
}

/** How long a restart asked of another computer reads as restarting while
 * that computer is quiet: past it, still away, the page says it isn't
 * reachable. A restart is back in seconds; one that opens the home's files
 * afresh takes longer. */
export const RESTART_BACK_MS = 120_000;

/** Whether a restart asked of a computer failed with words that computer
 * sent, or that say it was never sent (`COMPUTER_AWAY`): any other ending
 * (its socket gone with the request, `COMPUTER_DIDNT_ANSWER`, or the
 * page's connection closed) is the quiet the restart itself makes. */
const heardOrUnsent = (cause: unknown): boolean =>
  isIpcFailure(cause) && cause.code !== undefined && cause.code !== COMPUTER_DIDNT_ANSWER;

/**
 * Restart into the update ready on a computer, from a page that isn't that
 * computer's own window: only while the update ready is a restart (an
 * install is done on the computer). A press asks at once (`restartAsk`),
 * Cancel first, and the agents working there join its words once read, so
 * a slow connection never leaves the press unanswered; only a yes asks that
 * computer to restart into exactly the version shown, and from then it
 * reads as restarting. That computer going quiet is what a restart looks
 * like, however the request ends unanswered: it reads as restarting until
 * that version isn't ready there any more, or it answers again after going
 * away, or `RESTART_BACK_MS` passed, when, still away, the page says it
 * isn't reachable. Words that computer sent (a refusal), or that the request
 * never left (`COMPUTER_AWAY`), give the button back and say why. Its state
 * is the computer's whose pages hold it.
 */
export function useRestartThere({
  computer,
  away,
  view,
  updates,
}: {
  /** That computer: none while the page doesn't hold it. */
  computer: Pick<Computer, "id" | "name"> | undefined;
  /** Whether the page's connection to it is away. */
  away: boolean;
  view: PageUpdatesView | undefined;
  /** That computer's bridge: none while the page doesn't hold it. */
  updates: UpdatesBridge | undefined;
}): { restarting: boolean; restart?: () => void; modal: ReactNode } {
  const [asked, setAsked] = useState<{ readonly to: string; readonly working: number }>();
  /** The restart a yes asked: into which version, of which computer, and
   * whether that computer has gone away since. */
  const [taken, setTaken] = useState<{
    readonly version: string;
    readonly of: Pick<Computer, "id" | "name">;
    readonly quiet: boolean;
  }>();
  const ready = view?.ready;
  const restarting =
    taken !== undefined && ready?.how === "restart" && ready.version === taken.version;
  const toastError = (cause: unknown) => void toast.error(problemOf(cause).message);
  /** Away as it is now, for the deadline set at the press. */
  const awayNow = useRef(away);
  awayNow.current = away;
  // Gone quiet, then back: it answers again, and its view says how it stands.
  // Done (that version not ready there now), nothing is waited for.
  useEffect(() => {
    if (!taken) return;
    if (!restarting) setTaken(undefined);
    else if (away && !taken.quiet) setTaken({ ...taken, quiet: true });
    else if (!away && taken.quiet) setTaken(undefined);
  }, [taken, restarting, away]);
  const version = taken?.version;
  const of = taken?.of;
  useEffect(() => {
    if (version === undefined || !of) return;
    return pageLife.after(RESTART_BACK_MS, () => {
      setTaken((now) => (now?.version === version ? undefined : now));
      if (awayNow.current) toast.error(notSent(of).message);
    });
    // Once per restart asked: its deadline runs from the yes.
  }, [version, of]);
  if (!updates || !computer || ready?.how !== "restart") return { restarting, modal: null };
  const to = ready.version;
  const ask = () => {
    if (asked || restarting) return;
    setAsked({ to, working: 0 });
    // Unread, the question keeps to what always holds: what runs there
    // stops. A connection that can't answer this fails the restart itself,
    // which says why.
    updates.working().then(
      (working) => setAsked((now) => (now?.to === to ? { to, working } : now)),
      () => {},
    );
  };
  const restart = (version: string) => {
    setAsked(undefined);
    setTaken({ version, of: computer, quiet: false });
    updates.restart(version).catch((cause: unknown) => {
      if (!heardOrUnsent(cause)) return;
      setTaken((now) => (now?.version === version ? undefined : now));
      toastError(cause);
    });
  };
  return {
    restarting,
    restart: ask,
    modal: asked && (
      <ConfirmModal
        title={restartAsk(computer.name, asked.to, asked.working).title}
        body={<p>{restartAsk(computer.name, asked.to, asked.working).line}</p>}
        confirmLabel="Restart"
        onConfirm={() => restart(asked.to)}
        onCancel={() => setAsked(undefined)}
      />
    ),
  };
}
