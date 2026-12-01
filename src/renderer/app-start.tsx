import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import type { AppearanceSnapshot } from "../sdk/appearance.ts";
import { MatterApp } from "./App.tsx";
import { applyAppearance } from "./appearance.ts";
import { pageFence, phoneKept } from "./kept-conversations.ts";
import { databaseStore } from "./kept-store.ts";
import { type MatterDevice, phoneDevice } from "./phone-device.ts";
import { pageStorageOf } from "./phone-kept.ts";
import "./index.css";
import { ShellBoundary } from "./ShellBoundary.tsx";

/** Draws `app` once the page is in the saved look: the first frame is already
 * in it and its font, though a font that is slow to load doesn't hold Matter back. */
async function draw(root: HTMLElement, { appearance, themes }: AppearanceSnapshot, app: ReactNode) {
  const painted = applyAppearance(document.documentElement, themes, appearance);
  await Promise.race([painted, new Promise((done) => setTimeout(done, 1000))]);
  createRoot(root).render(
    <StrictMode>
      <ShellBoundary>{app}</ShellBoundary>
    </StrictMode>,
  );
}

/** Matter's page on its own computer's connection (`connect`). */
export const drawMatter = (root: HTMLElement) =>
  draw(
    root,
    window.matter.appearance.snapshot,
    <MatterApp bridge={window.matter} agentBridge={window.matterAgent} />,
  );

/** Matter's page in a phone app's web view, with no computer of its own:
 * its device made of what the app gives (`bridge`) and the page's storage,
 * or storage held in memory where the web view keeps none. */
export const drawOnPhone = (root: HTMLElement, bridge: MatterDevice) => {
  const { storage, unkept } = pageStorageOf(window);
  // The conversations it drew, kept on the phone: read now, what is past
  // its age dropped before any is drawn, again as the app comes to the
  // front, and written as it goes behind.
  const kept = phoneKept(
    databaseStore(),
    pageFence(storage),
    Date.now,
    (run, ms) => {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    (what, cause) => console.error(`Matter's app couldn't ${what}:`, cause),
  );
  void kept.load();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void kept.flush();
    else void kept.prune();
  });
  const device = phoneDevice(bridge, storage, unkept, kept);
  return draw(root, device.appearance.snapshot, <MatterApp device={device} />);
};
