import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { WaitingDialog } from "../../../src/renderer/WaitingDialog.tsx";
import type { ConfirmationRequest, PermissionCard } from "../../../src/sdk/confirmations.ts";
import {
  type ConversationHost,
  ConversationHostContext,
} from "../../../src/ui/conversation/host.ts";
import { PendingPanel } from "../../../src/ui/conversation/RequestCards.tsx";
import { CardRow } from "../../../src/ui/conversation/ToolRows.tsx";
import { answerable, atRest } from "../at-rest.ts";
import "../../../src/renderer/index.css";

// Matter's card turning "Change your notes" on for Notes, as main stamps it:
// under the mark (one call, a long one, a tool that asks itself, two waiting),
// over a conversation's box, and the line a call's step says after it.
const root = createRoot(document.getElementById("root") as HTMLElement);

const tools = (many: boolean) =>
  (many
    ? [
        "Add a note",
        "Rename a note",
        "Publish a note",
        "Move a note to another notebook",
        "Delete a note",
        "Change a note's tags",
        "Share a notebook with someone",
        "Archive a notebook",
        "Restore a note from the archive",
        "Merge two notes",
        "Split a note at a heading",
        "Pin a note",
        "Change a note's reminder",
        "Export a notebook",
      ]
    : ["Add a note", "Rename a note", "Publish a note"]
  ).map((title) => ({ title, asks: title.startsWith("Publish") || title.startsWith("Share") }));

/** What a card that can't list every value says. */
const LEFT_OUT = "101 of its values aren't listed here. The call uses them too.";

const request = (scene: string, id = "turn-on"): ConfirmationRequest => {
  const long = scene === "long";
  const asks = scene === "asks";
  const permission: PermissionCard = {
    quark: "Notes",
    action: "Change your notes",
    asks,
    askedBy: "Claude, in “Plan the spring launch with the team”",
    call: {
      title: asks ? "Publish a note" : "Add a note",
      fields: long
        ? [
            {
              name: "title",
              value:
                "Launch plan for the spring release, with every team's notes from the planning week",
            },
            { name: "notebook", value: "Work / Planning / Spring" },
            { name: "token", value: "••••••", masked: true },
            {
              name: "body",
              value: Array.from(
                { length: 24 },
                (_, at) => `Line ${at + 1}: what each team brings to the launch, and by when.`,
              ).join("\n"),
            },
          ]
        : [{ name: "title", value: "Launch plan" }],
    },
    covers: tools(long),
  };
  return {
    id,
    title: "Turn on “Change your notes” for Notes?",
    ...(long ? { summary: LEFT_OUT } : {}),
    rows: [],
    confirmLabel: asks ? "Turn on" : "Turn on and do this",
    declineLabel: "Keep off",
    deliberate: true,
    requester: { id: "notes", title: "Notes", installation: "notes" },
    caller: { kind: "matter-agent" },
    askedAt: Date.now(),
    permission,
  };
};

const host = {
  connection: { computer: "", agent: undefined, confirmations: undefined, base: "" },
  quarks: {
    icon: () => undefined,
    senderIcon: () => undefined,
    tool: () => ({ title: "Add a note", quark: "Notes", icon: undefined }),
  },
} as Partial<ConversationHost> as ConversationHost;

const ENDINGS = [
  "Turned on “Change your notes” for Notes.",
  "“Change your notes” stays off for Notes, and agents can't ask for it again. You can turn it on in Settings → Allowed actions.",
  "No answer: “Change your notes” is still off for Notes, and nothing ran.",
];

/** One scene: `waiting-<one|long|asks|two>`, `waiting-long-open` (its Details
 * open), `panel`, or `endings`. */
