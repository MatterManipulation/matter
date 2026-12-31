import { expect, test } from "vitest";
import {
  answeredIn,
  cardItems,
  conversationOf,
  farAskOf,
  itemId,
  lineWho,
  rowOf,
  type WaitingItem,
  waitingItems,
  whoAsks,
} from "../src/renderer/waiting.ts";
import type { WindowId } from "../src/renderer/window-area.ts";
import type { ConfirmationRequest } from "../src/sdk/confirmations.ts";
import { targetKey } from "../src/sdk/conversations.ts";
import type { ShownAsk } from "../src/ui/frame.tsx";

const MAC = "mac-id";
const STUDIO = "studio-id";
const held = (id: string, computer = MAC): WaitingItem => ({
  computer,
  kind: "confirmation",
  id: itemId(computer, id),
  askedAt: 1,
  request: { id } as ConfirmationRequest,
});
test("what a side question asks waits on the card under its own name, answered there, and drawn in its own window alone", () => {
  const side = { kind: "side" as const, side: "b".repeat(32) };
  const approval = { id: "a1", askedAt: 2, title: "rm -rf build", options: [] };
  const items = waitingItems(
    MAC,
    [],
    { approvals: [{ ...approval, id: "m1", askedAt: 1 }], questions: [] },
    [{ owner: side, name: "Side question", approvals: [approval], questions: [] }],
  );
  expect(items.map((item) => item.id)).toEqual([
    itemId(MAC, "m1"),
    itemId(MAC, `side:${"b".repeat(32)}/a1`),
  ]);
  const [, own] = items;
  if (own?.kind !== "approval") throw new Error("unreachable");
  expect(conversationOf(own.owner)).toEqual(side);
  expect(whoAsks(own)).toEqual(["Matter's agent", "Side question"]);
  // Drawn in the side question's panel, it leaves the card; Matter's own isn't the side's.
  const drawn = new Map<WindowId, readonly ShownAsk[]>([
    ["w1" as WindowId, [{ kind: "approval", id: "a1", owner: side }]],
  ]);
  expect(cardItems(items, drawn, () => MAC).map((item) => item.id)).toEqual([itemId(MAC, "m1")]);
  const elsewhere = new Map<WindowId, readonly ShownAsk[]>([
    ["w1" as WindowId, [{ kind: "approval", id: "a1", owner: { kind: "matter" } }]],
  ]);
  expect(cardItems(items, elsewhere, () => MAC)).toHaveLength(2);
});

test("what a quark agent's helper asks is opened from its parent: that quark's agent", () => {
  const parent = {
    kind: "quark" as const,
    installation: "inst",
    key: "thread",
    record: "r".repeat(32),
  };
  const helper = { kind: "helper" as const, parent, helper: "c".repeat(32) };
  const approval = { id: "a1", askedAt: 1, title: "rm -rf build", options: [] };
  const [item] = waitingItems(MAC, [], { approvals: [], questions: [] }, [
    { owner: helper, name: "Review", approvals: [approval], questions: [] },
  ]);
  if (!item) throw new Error("unreachable");
  expect(answeredIn(item)).toEqual({ kind: "quark", installation: "inst", key: "thread" });
});

test("what a helper of another computer's tree asks is answered on the card itself: no conversation here holds it", () => {
  const tree = {
    kind: "computer" as const,
    device: "6f0c1a52-1111-4c2b-9a3e-1d2c3b4a5f60",
    tree: "c".repeat(32),
  };
  const helper = { kind: "helper" as const, parent: tree, helper: "c".repeat(32) };
  const approval = { id: "a1", askedAt: 1, title: "rm -rf build", options: [] };
  const [item] = waitingItems(MAC, [], { approvals: [], questions: [] }, [
    {
      owner: helper,
      name: "Fix the build",
      from: "Matter on studio",
      approvals: [approval],
      questions: [],
    },
  ]);
  if (!item) throw new Error("unreachable");
  expect(answeredIn(item)).toBeUndefined();
  expect(whoAsks(item)).toEqual(["Fix the build · from Matter on studio"]);
});

