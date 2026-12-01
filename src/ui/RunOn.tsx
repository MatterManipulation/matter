import { useContext } from "react";
import { ComputerGlyph } from "./ComputerMark.tsx";
import type { DraftPlace } from "./conversation/draft-place.ts";
import { isOnItsWay, retargetDraft, useOnItsWay } from "./conversation/outbox.ts";
import { WindowRouteContext } from "./location.tsx";
import { MenuField } from "./menu.tsx";
import { QuarkPeersContext } from "./scope.tsx";

const NO_DRAFT: DraftPlace = { kind: "new", installation: "", draft: "" };
/** The window's own computer, among the choices. */
const OWN = "";

/**
 * Where something the person makes here runs: the window's computer, and
 * each other computer reached now that runs this quark at the same source,
 * each with its icon. Choosing one
 * shows this view there with no params (what it had picked here is that
 * computer's to ask again), and moves the unsent words and quotes of the
 * message box named `draft` (a `NewConversation`'s) into that computer's,
 * after what it holds; its files stay, and Matter says so. It can't change
 * while that box's message is on its way, its first send included. With one
 * computer, or on a view that needs params, it draws nothing.
 */
export function RunOn({ draft }: { draft?: string }) {
  const peers = useContext(QuarkPeersContext);
  const route = useContext(WindowRouteContext);
  const owner = peers?.owner;
  const place: DraftPlace =
    draft && owner ? { kind: "new", installation: owner.installation, draft } : NO_DRAFT;
  const going = useOnItsWay(owner?.computer ?? "", place);
  // A computer away is listed, at its last read, and runs nothing.
  const others =
    peers?.all.filter(
      (peer) =>
        peer.computer !== owner?.computer && !peers.unreached.some((each) => each.on === peer.on),
    ) ?? [];
  const view = route?.location?.view;
  if (!peers || !owner || !others.length || view === undefined || !peers.opensEmpty(view))
    return null;
  const choose = (on: string) => {
    const to = others.find((peer) => peer.on === on);
    if (!to) return;
    if (draft) {
      // Checked again as it moves: a send that began since keeps its words.
      if (isOnItsWay(owner.computer, place)) return;
      const { left } = retargetDraft(
        { computer: owner.computer, place },
        { computer: to.computer, place: { kind: "new", installation: to.installation, draft } },
      );
      if (left > 0)
        peers.say(`${left === 1 ? "A file" : `${left} files`} stayed with ${owner.name}.`);
    }
    to.navigate({ view, params: {} });
  };
  return (
    <MenuField
      label="Run on"
      size="sm"
      value={OWN}
      disabled={going}
      options={[
        { value: OWN, label: owner.name, look: <ComputerGlyph icon={owner.icon} /> },
        ...others.map((peer) => ({
          value: peer.on,
          label: peer.name,
          look: <ComputerGlyph icon={peer.icon} />,
        })),
      ]}
      onChange={choose}
    />
  );
}
