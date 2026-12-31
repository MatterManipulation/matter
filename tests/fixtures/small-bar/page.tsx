// All of Matter over one computer whose agents ask, tell and install as a test
// says, to see the small bar where it is drawn: over the title row, with the
// mark in it.
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import type { AgentWaiting } from "../../../src/agent/bridge.ts";
import type { ApprovalView, QuestionView } from "../../../src/agent/view.ts";
import { saveArea } from "../../../src/home/window-area.ts";
import { MatterApp } from "../../../src/renderer/App.tsx";
import { started } from "../../../src/renderer/window-area.ts";
import { type ConfirmationRequest, MATTER_REQUESTER } from "../../../src/sdk/confirmations.ts";
import type { FinishedCard, QuarksSnapshot } from "../../../src/sdk/desktop.ts";
import type { NotificationsView, UnseenNotification } from "../../../src/sdk/notifications.ts";
import { appearanceSnapshot } from "../../appearance-fixture.ts";
import { agentBridge, desktopBridge, noQuarkChanges } from "../../bridge-fixture.ts";
import { ONE_SCREEN_VIEWS } from "../../one-screen.ts";
import { quarkOf, stateOf, WITH_WINDOW } from "../../window-fixture.ts";
import "../../../src/renderer/index.css";

/** What the page hears as main tells it. */
function told<T>() {
  const listeners = new Set<(value: T) => void>();
  return {
    subscribe: (listener: (value: T) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    tell: (value: T) => {
      for (const listener of [...listeners]) listener(value);
    },
  };
}
const requests = told<ConfirmationRequest[]>();
const agents = told<AgentWaiting[]>();
const finished = told<FinishedCard>();
const notified = told<UnseenNotification>();
const notices = told<NotificationsView>();
const quarks = told<QuarksSnapshot>();
const NO_QUARKS: QuarksSnapshot = { installed: [], building: [], failed: [] };

let asking: ConfirmationRequest[] = [];
let waiting: { approvals: ApprovalView[]; questions: QuestionView[] } = {
  approvals: [],
  questions: [],
};
const owner = { kind: "quark", installation: "code", key: "t1" } as const;
const tellAsks = () => {
  requests.tell(asking);
  agents.tell(
    waiting.approvals.length + waiting.questions.length === 0
      ? []
      : [
          {
            owner,
            quark: { id: "code", title: "Code" },
            name: "Thread agent",
            place: "Move sign-in to passkeys",
            ...waiting,
          } as unknown as AgentWaiting,
        ],
  );
};
const asked = new URLSearchParams(location.search);
const look = appearanceSnapshot();
/** What home has tiles for. */
const TILES = "Browser Terminal Code Projects Slides Draw Screens PDF Jira Devices".split(" ");
const bridge = desktopBridge({
  ...(asked.has("tiles") && {
    state: async () =>
      stateOf(
        ...TILES.map((title) =>
          quarkOf(
            title.toLowerCase(),
            { ...WITH_WINDOW, title, views: ONE_SCREEN_VIEWS },
            { run: 1, rendererUrl: `app://matter/quarks/${title}/ui.js` },
          ),
        ),
      ),
  }),
  platform: asked.get("platform") === "linux" ? "linux" : "darwin",
  appearance: {
    snapshot: {
      ...look,
      appearance: { ...look.appearance, theme: asked.get("theme") ?? look.appearance.theme },
    },
  },
  confirmations: {
    snapshot: async () => asking,
    subscribe: requests.subscribe,
    resolve: async (resolution) => {
      asking = asking.filter((request) => request.id !== resolution.id);
      setTimeout(tellAsks);
      return { ok: true };
    },
  },
  onFinished: finished.subscribe,
  notifications: {
    ...desktopBridge().notifications,
    subscribe: notices.subscribe,
    onShow: notified.subscribe,
  },
  quarks: { ...noQuarkChanges, subscribe: quarks.subscribe },
});
const agent = agentBridge({
  quarkAgents: { snapshot: async () => [], subscribe: agents.subscribe },
  act: async (_owner, act) => {
    const { approvals, questions } = waiting;
    waiting = {
      approvals: approvals.filter((each) => act.op !== "answer" || each.id !== act.approval),
      questions: questions.filter((each) => act.op !== "reply" || each.id !== act.question),
    };
    setTimeout(tellAsks);
    return { ok: true };
  },
});

const frame = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
/** Until what moves has arrived: a card opening, the mark folding and then opening. */
const settle = async () => {
  for (let still = 0; still < 3; still++) {
    await frame();
    const moving = document
      .getAnimations()
      .filter(
        (each) =>
          each.playState === "running" && Number.isFinite(each.effect?.getComputedTiming().endTime),
      );
    if (moving.length) still = 0;
    await Promise.all(moving.map((each) => each.finished.catch(() => {})));
  }
};

const minutes = (many: number) => Date.now() - many * 60_000 - 1000;
const OPTIONS = [
  { id: "yes", name: "Allow once", kind: "allow_once" },
  { id: "always", name: "Always allow pnpm build", kind: "allow_always" },
  { id: "no", name: "Decline", kind: "reject_once" },
] as ApprovalView["options"];
const command = (id: string, input: string, ago = 2) =>
  ({
    id,
    title: "Run a command",
    toolKind: "execute",
    input,
    options: OPTIONS,
    askedAt: minutes(ago),
  }) as unknown as ApprovalView;
const request = (more: Partial<ConfirmationRequest> & { id: string; title: string }) =>
  ({
    rows: [],
    confirmLabel: "Allow",
    requester: MATTER_REQUESTER,
    caller: { kind: "matter-agent" },
    askedAt: minutes(2),
    ...more,
  }) as ConfirmationRequest;

const LONG = `security find-identity -v -p codesigning build.keychain && \\
  codesign --force --options runtime --timestamp \\
    --entitlements scripts/entitlements.mac.plist \\
    --sign "Developer ID Application: Cedar (2026)" \\
    dist/mac-arm64/Cedar.app && \\
  xcrun notarytool submit dist/Cedar.zip --keychain-profile cedar --wait`;

const failure = (id: string, title: string, reason: string) =>
  ({
    id,
    quark: id,
    title,
    kind: "install",
    by: "agent",
    source: { kind: "git", url: "https://example.org/x.git", ref: "main" },
    reason,
    problem: { message: reason },
  }) as unknown as QuarksSnapshot["failed"][number];
const build = (id: string, title: string) =>
  ({ id, quark: id, title, kind: "install", by: "agent", step: "building" }) as const;

/** The card: the small bar's, or the phone's while it is on its way neither in nor out. */
const CARD = ":is(.mark-card, .hand-card-layer:not([data-leaving]) > .hand-card)";

/** What a test, or a look at it, has Matter say. */
const scenes = {
  command: () => {
    waiting = { ...waiting, approvals: [...waiting.approvals, command("c1", "pnpm build --sign")] };
    tellAsks();
  },
  long: () => {
    waiting = { ...waiting, approvals: [...waiting.approvals, command("c2", LONG, 3)] };
    tellAsks();
  },
  endless: () => {
    waiting = {
      ...waiting,
      approvals: [
        ...waiting.approvals,
        command("c3", Array.from({ length: 90 }, (_, at) => `echo step ${at + 1}`).join("\n"), 3),
      ],
    };
    tellAsks();
  },
  fields: () => {
    waiting = {
      ...waiting,
      questions: [
        {
          id: "q1",
          askedAt: minutes(1),
          message: "A few things before Cedar 2.4.0 goes out",
          fields: [
            { key: "name", kind: "text", title: "Name of the release", default: "Cedar 2.4.0" },
            {
              key: "platforms",
              kind: "choices",
              title: "Platforms to build for",
              default: ["mac", "linux"],
              options: [
                {
                  value: "mac",
                  title: "macOS",
                  description: "Signed and notarized, arm64 and x64.",
                },
                { value: "linux", title: "Linux", description: "An AppImage and a .deb." },
                { value: "win", title: "Windows", description: "An installer, unsigned for now." },
              ],
            },
            { key: "tell", kind: "boolean", title: "Tell the beta testers", default: true },
          ],
        } as unknown as QuestionView,
      ],
    };
    tellAsks();
  },
  pick: () => {
    waiting = {
      ...waiting,
      questions: [
        {
          id: "q2",
          askedAt: minutes(1),
          fields: [
            {
              key: "way",
              kind: "choice",
              title: "Sign-in",
              description: "Which way should people sign in first?",
              options: [
                { value: "passkey", title: "Passkey", description: "No password to keep." },
                { value: "mail", title: "A link by mail" },
              ],
            },
          ],
        } as unknown as QuestionView,
      ],
    };
    tellAsks();
  },
  /** A question as wide as a foot says one. */
  wide: () => {
    const description = `${"W".repeat(20)} ${"W".repeat(20)} ${"W".repeat(17)}?`;
    const options = [{ value: "a", title: "This one" }];
    waiting = {
      ...waiting,
      questions: [
        {
          id: "q3",
          askedAt: minutes(1),
          fields: [{ key: "way", kind: "choice", title: "Way", description, options }],
        } as unknown as QuestionView,
      ],
    };
    tellAsks();
  },
  theme: () => {
    asking = [
      ...asking,
      request({
        id: "r1",
        title: "Use Retro 82 in every window?",
        summary: "It replaces Catppuccin Latte in every window and quark.",
        confirmLabel: "Use it",
        askedAt: minutes(4),
      }),
    ];
    tellAsks();
  },
  secret: () => {
    asking = [
      ...asking,
      request({
        id: "r2",
        title: "Sign in to the App Store?",
        rows: [{ label: "Account", value: "ada@example.com" }],
        confirmLabel: "Sign in",
        input: {
          label: "Code from your authenticator",
          secret: true,
          source: { label: "Get a code", url: "https://appleid.apple.com/" },
        },
      } as Parameters<typeof request>[0]),
    ];
    tellAsks();
  },
  notify: () => {
    asking = [
      ...asking,
      request({
        id: "r3",
        title: "Let Notes notify you?",
        requester: { id: "notes", installation: "notes", title: "Notes" },
        caller: undefined,
        notification: { title: "Release checklist finished", body: "Every step is ticked." },
        confirmLabel: "Allow",
      } as unknown as Parameters<typeof request>[0]),
    ];
    tellAsks();
  },
  turnOn: () => {
    asking = [
      ...asking,
      request({
        id: "r5",
        title: "Turn on “Export design files” for Screens?",
        confirmLabel: "Turn on",
        declineLabel: "Keep off",
        deliberate: true,
        requester: { id: "screens", installation: "screens", title: "Screens" },
        caller: { kind: "outside", name: "Codex" },
        permission: {
          quark: "Screens",
          action: "Export design files",
          asks: true,
          askedBy: "Codex, outside Matter",
          call: {
            title: "Export a design",
            fields: [
              { name: "file", value: "sample" },
              { name: "to", value: "/home/ada/Downloads/sample.png" },
            ],
          },
          covers: [{ title: "Export a design", asks: true }],
        },
      } as unknown as Parameters<typeof request>[0]),
    ];
    tellAsks();
  },
  own: () => {
    asking = [
      ...asking,
      request({
        id: "r4",
        title: "Remove Notes?",
        summary: "Its notes stay in its folder.",
        confirmLabel: "Remove",
        danger: true,
        caller: { kind: "person" },
      } as unknown as Parameters<typeof request>[0]),
    ];
    tellAsks();
  },
  news: () => {
    const unseen: UnseenNotification = {
      id: `n${Date.now()}`,
      at: Date.now(),
      quark: { id: "notes", installation: "notes", title: "Notes" },
      notification: { title: "Release checklist finished", body: "Every step is ticked." },
    };
    notices.tell({ unseen: [unseen], allowed: {} });
    notified.tell(unseen);
  },
  finished: () =>
    finished.tell({
      id: `f${Math.random()}`,
      from: "Code · Move sign-in to passkeys",
      line: "Sign-in now uses passkeys, with the password kept as a way back in for a month.",
      conversation: { kind: "quark", installation: "code", key: "t1" },
    }),
  installing: () => quarks.tell({ ...NO_QUARKS, building: [build("b1", "Garden planner")] }),
  failed: () =>
    quarks.tell({
      ...NO_QUARKS,
      building: [build("b1", "Garden planner")],
      failed: [failure("x1", "Recipes", "One of its packages is missing")],
    }),
  failedTwo: () =>
    quarks.tell({
      ...NO_QUARKS,
      failed: [
        failure("x1", "Recipes", "One of its packages is missing"),
        failure("x2", "Garden planner", "The internet didn't answer"),
      ],
    }),
  toast: () => toast.success("Opened in a terminal “cedar”"),
  oops: () => toast.error("The link couldn't be copied"),
  clear: () => {
    asking = [];
    waiting = { approvals: [], questions: [] };
    tellAsks();
    quarks.tell(NO_QUARKS);
    notices.tell({ unseen: [], allowed: {} });
    toast.dismiss();
    [...document.querySelectorAll<HTMLElement>(`${CARD} button`)]
      .find((each) => (each.getAttribute("aria-label") ?? each.textContent) === "Dismiss")
      ?.click();
  },
};
type Scene = keyof typeof scenes;

const box = (element: Element | null | undefined) => {
  if (!element) return null;
  const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
  return { left, right, top, bottom, width, height };
};
const find = (selector: string) => document.querySelector<HTMLElement>(selector);
/** What the small bar is now, and where the mark is. */
const now = () => {
  const card = find(CARD);
  const middle = (element: Element | null) => {
    const at = box(element);
    return at && { x: (at.left + at.right) / 2, y: (at.top + at.bottom) / 2 };
  };
  return {
    card: box(card),
    words: card?.textContent ?? null,
    head: box(find(".mark-card-head")),
    seat: middle(find(".mark-card-seat")),
    mark: middle(find(".nucleus-mark")),
    button: box(find(".nucleus-mark")),
    seated: find(".nucleus[data-seated]") !== null,
    inBar: find(".nucleus")?.hasAttribute("data-bar") ?? false,
    exact: box(find(".conversation-pending-exact")),
    answers: box(find(".mark-card .conversation-approval-options")),
    /** The phone's card: its foot, and what it is about over it. */
    foot: box(find(`${CARD} .hand-card-foot`)),
    thing: box(find(`${CARD} .hand-card-thing`)),
    /** What its foot says is cut off. */
    cut: [...document.querySelectorAll(`${CARD}:not([data-line]) .hand-card-says`)].some(
      (says) => says.scrollHeight > says.clientHeight + 1,
    ),
    /** How far down its words, fields and links reach, whatever box words stand in. */
    stated: Math.max(
      0,
      ...[...document.querySelectorAll(`${CARD} .hand-card-thing :is(p, li, pre, dd, input, a)`)]
        .filter((each) => !each.matches(".matter-sr-only"))
        .map((each) => {
          if (each.matches("input, a")) return each.getBoundingClientRect().bottom;
          const words = document.createRange();
          words.selectNodeContents(each);
          return words.getBoundingClientRect().bottom;
        }),
    ),
    buttons: [...(card?.querySelectorAll("button") ?? [])].map((button) => ({
      label: button.getAttribute("aria-label") ?? button.textContent,
      ...box(button),
    })),
    /** Something of the card reaches past its own edge, or scrolls sideways. */
    spills: [...(card?.querySelectorAll<HTMLElement>("*") ?? [])]
      .filter((each) => each.scrollWidth > each.clientWidth + 1 && each.clientWidth > 0)
      .filter((each) => getComputedStyle(each).textOverflow !== "ellipsis")
      .map((each) => each.className),
    /** Home's quarks in the hand, while it shows. */
    tiles: box(find(".hand-home-tiles")),
    toast: box(find("[data-sonner-toast]")),
    menu: box(find(":is(.mark-card, .matter-sheet) .matter-menu")),
    why: box(find(".conversation-decline-field")),
    focus: document.activeElement?.className ?? null,
  };
};

localStorage.clear();
const shows = asked.get("windows") ?? "conversation";
saveArea(started(shows ? (shows.split(",") as ("conversation" | "marketplace")[]) : []));
createRoot(document.body.appendChild(document.createElement("div"))).render(
  <MatterApp bridge={bridge} agentBridge={agent} />,
);

/** The mark on its way to a card and home again: where its spot is in each
 * frame, how far it leans to the side of it, and how far open it is. */
async function warp() {
  const figure = find(".nucleus-figure");
  const seen: { x: number; open: number; lean: number }[] = [];
  const watch = async (until: () => boolean) => {
    for (let at = 0; at < 240; at++) {
      const x = Math.round(now().mark?.x ?? 0);
      const [open = 1, , , , lean = 0] =
        /matrix\((.+)\)/
          .exec(figure ? getComputedStyle(figure).transform : "")?.[1]
          ?.split(",")
          .map(Number) ?? [];
      seen.push({ x, open, lean });
      if (until() && !figure?.getAnimations().length) return;
      await frame();
    }
  };
  const home = Math.round(now().mark?.x ?? 0);
  scenes.command();
  await watch(() => now().seated);
  const seat = Math.round(now().seat?.x ?? 0);
  scenes.clear();
  await watch(() => !now().seated && !now().card);
  return { home, seat, seen };
}

/** Presses a button of the card, or a choice in its menu, once it takes one. */
async function press(label: string) {
  const named = () =>
    [...document.querySelectorAll<HTMLButtonElement>(`:is(${CARD}, .matter-sheet) button`)].find(
      (button) => (button.getAttribute("aria-label") ?? button.textContent) === label,
    );
  for (let at = 0; at < 240 && named()?.disabled !== false; at++) await frame();
  named()?.click();
  await settle();
  return now();
}

/** A question's card as its button `label` takes it off the page: how much of
 * it shows in each frame after, where, and how much of it moves on its own. */
async function leaves(label: string) {
  scenes.command();
  await settle();
  const was = box(find(".mark-card"));
  const named = [...document.querySelectorAll<HTMLButtonElement>(".mark-card button")].find(
    (button) => (button.getAttribute("aria-label") ?? button.textContent) === label,
  );
  for (let at = 0; at < 240 && named?.disabled !== false; at++) await frame();
  named?.click();
  const shows: number[] = [];
  let moving = 0;
  let last = was;
  for (let at = 0; at < 60; at++) {
    await frame();
    const left = find(".mark-card");
    if (!left) break;
    shows.push(Number(getComputedStyle(left).opacity));
    moving = Math.max(moving, left.getAnimations({ subtree: true }).length);
    last = box(left);
  }
  await settle();
  const after = box(find(".mark-card"));
  scenes.clear();
  await settle();
  return { was, last, shows, moving, after };
}

/** The mark in a card's place as the card moves under a second window's
 * header, and which of the two is over the other under a dialog's scrim. */
async function moved() {
  scenes.command();
  await settle();
  const before = now();
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: ",", code: "Comma", metaKey: true, bubbles: true }),
  );
  for (let at = 0; at < 240 && box(find(".mark-card"))?.top === before.card?.top; at++)
    await frame();
  await settle();
  const after = now();
  const scrim = document.body.appendChild(document.createElement("div"));
  scrim.className = "matter-modal-backdrop";
  const over = (selector: string) => {
    const element = find(selector);
    return element ? Number(getComputedStyle(element).zIndex) : 0;
  };
  const layers = {
    scrim: over(".matter-modal-backdrop"),
    card: over(".mark-card"),
    mark: over(".nucleus"),
  };
  scrim.remove();
  scenes.clear();
  await settle();
  return { before, after, layers };
}

