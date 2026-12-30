// A quark's window with no list, in the hand: the head is the window's own,
// beside its body, and its view can have the whole of the page (`useFullPage`).
import { useFullPage } from "@matter/ui";
import { useState } from "react";
import { box, drawBoard, find, frame } from "../phone-page/drawn.tsx";
import "../../../src/renderer/index.css";

let show: (as: { full: boolean; bare: boolean }) => void = () => {};
function Whole({ bare }: { bare: boolean }) {
  useFullPage(bare, () => {});
  return null;
}
drawBoard(() => {
  const [{ full, bare }, set] = useState({ full: false, bare: false });
  show = set;
  return (
    <div data-view="" style={{ flex: 1 }}>
      {full && <Whole bare={bare} />}
    </div>
  );
});

Object.assign(window, {
  home: () => find(".nucleus-panel[data-fills]") !== null,
  ready: async () => {
    while (!find("[data-view]") || !find(".hand-head")) await frame();
  },
  /** The head, its … and the view, once what moves has landed. */
  look: async (as: { full: boolean; bare: boolean }) => {
    show(as);
    await new Promise((done) => setTimeout(done, 300));
    const header = find(".floating-window-header") as HTMLElement;
    return {
      head: { ...box(header), shown: getComputedStyle(header).visibility === "visible" },
      more: box(find('.hand-head [aria-haspopup="menu"]')),
      name: box(find(".hand-head-name")),
      view: box(find("[data-view]")),
      room: getComputedStyle(find("[data-view]") as HTMLElement).getPropertyValue(
        "--matter-head-room",
      ),
    };
  },
});
