// A window's pill on a narrow page beside the system's buttons, as a narrow
// desktop window draws it: what stands beside its title, and how much of it shows.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Toaster, toast } from "sonner";
import { NotificationCard } from "../../../src/renderer/NotificationCard.tsx";
import {
  type WindowActions as FrameActions,
  ShownWindow,
  WindowContents,
} from "../../../src/renderer/ShownWindow.tsx";
import { NOTICE_TOP } from "../../../src/renderer/toast-clearance.ts";
import "../../../src/renderer/index.css";

const noop = () => {};
let aboutClicks = 0;
let closeClicks = 0;
let allowClicks = 0;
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

const REMOVE_WARNING =
  "studio didn't confirm, so whether it still lists this device in its Settings → Connections isn't known: look there.";
const REMOVE_ERROR =
  "This phone couldn't keep its computers. Check that the phone has free space, then try again.";

let setShowConsent: (show: boolean) => void = noop;

function Fixture() {
  const [showConsent, setConsent] = useState(false);
  setShowConsent = setConsent;
  return (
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
      {showConsent && (
        <NotificationCard
          from="Notes"
          title="Allow Notes to send notifications?"
          body="Notes wants to alert you when shared notes change."
          iconUrl={undefined}
          top={56}
          label="Consent"
          actions={
            <div>
              <button
                type="button"
                onClick={() => {
                  allowClicks += 1;
                }}
              >
                Allow
              </button>
              <button type="button">Decline</button>
            </div>
          }
        />
      )}
      <Toaster
        theme="dark"
        position="top-center"
        offset={NOTICE_TOP}
        mobileOffset={NOTICE_TOP}
        expand
        richColors
      />
    </>
  );
}

const page = document.body.appendChild(document.createElement("div"));
page.className = "app-root";
page.dataset.compact = "";
page.style.cssText = "position:fixed;inset:0;--matter-font-display:sans-serif";
createRoot(page).render(<Fixture />);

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
    const hit = centreHit(each);
    return {
      text: each.textContent?.trim(),
      visible: each.checkVisibility({ visibilityProperty: true }),
      onTop: !!hit?.closest("[data-sonner-toast]"),
      expanded: each.dataset.expanded,
      titleOpacity: titleEl ? getComputedStyle(titleEl).opacity : null,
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
      await settle(300);
    };
    const clearToasts = async () => {
      toast.dismiss();
      while (document.querySelector("[data-sonner-toast]")) await frame();
      await settle(50);
    };
    const pressEachSheetRow = async () => {
      const results: { label: string; hitRow: boolean; acted: boolean }[] = [];
      await openSheet();
      const labels = [
        ...document.querySelectorAll<HTMLElement>(".window-sheet .matter-action"),
      ].map((each) => each.textContent?.trim() ?? "");
      for (const label of labels) {
        await openSheet();
        const row = [
          ...document.querySelectorAll<HTMLElement>(".window-sheet .matter-action"),
        ].find((each) => each.textContent?.trim() === label);
        const before = aboutClicks + closeClicks;
        const hit = pressAtCentre(row ?? null);
        await settle(60);
        results.push({
          label,
          hitRow: !!row && !!hit && row.contains(hit),
          acted: aboutClicks + closeClicks > before,
        });
      }
      return results;
    };

    // (a) Sheet open with the three-line Remove warning toast:
    // toast clears the sheet's bottom edge, stays visible, non-asking notice stays
    // hidden, pressing the toast keeps the sheet open, and every sheet action takes a real press.
    toast(REMOVE_WARNING, { duration: Number.POSITIVE_INFINITY });
    while (!document.querySelector("[data-sonner-toast]")) await frame();
    await settle(450);
    await openSheet();

    const sheetBoxA = box(document.querySelector(".window-sheet"));
    const noticeHidden = !(
      document
        .querySelector('[aria-label="Notice"]')
        ?.checkVisibility({ visibilityProperty: true }) ?? true
    );
    const toastsA = readToasts();
    document
      .querySelector<HTMLElement>("[data-sonner-toast]")
      ?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true }));
    for (let at = 0; at < 3; at++) await frame();
    const sheetStaysOpenAfterToastPress = document.querySelector(".window-sheet") !== null;
    const rowsA = await pressEachSheetRow();

    // (b) Sheet open with two toasts at once (warning + error):
    // both stack expanded wholly below the sheet's bottom edge, and every sheet action takes a press.
    toast.error(REMOVE_ERROR, { duration: Number.POSITIVE_INFINITY });
    while (document.querySelectorAll("[data-sonner-toast]").length < 2) await frame();
    await settle(450);
    await openSheet();
    const sheetBoxB = box(document.querySelector(".window-sheet"));
    const toastsB = readToasts();
    const rowsB = await pressEachSheetRow();

    // (c) Asking notification card (consent) with the three-line warning toast:
    // toast clears the consent card and a real press on Allow reaches Allow.
    await clearToasts();
    setShowConsent(true);
    while (!document.querySelector('[aria-label="Consent"]')) await frame();
    toast(REMOVE_WARNING, { duration: Number.POSITIVE_INFINITY });
    while (!document.querySelector("[data-sonner-toast]")) await frame();
    await settle(450);

    const consentEl = document.querySelector('[aria-label="Consent"]');
    const consentBox = box(consentEl);
    const consentToasts = readToasts();
    const allowBtn = [...(consentEl?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent?.trim() === "Allow",
    );
    const allowBefore = allowClicks;
    const allowHitEl = pressAtCentre(allowBtn ?? null);
    await settle(60);
    const consent = {
      cardBox: consentBox,
      toasts: consentToasts,
      allowHit: !!allowBtn && !!allowHitEl && allowBtn.contains(allowHitEl),
      allowActed: allowClicks > allowBefore,
    };

    // (d) Closing the asking card returns the toast to NOTICE_TOP (56 px).
    setShowConsent(false);
    while (document.querySelector('[aria-label="Consent"]')) await frame();
    await settle(350);
    const returnedTop = readToasts()[0]?.box?.top ?? null;

    return {
      ...head,
      viewportHeight: innerHeight,
      warningWithSheet: {
        sheetBox: sheetBoxA,
        noticeHidden,
        sheetStaysOpenAfterToastPress,
        toasts: toastsA,
        rows: rowsA,
      },
      twoWithSheet: {
        sheetBox: sheetBoxB,
        toasts: toastsB,
        rows: rowsB,
      },
      consent,
      returnedTop,
    };
  },
});
