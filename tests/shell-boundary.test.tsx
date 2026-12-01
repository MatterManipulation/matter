// @vitest-environment jsdom
import { useAtomValue } from "@effect/atom-react/Hooks";
import * as Stream from "effect/Stream";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, onTestFinished, test, vi } from "vitest";
import { ShellBoundary } from "../src/renderer/ShellBoundary.tsx";
import { heard, latest } from "../src/renderer/shell/main.ts";
import { ShellAtoms } from "../src/renderer/shell/registry.tsx";
import { desktopBridge } from "./bridge-fixture.ts";

test("a fact whose stream fails takes Matter's window to one notice with Reload, which reads the page anew", async () => {
  // React writes what the boundary caught to the page's log.
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => logged.mockRestore());
  const listeners = new Set<(change: string) => void>();
  const changes = latest(
    () =>
      heard(
        {
          snapshot: async () => "answer",
          subscribe(listener: (change: string) => void) {
            listeners.add(listener);
            return () => listeners.delete(listener);
          },
        },
        1,
      ).pipe(Stream.map(() => "heard")),
    "nothing yet",
  );
  function Reader() {
    return <p>{useAtomValue(changes)}</p>;
  }
  const reload = vi.fn();
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  await act(async () =>
    root.render(
      <ShellBoundary onReload={reload}>
        <ShellAtoms bridge={desktopBridge({})}>
          <Reader />
        </ShellAtoms>
      </ShellBoundary>,
    ),
  );
  await act(async () => new Promise((turn) => setImmediate(turn)));
  expect(container.textContent).toBe("heard");
  // More changes at once than the channel holds unread: a bug, which ends its stream.
  await act(async () => {
    for (const listener of listeners)
      for (const change of ["one", "two", "three"]) listener(change);
    await new Promise((turn) => setImmediate(turn));
  });
  expect(container.textContent).toContain("Matter's window stopped working");
  await act(async () => container.querySelector("button")?.click());
  expect(reload).toHaveBeenCalledOnce();
});

test("on a window that stopped working the system's Back leaves the app, as from home, though the page's own Back went with it", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => logged.mockRestore());
  // The page's Back, set while it draws and taken away as it goes, as App's is.
  function Page({ broken }: { broken: boolean }) {
    useEffect(() => {
      window.matterBack = () => true;
      return () => {
        delete window.matterBack;
      };
    }, []);
    if (broken) throw new Error("drawing failed");
    return <p>page</p>;
  }
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    container.remove();
  });
  const draw = (broken: boolean) =>
    act(async () =>
      root.render(
        <ShellBoundary>
          <Page broken={broken} />
        </ShellBoundary>,
      ),
    );
  await draw(false);
  expect(window.matterBack?.()).toBe(true);
  await draw(true);
  expect(container.textContent).toContain("Matter's window stopped working");
  // Answered, not missing: the shell lets the app go.
  expect(window.matterBack?.()).toBe(false);
  await act(async () => root.unmount());
  expect(window.matterBack).toBeUndefined();
});