function draw(scene: string) {
  flushSync(() => root.render(null));
  if (scene === "panel")
    return flushSync(() =>
      root.render(
        <ConversationHostContext.Provider value={host}>
          <div
            className="matter-conversation conversation"
            style={{ height: "100dvh", justifyContent: "flex-end", padding: "0 8px" }}
          >
            <PendingPanel
              onOpenLink={() => {}}
              asks={[
                {
                  request: {
                    owner: { kind: "matter" },
                    kind: "confirmation",
                    request: request("one"),
                  },
                },
              ]}
              calls={new Map()}
            />
            <div className="conversation-composer" style={{ height: 60 }} />
          </div>
        </ConversationHostContext.Provider>,
      ),
    );
  if (scene === "endings")
    return flushSync(() =>
      root.render(
        <ConversationHostContext.Provider value={host}>
          <div className="matter-conversation" style={{ padding: 16, display: "grid", gap: 12 }}>
            {ENDINGS.map((ended, at) => (
              <CardRow
                key={ended}
                row={{
                  kind: "card",
                  id: `step-${at}`,
                  at,
                  turn: null,
                  owner: { id: "notes", title: "Notes" },
                  tool: "matter_notes_add",
                  ended,
                }}
              />
            ))}
          </div>
        </ConversationHostContext.Provider>,
      ),
    );
  const kind = scene.replace("waiting-", "").replace("-open", "");
  const items = (kind === "two" ? ["one", "long"] : [kind]).map((each, at) => ({
    computer: "this",
    kind: "confirmation" as const,
    id: `turn-on-${at}`,
    askedAt: Date.now() + at,
    request: request(each, `turn-on-${at}`),
  }));
  flushSync(() =>
    root.render(
      <WaitingDialog
        items={items}
        pick={{ id: "turn-on-0" }}
        iconOf={() => undefined}
        answer={async () => ({ ok: true })}
        approve={async () => true}
        reply={async () => true}
        onLater={() => {}}
        go={() => {}}
        shows={() => true}
        computerOf={() => undefined}
        top={54}
      />,
    ),
  );
  // Its Details opened, as the person reads the call's values.
  if (scene.endsWith("-open"))
    flushSync(() => document.querySelector<HTMLButtonElement>(".confirm-details-toggle")?.click());
}

/** How the card sits: its box, the answers (in view, and pressable where
 * drawn), and every box inside it that scrolls. */
function read() {
  const card =
    document.querySelector<HTMLElement>('[role="dialog"]') ??
    document.querySelector<HTMLElement>(".conversation-pending");
  if (!card) return { card: null };
  const answers = [...card.querySelectorAll<HTMLButtonElement>(".confirm-answers button")];
  const scrolling = [card, ...card.querySelectorAll<HTMLElement>("*")].filter((element) => {
    const { overflowY } = getComputedStyle(element);
    return (
      (overflowY === "auto" || overflowY === "scroll") &&
      element.scrollHeight > element.clientHeight + 1
    );
  });
  const said = [...card.querySelectorAll("p")].find((each) => each.textContent === LEFT_OUT);
  const line = said?.getBoundingClientRect();
  const { top, bottom, left, right, height } = card.getBoundingClientRect();
  return {
    card: { top, bottom, left, right, height },
    viewport: { width: innerWidth, height: innerHeight },
    sideways: document.documentElement.scrollWidth > innerWidth,
    scrolling: scrolling.map((element) => element.className),
    /** The sentence on what isn't listed: all of it drawn, before any scrolling. */
    leftOut:
      said &&
      line &&
      said.scrollWidth <= said.clientWidth &&
      [line.top + 1, line.bottom - 1].every((y) =>
        said.contains(document.elementFromPoint(line.left + 1, y)),
      ),
    answers: answers.map((button) => {
      const box = button.getBoundingClientRect();
      const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2);
      return {
        label: button.textContent,
        inView:
          box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth,
        uncovered: hit === button || button.contains(hit),
      };
    }),
  };
}

const ready = async () => {
  await atRest();
  await answerable(".confirm-answers button");
};

Object.assign(window, { draw, read, ready });