test("two computers' requests of one ID are two on the card, and a window in sight draws only its own computer's", () => {
  const items = [held("schedule", MAC), held("schedule", STUDIO)];
  expect(new Set(items.map((item) => item.id)).size).toBe(2);
  const drawn = new Map<WindowId, readonly ShownAsk[]>([
    ["quark:code" as WindowId, [{ kind: "confirmation", id: "schedule" }]],
  ]);
  // The Studio's window in sight draws the Studio's; the Mac's stays on the card.
  expect(cardItems(items, drawn, () => STUDIO).map((item) => item.computer)).toEqual([MAC]);
  expect(cardItems(items, drawn, () => MAC).map((item) => item.computer)).toEqual([STUDIO]);
});

test("a quark agent's place that only repeats its quark's title isn't said again: the card and the line name the quark once, then its conversation", () => {
  const quark = { kind: "quark" as const, installation: "inst", key: "k", record: "r".repeat(32) };
  const approval = { id: "a1", askedAt: 1, title: "Edit note.txt", options: [] };
  const [code, projects] = waitingItems(
    MAC,
    [],
    null,
    [
      {
        owner: quark,
        quark: { id: "code", title: "Code" },
        name: "Answer in two words",
        place: "Code",
      },
      {
        owner: { ...quark, key: "j" },
        quark: { id: "projects", title: "Projects" },
        name: "Reader",
        place: "My quarks / Reading list",
      },
    ].map((about) => ({ ...about, approvals: [approval], questions: [] })),
  );
  if (!code || !projects) throw new Error("unreachable");
  expect(whoAsks(code)).toEqual(["Code", "Answer in two words"]);
  expect(lineWho(code)).toEqual({ who: "Code", conversation: "Answer in two words" });
  // A place of its own is said where the conversation is.
  expect(whoAsks(projects)).toEqual(["Projects", "Reader in My quarks / Reading list"]);
  expect(lineWho(projects)).toEqual({ who: "Projects", conversation: "My quarks / Reading list" });
});

test("a confirmation raised for a quark's agent names who asks, then its conversation, as an agent's ask does", () => {
  const conversation = {
    kind: "quark" as const,
    installation: "p",
    key: "k",
    record: "r".repeat(32),
  };
  const [item] = waitingItems(
    MAC,
    [
      {
        id: "launch",
        askedAt: 1,
        title: "Move Launch plan",
        rows: [],
        confirmLabel: "Move",
        requester: { id: "board", installation: "board", title: "Board" },
        caller: { kind: "quark-agent", quark: "Projects", name: "Launch plan", conversation },
      } as ConfirmationRequest,
    ],
    null,
  );
  if (!item) throw new Error("unreachable");
  expect(whoAsks(item)).toEqual(["Board, for Projects", "Launch plan"]);
  expect(lineWho(item)).toEqual({ who: "Board, for Projects", conversation: "Launch plan" });
});

test("an ask a window in sight draws for another computer's conversation inside it, as a helper's column there draws its own, leaves the card: one place for one ask", () => {
  // Studio's helper, started from the Mac, asks on the Studio; the Mac's page
  // holds it as the Studio's item, and draws it in that helper's column inside
  // the Mac's own conversation window.
  const helper = {
    kind: "helper" as const,
    parent: { kind: "computer" as const, device: "mac-as-studio-knows-it", tree: "d".repeat(32) },
    helper: "d".repeat(32),
  };
  const items = waitingItems(STUDIO, [], null, [
    {
      owner: helper,
      name: "Write a note · from Matter on mac",
      approvals: [{ id: "a1", askedAt: 1, title: "Edit a file", options: [] }],
      questions: [],
    },
  ]);
  const drawn = new Map<WindowId, readonly ShownAsk[]>([
    ["conversation", [{ owner: helper, kind: "approval", id: "a1", computer: STUDIO }]],
  ]);
  expect(cardItems(items, drawn, () => MAC)).toEqual([]);
  // Out of sight, the card has it.
  expect(cardItems(items, drawn, () => undefined)).toHaveLength(1);
});

