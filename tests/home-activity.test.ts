import { expect, test } from "vitest";
import type { ApprovalView, QuestionView } from "../src/agent/view.ts";
import type { ActiveConversation } from "../src/renderer/conversation-activity.ts";
import { homeActivity } from "../src/renderer/home-activity.ts";
import type { On } from "../src/renderer/shell/notices.ts";
import { waitingItems } from "../src/renderer/waiting.ts";
import type { AgentStanding } from "../src/sdk/agent-state.ts";

const owner = (key: string) =>
  ({ kind: "quark", installation: "code-one", key, record: `r-${key}` }) as const;
const conversation = (
  key: string,
  state: AgentStanding,
  since: number,
  computer = "studio",
): On<ActiveConversation> => ({
  owner: owner(key),
  name: `Code · ${key}`,
  title: { quark: "Code", place: key },
  thing: key,
  engine: "codex",
  state,
  since,
  computer,
});
const approval = (id: string, more: Partial<ApprovalView>): ApprovalView => ({
  id,
  askedAt: 1,
  title: "Run",
  options: [],
  ...more,
});
const question = (id: string, message: string): QuestionView => ({
  id,
  kind: "agent",
  askedAt: 1,
  message,
  fields: [],
});
const asked = (key: string, asks: { approvals?: ApprovalView[]; questions?: QuestionView[] }) => ({
  owner: owner(key),
  quark: { id: "code", title: "Code" },
  name: key,
  approvals: [],
  questions: [],
  ...asks,
});
const words = (rows: readonly { title: string; says?: string }[]) =>
  rows.map(({ title, says }) => [title, says]);

test("each line says the thing, then what it asks or does; failed ones follow what waits", () => {
  const { needs, works } = homeActivity(
    [
      conversation("Prices", "input", 20),
      conversation("Passkeys", "approval", 10),
      conversation("Image library", "failed", 5),
      conversation("Search index", "working", 30),
      conversation("Release", "waiting", 40),
    ],
    waitingItems("studio", [], null, [
      asked("Passkeys", {
        approvals: [approval("a", { toolKind: "execute", input: "git push\n--force" })],
      }),
      asked("Prices", { questions: [question("q", "Euro only, or each harbour's own?")] }),
    ]),
  );
  expect(words(needs)).toEqual([
    ["Passkeys", "Asks to run git push"],
    ["Prices", "Euro only, or each harbour's own?"],
    ["Image library", "Failed"],
  ]);
  // Each keeps what it asks, for its card where its conversation has no place here.
  expect(needs.map(({ opens }) => opens?.item?.kind)).toEqual(["approval", "question", undefined]);
  expect(needs.map(({ sign }) => sign?.tone)).toEqual(["warn", "info", "danger"]);
  expect(words(works)).toEqual([
    ["Search index", "Code"],
    ["Release", "Waiting"],
  ]);
  expect(works.every(({ sign }) => sign === undefined)).toBe(true);
  // Whose each is, for its mark.
  expect([...needs, ...works].map(({ quark }) => quark)).toEqual(Array(5).fill("Code"));
});

test("Matter's own work says its name once", () => {
  const { works } = homeActivity(
    [
      {
        ...conversation("", "working", 1),
        owner: { kind: "matter" },
        name: "Matter",
        title: { quark: "Matter" },
        thing: "Matter",
      },
    ],
    [],
  );
  expect(words(works)).toEqual([["Matter", undefined]]);
});

test("what waits in no conversation listed is a line of its own, by when it was asked", () => {
  const request = {
    id: "clone",
    title: "Add 1 repository?",
    rows: [],
    confirmLabel: "Add",
    askedAt: 3,
    requester: { id: "code", title: "Code", installation: "code-one" },
  };
  const { needs } = homeActivity(
    [conversation("Passkeys", "approval", 10)],
    waitingItems("studio", [request], null),
  );
  expect(words(needs)).toEqual([
    ["Code", "Add 1 repository?"],
    ["Passkeys", "Pending approval"],
  ]);
  expect(needs[0]?.opens).toMatchObject({ kind: "item", item: { kind: "confirmation" } });
});

test("a conversation of the same address on another computer isn't the one that asks", () => {
  const { needs } = homeActivity(
    [conversation("Passkeys", "approval", 10, "laptop")],
    waitingItems("studio", [], null, [
      asked("Passkeys", {
        approvals: [approval("a", { toolKind: "edit", diffs: [{ path: "/a/b.ts" }] as never })],
      }),
    ]),
  );
  expect(words(needs)).toEqual([
    ["Passkeys", "Asks to edit a file: /a/b.ts"],
    ["Passkeys", "Pending approval"],
  ]);
});
