// The shell alone: main's bridge and quark loading are controlled boundaries.
import * as Schema from "effect/Schema";
import { createRef, useEffect, useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { EMPTY_AREA, started } from "../../../src/renderer/window-area.ts";
import type { QuarkDescriptor, QuarkUiModule } from "../../../src/sdk/contracts.ts";
import { defineUi } from "../../../src/sdk/ui.ts";
import { defineViews, viewsManifest } from "../../../src/sdk/views.ts";
import { WebSurface, type WebSurfaceRef } from "../../../src/sdk/web-surface.tsx";
import type { ShellRequest, WindowReply } from "../../../src/sdk/windows.ts";
import { desktopBridge } from "../../bridge-fixture.ts";
import { drawn, surface } from "../shared-parts/drawn.ts";
import "../../../src/renderer/index.css";
import { quarkWindow } from "../../window-fixture.ts";

const views = defineViews({ place: { title: "Place", params: Schema.Struct({}) } });
const quark = (id: string): QuarkDescriptor => ({
  manifest: {
    id,
    title: id === "late" ? "Late" : "Early",
    version: "1.0.0",
    kit: "2026.11.30.05",
    backend: { entry: "backend.mjs" },
    renderer: "ui.js",
    icon: "icon.svg",
    description: "A field for the focus test.",
    operations: [],
    views: viewsManifest(views),
    window: { width: 600, height: 400 },
  },
  installation: id,
  revision: "r1",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: `/fixtures/${id}` },
  rendererUrl: `fixture:${id}`,
});
const host = document.body.appendChild(document.createElement("div"));
const guest = createRef<WebSurfaceRef>();
let root: Root | undefined;
let release: (() => void) | undefined;
let opened: Promise<WindowReply> | undefined;
let mounted = false;
let overlayMounted = false;
let ask: ((quark: string) => Promise<WindowReply>) | undefined;
const field = (name: string) => document.querySelector<HTMLInputElement>(`[aria-label="${name}"]`);
export async function start(mode: "effect" | "auto" | "guest" | "overlay", fresh = false) {
  flushSync(() => root?.unmount());
  localStorage.clear();
  if (!fresh)
    saveArea(
      started([quarkWindow("late"), "settings"], {
        ...EMPTY_AREA,
        arrangement: "columns",
      }),
    );
  mounted = false;
  overlayMounted = false;
  function Overlay() {
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
      input.current?.focus();
      overlayMounted = true;
    }, []);
    return <input ref={input} aria-label="Overlay field" />;
  }
  function Late() {
    const input = useRef<HTMLInputElement>(null);
    useEffect(() => {
      if (mode === "effect") input.current?.focus();
      mounted = true;
    }, [mode]);
    if (mode === "guest" || mode === "overlay")
      return (
        <div style={{ height: 300 }}>
          <WebSurface ref={guest} handle="restore-focus" label="Guest page">
            {mode === "overlay" && <Overlay />}
          </WebSurface>
          <input aria-label="Late field" />
        </div>
      );
    // biome-ignore lint/a11y/noAutofocus: Reproduce a quark taking focus on mount.
    return <input ref={input} aria-label="Late field" autoFocus={mode === "auto"} />;
  }
  const late = new Promise<QuarkUiModule>((done) => {
    release = () => done({ default: defineUi({ views, components: { place: Late } }) });
  });
  let answer: ((request: ShellRequest) => Promise<WindowReply>) | undefined;
  ask = (id) => answer?.({ action: "open", quark: id }) ?? new Promise(() => {});
  const bridge = desktopBridge({
    platform: "darwin",
    state: async () => ({
      quarks: [quark("early"), quark("late")],
      permissions: {
        installations: {},
        seeWindows: true,
      },
      hostStatus: "ready",
    }),
    answerWindows: (next) => {
      answer = next;
      return () => {
        answer = undefined;
      };
    },
  });
  root = createRoot(host);
  flushSync(() =>
    root?.render(
      <MatterApp
        bridge={bridge}
        loadQuark={async (url) =>
          url.startsWith("fixture:late")
            ? late
            : {
                default: defineUi({
                  views,
                  components: { place: () => <input aria-label="Early field" /> },
                }),
              }
        }
      />,
    ),
  );
  await drawn(() => (answer ? true : undefined));
  if (!fresh) {
    await surface(() => document.querySelector('[data-window-id="quark:late"] > .floating-window'));
    await surface(() => field("Name"));
    field("Name")?.focus();
  } else await surface(() => document.querySelector('button[aria-label="Early"]'));
  return true;
}
export async function mountLate() {
  release?.();
  await drawn(() => (mounted ? true : undefined));
}
export const overlayReady = () => drawn(() => (overlayMounted ? true : undefined));
export const lateFrame = () =>
  surface(() => document.querySelector('[role="dialog"][aria-label="Late"]')).then(() => true);
export const openLate = () => {
  opened = ask?.("late");
};
export const openedLate = () => opened;
export const openEarly = () => ask?.("early");
export const takeName = () => field("Name")?.focus();
export const takePage = () => guest.current?.focus();
export const takeLate = () => field("Late field")?.focus();
export const takeEarly = () => field("Early field")?.focus();
export const takeLateThenName = () => {
  field("Late field")?.focus();
  field("Name")?.focus();
};
export const point = (name: string) => {
  const input = field(name);
  if (!input) throw Error(`No field ${name}`);
  const r = input.getBoundingClientRect(),
    x = r.x + r.width / 2,
    y = r.y + r.height / 2;
  return { x, y, hit: input.contains(document.elementFromPoint(x, y)) };
};
let input: Promise<boolean> | undefined;
export const arm = (type: "pointerup" | "keyup") => {
  input = new Promise((done) =>
    document.addEventListener(type, (e) => done(e.isTrusted), { once: true, capture: true }),
  );
};
export const heard = () => input;
export const read = () => ({
  active: document
    .querySelector('[role="dialog"][aria-current="true"]')
    ?.getAttribute("aria-label"),
  focus: document.activeElement?.getAttribute("aria-label"),
});
export const guestPoint = (x: number, y: number) => {
  const page = document.querySelector("webview");
  if (!page) throw Error("No guest page");
  const box = page.getBoundingClientRect();
  return {
    x: box.x + x,
    y: box.y + y,
    hit: document.elementFromPoint(box.x + x, box.y + y) === page,
  };
};
let hostInputs = 0;
const countInput = () => hostInputs++;
export const watchHostInput = () => {
  hostInputs = 0;
  document.addEventListener("pointerdown", countInput, true);
  document.addEventListener("keydown", countInput, true);
};
export const guestState = () => ({
  ...read(),
  guest: document.activeElement?.tagName === "WEBVIEW",
  hostInputs,
});
Object.assign(window, {
  start,
  mountLate,
  overlayReady,
  lateFrame,
  openLate,
  openedLate,
  openEarly,
  takeName,
  takePage,
  takeLate,
  takeEarly,
  takeLateThenName,
  point,
  arm,
  heard,
  read,
  guestPoint,
  watchHostInput,
  guestState,
});
