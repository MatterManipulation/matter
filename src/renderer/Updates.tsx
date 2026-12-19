import { useAtomValue } from "@effect/atom-react/Hooks";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { DesktopBridge } from "../sdk/desktop.ts";
import { problemOf } from "../sdk/errors.ts";
import { type Device, updatesOf } from "./bridges.ts";
import { quarkChangesAtom, updatesAtom } from "./shell/facts.ts";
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
  const [leaving, setLeaving] = useState(false);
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
    applying: leaving,
    updateActions: {
      review,
      check: () => show("check"),
      ...(device.inApp && own
        ? {
            apply: showUpdates,
            leaveTestBuilds: () => {
              setLeaving(true);
              updatesOf(own)
                .leaveTestBuilds()
                .catch((cause: unknown) => {
                  setLeaving(false);
                  error(cause);
                });
            },
          }
        : {}),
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