test("what this page's own computer asked of another, a helper's ask there or a quark call's card, says it is from this computer, not from its device's name there", () => {
  const mine = "mac-as-studio-knows-it";
  const helper = {
    kind: "helper" as const,
    parent: { kind: "computer" as const, device: mine, tree: "d".repeat(32) },
    helper: "d".repeat(32),
  };
  const asks = (here: string | null) =>
    waitingItems(
      STUDIO,
      [
        {
          id: "scratch",
          title: "Delete “Scratch”?",
          rows: [],
          confirmLabel: "Delete",
          requester: { id: "draw", installation: "draw", title: "Draw" },
          caller: { kind: "computer", name: "Matter on mac", device: mine },
          askedAt: 1,
        },
      ],
      null,
      [
        {
          owner: helper,
          name: "Write a note",
          from: "Matter on mac",
          approvals: [{ id: "a1", askedAt: 2, title: "Edit a file", options: [] }],
          questions: [],
        },
      ],
      here,
    ).map(whoAsks);
  // On the Mac's own page, the device that asked.
  expect(asks(mine)).toEqual([
    ["Draw, for an agent from this computer"],
    ["Write a note · from this computer"],
  ]);
  // On the Studio's, or any other page: the device's name there.
  expect(asks(null)).toEqual([
    ["Draw, for an agent from Matter on mac"],
    ["Write a note · from Matter on mac"],
  ]);
});

test("a far tree's row finds the oldest ask the card shows for that tree on that computer, a nested helper's included", () => {
  const tree = { kind: "computer" as const, device: "studio-device", tree: "e".repeat(32) };
  const root = { kind: "helper" as const, parent: tree, helper: tree.tree };
  const nested = { kind: "helper" as const, parent: tree, helper: "f".repeat(32) };
  const other = {
    kind: "helper" as const,
    parent: { ...tree, tree: "a".repeat(32) },
    helper: "a".repeat(32),
  };
  const asks = (owner: typeof root, id: string, askedAt: number) => ({
    owner,
    name: "Write a note",
    from: "Matter on studio",
    approvals: [{ id, askedAt, title: "Edit a file", options: [] }],
    questions: [],
  });
  const items = waitingItems(MAC, [], null, [
    asks(other, "o1", 1),
    asks(nested, "n1", 2),
    asks(root, "r1", 3),
  ]);
  // Only its nested helper's ask waits, or it is the oldest: that one.
  expect(farAskOf(items, root, MAC)?.id).toBe(itemId(MAC, `${targetKey(nested)}/n1`));
  expect(farAskOf(items.slice(1, 2), root, MAC)?.id).toBe(itemId(MAC, `${targetKey(nested)}/n1`));
  // Another computer's page of the same tree finds nothing here.
  expect(farAskOf(items, root, STUDIO)).toBeUndefined();
});

test("a conversation's row in the mark's menu stands for what is answered in it, on its computer alone; a quark's own request has none", () => {
  const at = (installation: string, key: string) =>
    ({ kind: "quark", installation, key, record: "r1" }) as const;
  const [asked] = waitingItems("mac", [], null, [
    {
      owner: at("code", "t1"),
      quark: { id: "code", title: "Code" },
      name: "Thread agent",
      approvals: [{ id: "a1", title: "Run a command", askedAt: 1, options: [] }],
      questions: [],
    },
  ]);
  const own = {
    computer: "mac",
    kind: "confirmation",
    id: "c1",
    askedAt: 1,
    request: { id: "c1", caller: { kind: "quark" } },
  } as unknown as WaitingItem;
  if (!asked) throw new Error("unreachable");
  expect(rowOf(asked, at("code", "t1"), "mac")).toBe(true);
  expect(rowOf(asked, at("code", "t1"), "studio")).toBe(false);
  expect(rowOf(asked, at("code", "t2"), "mac")).toBe(false);
  expect(rowOf(asked, { kind: "matter" }, "mac")).toBe(false);
  expect(rowOf(own, { kind: "matter" }, "mac")).toBe(false);
});
