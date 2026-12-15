import { useAtomValue } from "@effect/atom-react/Hooks";
import * as Atom from "effect/reactivity/Atom";
import { useCallback, useState } from "react";
import { toast } from "sonner";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { problemOf } from "../sdk/errors.ts";
import type { UpdateReady } from "../sdk/updates.ts";
import { type Device, updatesOf } from "./bridges.ts";
import { type ReadyOn, readyOnOffers } from "./MatterUpdates.tsx";
import { addedAtom, factsAtom } from "./shell/computers.ts";
import { quarkChangesAtom, updatesAtom } from "./shell/facts.ts";
import { connectionsAtom } from "./shell/registry.tsx";
import type { OpensOn } from "./shell/settings.ts";
import { asksFirst, UpdateAllSheet } from "./UpdateAllSheet.tsx";
import { waitingUpdates } from "./UpdatesCard.tsx";
import type { usePersonOpens } from "./use-person-opens.ts";

const NONE_READY: readonly ReadyOn[] = [];

/** On a page with no computer of its own (a phone's), what each computer it
 * holds says is ready to restart into, in the page's order: none of one away
 * or under its Update's press, whose own line says where it stands. A page
 * with a computer of its own says that one's alone (`updateOffers`). */
const readyElsewhereAtom = Atom.make((get): readonly ReadyOn[] => {
  const held = get(connectionsAtom);
  if (held.here) return NONE_READY;
  const facts = get(factsAtom);
  return held.all.flatMap(({ computer, state }) => {
    if (state.kind !== "live" || facts[computer.id]?.pressed) return [];
    const ready = get(updatesAtom(computer.id))?.ready;
    return ready ? [{ computer: computer.id, name: computer.name, version: ready.version }] : [];
  });
});

/**
 * Updates as the page offers them: the quarks' waiting on this computer and
 * the review the person takes them through, and Matter's own, which
 * restarts or installs it here, asking first which other computers update
 * too (`UpdateAllWhenAsked`); on a page with none, each connected computer's
 * ready one, which opens Settings → About there (`elsewhere`).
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
  const readyElsewhere = useAtomValue(readyElsewhereAtom);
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
  const elsewhere = readyOnOffers(readyElsewhere, (computer) =>
    showSettings({ target: { page: "about", setting: "version" }, on: { computer } }),
  );
  return {
    matterUpdates,
    elsewhere,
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