/** What a press at the middle of the card's ✓ would land on. */
const underAllow = () => {
  const allow = find(`${CARD} [aria-label="Allow"]`);
  const at = box(allow);
  const hit = at && document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2);
  if (hit && allow?.contains(hit)) return "Allow";
  return hit?.closest(".matter-sheets, .matter-modal-backdrop") ? "sheet" : "page";
};

/** On a phone, a sheet the person opens while a question's card waits, by a
 * hold of the mark (over all of Matter) or the page's own "…" (in its window),
 * which both lie clear of a card this short: what a press on Allow lands on before, under it, as it sinks, as
 * a second tap would come, and after. */
async function covered(by: "mark" | "page") {
  scenes.command();
  await settle();
  const before = underAllow();
  if (by === "page") find('.hand-head [aria-label^="More for"]')?.click();
  else {
    const mark = find(".nucleus-mark");
    const at = box(mark);
    if (!mark || !at) throw new Error("No mark");
    const touch = new Touch({
      identifier: 1,
      target: mark,
      clientX: at.left + 9,
      clientY: at.top + 9,
    });
    const event = (type: string, touches: Touch[]) =>
      mark.dispatchEvent(
        new TouchEvent(type, { bubbles: true, cancelable: true, touches, changedTouches: [touch] }),
      );
    event("touchstart", [touch]);
    await new Promise((done) => setTimeout(done, 700));
    event("touchend", []);
  }
  await settle();
  const under = underAllow();
  find(".matter-sheet-scrim, .matter-modal-backdrop > .matter-dialog-backdrop-btn")?.click();
  const closed = performance.now();
  const at = (ms: number) =>
    new Promise((done) => setTimeout(done, closed + ms - performance.now()));
  await frame();
  const leaving = find("[data-leaving]") !== null;
  const sinking = underAllow();
  await at(450);
  const second = underAllow();
  await at(1_000);
  const after = underAllow();
  scenes.clear();
  await settle();
  return { before, under, leaving, sinking, second, after };
}

