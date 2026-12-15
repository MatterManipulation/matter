// A window's pill on a narrow page beside the system's buttons, as a narrow
// desktop window draws it: what stands beside its title, and how much of it shows.
import { createRoot } from "react-dom/client";
import { Toaster, toast } from "sonner";
import { NotificationCard } from "../../../src/renderer/NotificationCard.tsx";
import {
  type WindowActions as FrameActions,
  ShownWindow,
  WindowContents,
} from "../../../src/renderer/ShownWindow.tsx";
import "../../../src/renderer/index.css";

const noop = () => {};
let aboutClicks = 0;
let closeClicks = 0;
const acts: FrameActions = {
  change: noop,
  raise: noop,
  focusEntered: noop,
  minimize: noop,
  toggleFocus: noop,
  close: () => {
    closeClicks += 1;
  },
  navigate: noop,
  about: () => {
    aboutClicks += 1;
  },
  showOn: noop,
  swap: { start: noop, move: noop, finish: noop, cancel: noop, keyDown: noop },
  showAsks: () => noop,
};

const NOTICE_TOP = { top: "var(--notice-top)" };

const page = document.body.appendChild(document.createElement("div"));
page.className = "app-root";
page.dataset.compact = "";
page.style.cssText = "position:fixed;inset:0;--matter-font-display:sans-serif";
createRoot(page).render(
  <>
    <WindowContents.Provider value={() => <p>A note</p>}>
      <ShownWindow
        compact
        keys={{}}
        id="quark:notes"
        title="Notes · Trip to Lisbon"
        tabs={["quark:notes"]}
        titles={{ "quark:notes": { quark: "Notes", place: "Trip to Lisbon" } }}
        active
        inSight
        band={100}
        tiled
        zoomed={false}
        hidden={false}
        flashing={false}
        geometry={{ x: 0, y: 0, width: innerWidth, height: 700 }}
        // The mark at the row's start, and the system's buttons at its end.
        header={{ start: 73, end: 129 }}
        sidebarCollapsed={false}
        sidebarWidth={undefined}
        endPanelCollapsed={false}
        endPanelWidth={undefined}
        back={undefined}
        quark="notes"
        actions={acts}
      />
    </WindowContents.Provider>
    <NotificationCard
      from="Notes"
      title="Saved note"
      iconUrl={undefined}
      top={56}
      label="Notice"
      onOpen={noop}
      onDismiss={noop}
      onGone={noop}
    />
    <Toaster
      theme="dark"
      position="top-center"
      offset={NOTICE_TOP}
      mobileOffset={NOTICE_TOP}
      expand
      richColors
    />
  </>,
);

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
const box = (element: Element | null) => {
  const at = element?.getBoundingClientRect();
  return (
    at && {
      top: at.top,
      bottom: at.bottom,
      left: at.left,
      right: at.right,
      width: at.width,
      height: at.height,
    }
  );
};

Object.assign(window, {
  scenes: async () => {
    while (!document.querySelector(".window-pill-place")) await frame();
    for (let at = 0; at < 12; at++) await frame();
    const header = document.querySelector(".floating-window-header");
    const title = document.querySelector<HTMLButtonElement>(
      '[aria-label="More for Notes · Trip to Lisbon"]',
    );
    const place = document.querySelector(".window-pill-place");
    const words = document.querySelector(".window-pill-words");
    const head = {
      width: innerWidth,
      line: header && getComputedStyle(header, "::after").content,
      cut: place ? place.scrollWidth - place.clientWidth : null,
      title: box(title),
      words: box(words),
      chevron: box(title?.querySelector("svg:last-of-type") ?? null),
    };

    // Sheet open with a toast showing at 360 px: the toast stays visible above
    // the sheet, a non-asking notification card still hides, pressing the toast
    // leaves the sheet open, and the sheet's rows remain usable.
    toast("Note copied to clipboard", { duration: Number.POSITIVE_INFINITY });
    while (!document.querySelector("[data-sonner-toast]")) await frame();
    // Wait for Sonner's 400 ms enter transform transition to settle at --notice-top.
    await new Promise((resolve) => setTimeout(resolve, 450));
    for (let at = 0; at < 4; at++) await frame();
    title?.click();
    while (!document.querySelector(".window-sheet")) await frame();
    await new Promise((resolve) => setTimeout(resolve, 250));
    for (let at = 0; at < 4; at++) await frame();

    const toastEl = document.querySelector<HTMLElement>("[data-sonner-toast]");
    const toastBox = box(toastEl);
    const rows = [...document.querySelectorAll<HTMLElement>(".window-sheet .matter-action")];
    const firstRow = rows[0] ?? null;
    const firstRowBox = box(firstRow);
    const noticeCard = document.querySelector('[aria-label="Notice"]');
    const toastVisible = toastEl?.checkVisibility({ visibilityProperty: true }) ?? false;
    const notificationHidden = !(noticeCard?.checkVisibility({ visibilityProperty: true }) ?? true);
    const toastHitEl = toastBox
      ? document.elementFromPoint(
          toastBox.left + toastBox.width / 2,
          toastBox.top + toastBox.height / 2,
        )
      : null;
    const toastHit = !!toastHitEl?.closest("[data-sonner-toast]");

    // Interacting with the toast (e.g. starting a swipe) must not close the sheet.
    toastEl?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    for (let at = 0; at < 3; at++) await frame();
    const sheetStaysOpenAfterToastPress = document.querySelector(".window-sheet") !== null;

    const firstRowHit =
      !!firstRowBox &&
      !!document
        .elementFromPoint(
          firstRowBox.left + firstRowBox.width / 2,
          firstRowBox.top + firstRowBox.height / 2,
        )
        ?.closest(".matter-action");
    firstRow?.click();
    for (let at = 0; at < 3; at++) await frame();
    const rowActed = aboutClicks + closeClicks > 0;
    const sheet = {
      toastVisible,
      toastOnTop: toastHit,
      notificationHidden,
      toastBox,
      firstRowBox,
      sheetStaysOpenAfterToastPress,
      firstRowHit,
      rowActed,
    };

    // Two toasts at once at 360 px: both expanded, stacked without overlap, both readable.
    toast("Second notice", { duration: Number.POSITIVE_INFINITY });
    while (document.querySelectorAll("[data-sonner-toast]").length < 2) await frame();
    await new Promise((resolve) => setTimeout(resolve, 450));
    for (let at = 0; at < 4; at++) await frame();
    const stacked = [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]")].map(
      (each) => {
        const titleEl = each.querySelector<HTMLElement>("[data-title]");
        return {
          text: each.textContent?.trim(),
          expanded: each.dataset.expanded,
          box: box(each),
          titleOpacity: titleEl ? getComputedStyle(titleEl).opacity : null,
        };
      },
    );

    return { ...head, sheet, stacked };
  },
});
