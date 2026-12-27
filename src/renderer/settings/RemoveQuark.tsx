import { useAtomValue } from "@effect/atom-react/Hooks";
import { RegistryContext } from "@effect/atom-react/RegistryContext";
import { Button, ConfirmModal, SettingRow } from "@matter/ui";
import { useContext, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { DesktopBridge, InstalledQuarkSummary } from "../../sdk/desktop.ts";
import { problemOf } from "../../sdk/errors.ts";
import { REMOVAL_TAKES } from "../../sdk/review.ts";
import { DataFolder } from "../DataFolder.tsx";
import { QuarkProblem } from "../QuarkProblem.tsx";
import { showOn } from "../shell/chooser.ts";
import { useComputerId, useConnection } from "../shell/connection.tsx";
import { quarkChangesAtom } from "../shell/facts.ts";
import { quarkAskedAtom, quarkRefusedAtom, removeQuarkAtom } from "../shell/quark-requests.ts";
import { useRequest } from "../shell/use-request.ts";

/** Remove, the last row of a quark's card on its own page in Settings, for a
 * quark the person added: one Matter ships can be turned off but not removed.
 * It asks first, with whether the quark's data goes too, and removes exactly
 * the installation that was asked about. */
export function RemoveQuark({
  quarkId,
  bridge,
  onRemoved,
  onAskToFix,
}: {
  quarkId: string;
  bridge: Pick<DesktopBridge, "quarks" | "machine">;
  onRemoved(): void;
  onAskToFix(problem: string): void;
}) {
  const computer = useComputerId();
  const connection = useConnection();
  const registry = useContext(RegistryContext);
  const quark = useAtomValue(quarkChangesAtom(computer))?.installed.find(
    (each) => each.id === quarkId,
  );
  /** The installation the person is asked about, as the dialog shows it, and
   * whether its data goes too: Remove acts on exactly that one. */
  const [asking, setAsking] = useState<{
    quark: InstalledQuarkSummary;
    data: "keep" | "delete";
  }>();
  const remove = useRequest(removeQuarkAtom(computer));
  // Asked and failed here are the page's, for this installation: shown again
  // on this page drawn anew, and not on another installed under the same ID.
  const place = `remove:${quark?.installation}` as const;
  const removing = useAtomValue(quarkAskedAtom).has(place);
  const problem = useAtomValue(quarkRefusedAtom).get(place);
  /** Whether this page is still the one shown, once main answers. */
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  if (!quark || quark.source.kind === "matter") return null;
  const removeAsked = async ({ quark, data }: NonNullable<typeof asking>) => {
    setAsking(undefined);
    const refused = await remove(
      { id: quark.id, installation: quark.installation, revision: quark.revision },
      data,
    );
    // Left meanwhile, the page they are on stays theirs.
    if (!refused && here.current) onRemoved();
  };
  return (
    <SettingRow
      name={`Remove ${quark.title}`}
      note={
        problem && (
          <QuarkProblem
            className="settings-notice"
            problem={problem}
            onAskToFix={() => onAskToFix(problem.message)}
          />
        )
      }
    >
      <Button
        size="sm"
        variant="danger"
        busy={removing}
        onClick={() => setAsking({ quark, data: "keep" })}
      >
        {removing ? "Removing…" : "Remove…"}
      </Button>
      {asking && (
        <ConfirmModal
          title={`Remove ${asking.quark.title}?`}
          destructive
          confirmLabel="Remove"
          onCancel={() => setAsking(undefined)}
          onConfirm={() => void removeAsked(asking)}
          body={
            <>
              <p className="confirm-rows-summary">{REMOVAL_TAKES}</p>
              {asking.quark.dataFolder && (
                <>
                  <label className="quarks-remove-data">
                    <input
                      className="matter-checkbox"
                      type="checkbox"
                      checked={asking.data === "delete"}
                      onChange={(event) =>
                        setAsking({ ...asking, data: event.target.checked ? "delete" : "keep" })
                      }
                    />
                    Also delete its data
                  </label>
                  <DataFolder
                    folder={asking.quark.dataFolder}
                    platform={bridge.machine}
                    onShow={(path) =>
                      connection &&
                      void showOn(registry, connection, path).catch((cause) =>
                        toast.error(problemOf(cause).message),
                      )
                    }
                  />
                </>
              )}
            </>
          }
        />
      )}
    </SettingRow>
  );
}
