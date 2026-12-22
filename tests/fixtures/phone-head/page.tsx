// A window's pill on a narrow page beside the system's buttons, as a narrow
// desktop window draws it: what stands beside its title, and how much of it shows.
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import { NotificationCard } from "../../../src/renderer/NotificationCard.tsx";
import {
  type WindowActions as FrameActions,
  ShownWindow,
  WindowContents,
} from "../../../src/renderer/ShownWindow.tsx";
import { sayRemoved } from "../../../src/renderer/shell/computers.ts";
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
const REMOVE_WARNING =
  "studio didn't confirm, so whether it still lists this device in its Settings → Connections isn't known: look there.";
const REMOVE_ERROR =
  "This phone couldn't keep its computers. Check that the phone has free space, then try again.";

const page = document.body.appendChild(document.createElement("div"));
page.className = "app-root";
page.dataset.compact = "";
page.style.cssText = "--matter-font-display:sans-serif";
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
const settle = async (ms = 450) => {
  await new Promise((resolve) => setTimeout(resolve, ms));
  for (let at = 0; at < 4; at++) await frame();
};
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
const centreHit = (element: Element | null) => {
  const at = element?.getBoundingClientRect();
  if (!at) return null;
  return document.elementFromPoint(at.left + at.width / 2, at.top + at.height / 2);
};
const pressAtCentre = (element: Element | null) => {
  const hit = centreHit(element);
  if (hit instanceof HTMLElement) hit.click();
  return hit;
};
const readToasts = () =>
  [...document.querySelectorAll<HTMLElement>("[data-sonner-toast]")].map((each) => {
    const titleEl = each.querySelector<HTMLElement>("[data-title]");
    const okBtn = [...each.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent?.trim() === "OK",
    );
    return {
      text: titleEl?.textContent?.trim() ?? each.textContent?.trim(),
      visible: each.checkVisibility({ visibilityProperty: true }),
      expanded: each.dataset.expanded,
      titleOpacity: titleEl ? getComputedStyle(titleEl).opacity : null,
      hasOk: Boolean(okBtn),
      box: box(each),
    };
  });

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

    const openSheet = async () => {
      if (!document.querySelector(".window-sheet")) {
        title?.click();
        while (!document.querySelector(".window-sheet")) await frame();
      }
      await settle(250);
    };
    const closeSheet = async () => {
      if (document.querySelector(".window-sheet")) {
        title?.click();
        while (document.querySelector(".window-sheet")) await frame();
      }
      await settle(250);
    };

    // Raise a Remove warning before opening the sheet, then open the sheet:
    // both the toaster and non-asking notification card are hidden while the
    // sheet is open, and every sheet action takes a real centre press.
    sayRemoved({ message: REMOVE_WARNING });
    while (!document.querySelector("[data-sonner-toast]")) await frame();
    await settle(450);
    await openSheet();

    const toasterHiddenUnderSheet = !(
      document
        .querySelector("[data-sonner-toaster]")
        ?.checkVisibility({ visibilityProperty: true }) ?? true
    );
    const noticeHiddenUnderSheet = !(
      document
        .querySelector('[aria-label="Notice"]')
        ?.checkVisibility({ visibilityProperty: true }) ?? true
    );

    // Raise a second Remove failure while the sheet is open: also hidden under it.
    sayRemoved({ message: REMOVE_ERROR }, "error");
    while (document.querySelectorAll("[data-sonner-toast]").length < 2) await frame();
    await settle(450);
    const hiddenWhileOpen = readToasts().map((each) => each.visible);

    const rowResults: { label: string; hitRow: boolean; acted: boolean }[] = [];
    const labels = [...document.querySelectorAll<HTMLElement>(".window-sheet .matter-action")].map(
      (each) => each.textContent?.trim() ?? "",
    );
    for (const label of labels) {
      await openSheet();
      const row = [...document.querySelectorAll<HTMLElement>(".window-sheet .matter-action")].find(
        (each) => each.textContent?.trim() === label,
      );
      const before = aboutClicks + closeClicks;
      const hit = pressAtCentre(row ?? null);
      await settle(60);
      rowResults.push({
        label,
        hitRow: !!row && !!hit && row.contains(hit),
        acted: aboutClicks + closeClicks > before,
      });
    }

    // Close the sheet: both Remove toasts (raised before and during) are drawn
    // again, visible, expanded, non-overlapping, and each has an OK button that dismisses it.
    await closeSheet();
    const afterClose = readToasts();

    const okPresses: {
      okBox: ReturnType<typeof box>;
      hitTag: string | null;
      hitText: string | null;
    }[] = [];
    for (let step = 0; step < 4 && document.querySelector("[data-sonner-toast]"); step++) {
      const ok = [
        ...document.querySelectorAll<HTMLButtonElement>("[data-sonner-toast] button"),
      ].find((btn) => btn.textContent?.trim() === "OK");
      if (!ok) break;
      const hit = pressAtCentre(ok);
      okPresses.push({
        okBox: box(ok),
        hitTag: hit?.tagName ?? null,
        hitText: hit?.outerHTML.slice(0, 120) ?? null,
      });
      await settle(350);
    }
    const remainingAfterOk = document.querySelectorAll("[data-sonner-toast]").length;

    return {
      ...head,
      sheet: {
        toasterHiddenUnderSheet,
        noticeHiddenUnderSheet,
        hiddenWhileOpen,
        rows: rowResults,
      },
      afterClose,
      okPresses,
      remainingAfterOk,
    };
  },
});
