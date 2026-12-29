// Matter's page with Board's window, its view holding a
// sheet open (the kit's ModalBackdrop and ModalPanel, as a quark uses them):
// what the window's head opens over it, in a real browser.
import { ModalBackdrop, ModalPanel } from "@matter/ui";
import { drawBoard, frame } from "../phone-page/drawn.tsx";
import "../../../src/renderer/index.css";

/** Board's place, with New board's form open over it until it is closed. */
function Home() {
  return (
    <ModalBackdrop onClose={() => document.body.setAttribute("data-sheet-closed", "")}>
      <ModalPanel width="medium" aria-label="New board">
        <p>New board</p>
      </ModalPanel>
    </ModalBackdrop>
  );
}
drawBoard(Home);

const centre = (element: Element) => {
  const box = element.getBoundingClientRect();
  return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
};
const items = () => [
  ...document.querySelectorAll<HTMLElement>(
    '[role="menu"][aria-label^="More for"] [role="menuitem"]',
  ),
];

Object.assign(window, {
  /** Once the sheet is open in the window, the head's More opened over it:
   * each item's centre, and whether a hit there finds the item itself. */
  opened: async () => {
    while (!document.querySelector('[role="dialog"][aria-label="New board"]')) await frame();
    const more = () => document.querySelector<HTMLButtonElement>('button[aria-label^="More for"]');
    while (!more()) await frame();
    more()?.click();
    while (items().length < 2) await frame();
    // Past the menu's entrance.
    for (let at = 0; at < 20; at++) await frame();
    return items().map((item) => {
      const at = centre(item);
      const hit = document.elementFromPoint(at.x, at.y);
      return { label: item.textContent, ...at, hitsItem: hit !== null && item.contains(hit) };
    });
  },
  /** After a real press: whether the sheet is still open and the menu gone. */
  after: async () => {
    for (let at = 0; at < 10; at++) await frame();
    return {
      sheet: document.querySelector('[role="dialog"][aria-label="New board"]') !== null,
      closedBySheet: document.body.hasAttribute("data-sheet-closed"),
      menu: items().length > 0,
    };
  },
});