/** On a phone, a dialog at work, which can't be closed: the card it may wait on
 * is over it. */
async function atWork() {
  scenes.command();
  await settle();
  const dialog = document.body.appendChild(document.createElement("div"));
  dialog.className = "matter-modal-backdrop";
  dialog.dataset.held = "";
  await settle();
  const layer = (selector: string) => Number(getComputedStyle(find(selector) ?? dialog).zIndex);
  const layers = { dialog: layer(".matter-modal-backdrop"), card: layer(".hand-card-layer") };
  dialog.remove();
  scenes.clear();
  await settle();
  return layers;
}

/** The phone's card for `scene` as `away` puts it away: how far down it is in each frame after. */
async function sinks(scene: Scene, away: string) {
  scenes[scene]();
  await settle();
  const was = box(find(CARD));
  const tops: number[] = [];
  find(away)?.click();
  for (let at = 0; at < 60 && find(".hand-card"); at++) {
    tops.push(box(find(".hand-card"))?.top ?? 0);
    await frame();
  }
  await settle();
  return { was, tops, after: box(find(".hand-card")) };
}

/** The person types in a card, or goes on to as their keyboard comes up: where its field and its answers are, and whether
 * the mark's circle shows, before and as they do. */
async function typing() {
  const shows = () => {
    const mark = find('.nucleus[data-place="bar"]');
    return mark?.checkVisibility({ visibilityProperty: true });
  };
  const before = shows();
  const field = document.querySelector<HTMLInputElement>(`${CARD} input`);
  for (let at = 0; at < 240 && field?.disabled; at++) await frame();
  field?.focus();
  await settle();
  return { ...typedNow(), circle: [before, shows()] };
}

