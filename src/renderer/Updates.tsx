import { useAtomValue } from "@effect/atom-react/Hooks";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { problemOf } from "../sdk/errors.ts";
import type { UpdateReady } from "../sdk/updates.ts";
import { type Device, updatesOf } from "./bridges.ts";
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
  // Taking one restarts or installs Matter on the computer: its window's alone.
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