/** What the person's page has under the card that `scene` raises, and takes of
 * their taps: where the middle of the card's `part` is, once it takes one. */
let taken: number[] = [];
async function standsOver(scene: Scene, part: string) {
  const under = document.createElement("button");
  under.className = "under-the-card";
  // Their own request may lie over another sheet of theirs, as high as it.
  const level = scene === "own" ? 2000 : 300;
  under.style.cssText = `position: fixed; inset: 0; z-index: ${level}; opacity: 0`;
  document.body.prepend(under);
  scenes[scene]();
  await settle();
  // Past the moment its answers wait.
  await new Promise((done) => setTimeout(done, 700));
  taken = [];
  under.addEventListener("click", (event) => taken.push(event.clientY));
  const at = box(find(`:is(.hand-card, .hand-card-sheet) ${part}`));
  if (!at) throw new Error(`No ${part} on ${scene}`);
  return { x: (at.left + at.right) / 2, y: (at.top + at.bottom) / 2 };
}
/** On a phone, a line of news as it comes: where its middle is, and what each tap on it presses. */
let pressed: (string | null)[] = [];
const hears = (event: Event) => {
  const button = event.target instanceof Element ? event.target.closest("button") : null;
  pressed.push(button && (button.getAttribute("aria-label") ?? button.textContent));
};
async function newsComes() {
  pressed = [];
  document.addEventListener("click", hears, true);
  scenes.finished();
  while (!find(".hand-card[data-line]")) await frame();
  const came = Date.now();
  await settle();
  const at = box(find(".hand-card[data-line]"));
  if (!at) throw new Error("No news");
  return { came, x: (at.left + at.right) / 2, y: (at.top + at.bottom) / 2 };
}
/** What the taps pressed so far, and whether the line is there. */
const newsNow = () => ({ pressed: [...pressed], shows: find(".hand-card[data-line]") !== null });
const newsOver = async () => {
  document.removeEventListener("click", hears, true);
  scenes.clear();
  await settle();
};
/** How far down the page took each tap, once the card has gone. */
const takenThere = async () => {
  const gone = find(":is(.hand-card, .hand-card-sheet)") === null;
  const page = taken;
  find(".under-the-card")?.remove();
  scenes.clear();
  await settle();
  return { gone, page, left: document.querySelectorAll(".hand-card-place").length };
};

/** On a phone's home, three that need the person and a line of news for `scene`:
 * where the line is among what home shows, from its start and scrolled to its end. */
async function overHome(scene: Scene) {
  scenes.command();
  scenes.long();
  scenes.endless();
  await settle();
  const without = box(find(".hand-home-tiles"));
  scenes[scene]();
  await settle();
  const look = () => ({
    line: box(find(CARD)),
    activity: box(find(".hand-home-activity")),
    lines: box(find(".hand-home-lines")),
    tiles: box(find(".hand-home-tiles")),
  });
  const start = look();
  for (const scroller of [".hand-home", ".hand-home-activity"]) find(scroller)?.scrollBy(0, 1e6);
  await frame();
  await frame();
  const rows = document.querySelectorAll(".hand-home-row");
  const end = { ...look(), rows: rows.length, last: box(rows[rows.length - 1]) };
  find(".hand-home")?.scrollTo(0, 0);
  scenes.clear();
  await settle();
  return { without, start, end };
}

/** On a phone on its side the person types in the page's message box as an
 * agent asks for `scene`: the card with the little its keyboard leaves. */
async function askedBeside(scene: Scene, top: number, tall = 92) {
  document.documentElement.style.setProperty("--matter-inset-top", `${top}px`);
  const dock = document.body.appendChild(document.createElement("div"));
  dock.className = "conversation-dock";
  dock.style.cssText = `position: fixed; inset: auto 0 0; height: ${tall}px`;
  dock.appendChild(document.createElement("textarea")).focus();
  scenes[scene]();
  await settle();
  asksBeside = find(CARD);
  return besideNow();
}
let asksBeside: HTMLElement | null = null;
/** What of that card is there to see and to press, and whether it is the one it was. */
const besideNow = () => {
  const card = find(CARD);
  const there = (part: string) =>
    [...(card?.querySelectorAll<HTMLElement>(part) ?? [])].filter((each) => each.checkVisibility());
  return {
    same: card !== null && card === asksBeside,
    card: box(card),
    foot: box(find(`${CARD} .hand-card-foot`)),
    who: box(find(`${CARD} .hand-card-who`)),
    ring: box(find(`${CARD} .hand-card-ring`)),
    name: box(find(`${CARD} .hand-card-name`)),
    says: box(find(`${CARD} .hand-card-says`)),
    dock: box(find("body > .conversation-dock")),
    presses: there("button").map((each) => each.getAttribute("aria-label") ?? each.textContent),
    thing: there(".hand-card-thing")[0]?.clientHeight ?? 0,
  };
};

/** On an iPhone, three that ask, the longest first, as the person types in the
 * page's message box over its keyboard: where the card is between the box and
 * the system's bar. */
async function overBox() {
  const root = document.documentElement.style;
  root.setProperty("--matter-inset-top", "62px");
  root.setProperty("--matter-inset-bottom", "336px");
  const dock = document.body.appendChild(document.createElement("div"));
  dock.className = "conversation-dock";
  dock.style.cssText = "position: fixed; inset: auto 0 336px; height: 120px";
  dock.appendChild(document.createElement("textarea")).focus();
  scenes.endless();
  scenes.command();
  scenes.long();
  await settle();
  return {
    behind: find(CARD)?.dataset.behind,
    card: box(find(CARD)),
    grip: box(find(`${CARD} .hand-card-grip`)),
    thing: box(find(`${CARD} .hand-card-thing`)),
    dock: box(dock),
  };
}

/** Where the field with the focus is on the phone's card, and its foot. */
const typedNow = () => ({
  height: window.innerHeight,
  card: box(find(CARD)),
  field: box(document.activeElement?.closest(CARD) ? document.activeElement : null),
  foot: box(find(`${CARD} .hand-card-foot`)),
});

const small = {
  askedBeside,
  atWork,
  besideNow,
  covered,
  leaves,
  moved,
  press,
  say: async (scene: Scene) => {
    scenes[scene]();
    await settle();
    return now();
  },
  now,
  overBox,
  overHome,
  settle,
  sinks,
  standsOver,
  newsComes,
  newsNow,
  newsOver,
  taken: takenThere,
  typedNow,
  typing,
  warp,
};
export type SmallBar = typeof small;
Object.assign(window, { small });
