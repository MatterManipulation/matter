import * as Schema from "effect/Schema";
import { afterEach, expect, test, vi } from "vitest";
import { STRICT } from "../src/home/file.ts";
import { MATTER_AGENT, outsideCaller, quarkCaller } from "../src/quark-host/callers.ts";
import type { JsonValue } from "../src/sdk/json.ts";
import type { QuarkNotification } from "../src/sdk/notifications.ts";
import { MATTER_AGENT_NOTES_PER_MINUTE, NOTIFICATION_LIMITS } from "../src/sdk/notifications.ts";
import { agentNoteSchema, notificationSchema } from "../src/sdk/notifications-schema.ts";
import { placeSchema } from "../src/sdk/places-schema.ts";
import { fixture } from "./fixture.ts";
import { testHost } from "./host-fixture.ts";
import { callNow } from "./page-call.ts";
import { tempFolder } from "./temp-folder.ts";

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
});

test("a quark's notifications reach Matter as its own, once their place is one of its views", async () => {
  const root = await tempFolder("quark-notify");
  const { home, installed } = await fixture(root);
  const notifications: { quark: string; notification: QuarkNotification }[] = [];
  const host = testHost(installed, home, {
    notify: (quark, notification) => {
      notifications.push({ quark: quark.id, notification });
      return "shown";
    },
  });
  cleanups.push(() => host.dispose());
  await host.start();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(0);
  const notify = (notification: JsonValue) =>
    callNow(host, "fixture", {
      service: "fixture.workspace",
      member: "notify",
      input: notification,
    });

  await expect(
    notify({ title: "Report due", place: { view: "main" }, key: "report" }),
  ).resolves.toBeNull();
  // It arrives before the call's answer, on the same channel.
  expect(notifications).toEqual([
    {
      quark: "fixture",
      notification: { title: "Report due", place: { view: "main" }, key: "report" },
    },
  ]);

  // A place the quark has no view for, or params its view doesn't take, go nowhere.
  await expect(notify({ title: "Lost", place: { view: "constructor" } })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  await expect(
    notify({ title: "Odd", place: { view: "main", params: { id: 1 } } }),
  ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  expect(notifications).toHaveLength(1);

  // A notification the kit refuses throws in the quark, and never leaves it.
  await expect(notify({ title: " " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(notify({ title: "Spoofed", quark: "other" })).rejects.toMatchObject({
    code: "INVALID_INPUT",
  });
  expect(notifications).toHaveLength(1);
});

test("what a quark tells Matter's agent reaches Matter as its own; past its rate the quark hears it refused", async () => {
  const root = await tempFolder("quark-notify");
  const { home, installed } = await fixture(root);
  const told: { quark: string; text: string }[] = [];
  const host = testHost(installed, home, {
    tellAgent: async (from, to, text) => {
      if (to.kind === "matter") told.push({ quark: from.id, text });
    },
  });
  cleanups.push(() => host.dispose());
  await host.start();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(0);
  const tell = (text: string) =>
    callNow(host, "fixture", {
      service: "fixture.workspace",
      member: "notifyAgent",
      input: { text },
    });

  await expect(tell("  Field Notes v2: 3 new comments ")).resolves.toBe("sent");
  expect(told).toEqual([{ quark: "fixture", text: "Field Notes v2: 3 new comments" }]);
  // Text the kit refuses throws in the quark, and never leaves it.
  await expect(tell(" ")).rejects.toMatchObject({ code: "INVALID_INPUT" });
  await expect(tell("x".repeat(1001))).rejects.toMatchObject({ code: "INVALID_INPUT" });

  // Within its rate each goes on; past it, the quark hears the note was refused.
  for (let n = 2; n <= MATTER_AGENT_NOTES_PER_MINUTE; n++)
    await expect(tell(`note ${n}`)).resolves.toBe("sent");
  await expect(tell("one too many")).rejects.toMatchObject({ code: "AGENT_NOTES_LIMIT" });
  expect(told).toHaveLength(MATTER_AGENT_NOTES_PER_MINUTE);
  expect(told.map((entry) => entry.text)).not.toContain("one too many");
});

test("what a quark tells an agent behind its call reaches that agent as the quark's, each agent within its own rate", async () => {
  const root = await tempFolder("quark-notify");
  const { home, installed } = await fixture(root, { operationMember: "tellAgent" });
  const told: { from: string; to: unknown; text: string }[] = [];
  const host = testHost(installed, home, {
    describeAgent: async () => ({
      record: "ab".repeat(16),
      quark: { id: "fixture", title: "Fixture" },
      name: "Builder",
    }),
    tellAgent: async (from, to, text) => {
      told.push({ from: from.id, to, text });
    },
  });
  cleanups.push(() => host.dispose());
  await host.start();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(0);
  const builder = quarkCaller(
    { installation: installed[0]?.installation ?? "missing", key: "c1-builder" },
    "ab".repeat(16),
  );
  const tell = (caller: typeof builder, text: string) =>
    host.runTool("fixture", "matter_fixture_get", { text }, undefined, undefined, caller);

  await expect(tell(builder, "Ada sent 2 comments on step 3")).resolves.toMatchObject({
    content: [{ text: "sent" }],
  });
  await expect(tell(MATTER_AGENT, "Step 3 was approved")).resolves.toMatchObject({
    content: [{ text: "sent" }],
  });
  expect(told).toEqual([
    {
      from: "fixture",
      to: {
        kind: "quark",
        installation: installed[0]?.installation,
        key: "c1-builder",
        record: "ab".repeat(16),
      },
      text: "Ada sent 2 comments on step 3",
    },
    { from: "fixture", to: { kind: "matter" }, text: "Step 3 was approved" },
  ]);
  // The rate is per agent: one agent past it leaves another reachable.
  for (let n = 2; n <= MATTER_AGENT_NOTES_PER_MINUTE; n++)
    await expect(tell(builder, `note ${n}`)).resolves.toMatchObject({
      content: [{ text: "sent" }],
    });
  await expect(tell(builder, "one too many")).rejects.toMatchObject({ code: "AGENT_NOTES_LIMIT" });
  await expect(tell(MATTER_AGENT, "still reachable")).resolves.toMatchObject({
    content: [{ text: "sent" }],
  });
  // An agent outside Matter is told by the id its call carried too, and main
  // says it takes no notes.
  const before = told.length;
  await expect(tell(outsideCaller("session", "Client"), "anyone there?")).rejects.toMatchObject({
    code: "AGENT_UNAVAILABLE",
    detail: { reason: "AGENT_OUTSIDE" },
  });
  expect(told).toHaveLength(before);
});

test("Matter's agent hears a quark within one rate, told by name or as the agent behind a call", async () => {
  const root = await tempFolder("quark-notify");
  const { home, installed } = await fixture(root, { operationMember: "tellAgent" });
  const host = testHost(installed, home, { tellAgent: async () => {} });
  cleanups.push(() => host.dispose());
  await host.start();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(0);
  const call = (member: string, args: JsonValue) =>
    callNow(host, "fixture", { service: "fixture.workspace", member, input: args });
  for (let n = 1; n <= MATTER_AGENT_NOTES_PER_MINUTE; n++)
    await expect(call("notifyAgent", { text: `note ${n}` })).resolves.toBe("sent");
  await expect(
    host.runTool(
      "fixture",
      "matter_fixture_get",
      { text: "one more" },
      undefined,
      undefined,
      MATTER_AGENT,
    ),
  ).rejects.toMatchObject({ code: "AGENT_NOTES_LIMIT" });
});

test("notification bounds count code points, text is trimmed and nested extras are refused", () => {
  const decode = Schema.decodeUnknownSync(notificationSchema, STRICT);
  const { titleChars, bodyChars, keyChars } = NOTIFICATION_LIMITS;
  expect(decode({ title: " Done 🌍 ", body: " Details " })).toEqual({
    title: "Done 🌍",
    body: "Details",
  });
  expect(Schema.decodeUnknownSync(agentNoteSchema)(" Note ")).toBe("Note");
  expect(
    decode({
      title: "🌍".repeat(titleChars),
      body: "🌍".repeat(bodyChars),
      key: "🌍".repeat(keyChars),
    }).title,
  ).toBe("🌍".repeat(titleChars));
  for (const value of [
    { title: "🌍".repeat(titleChars + 1) },
    { title: "Done", body: "🌍".repeat(bodyChars + 1) },
    { title: "Done", key: "🌍".repeat(keyChars + 1) },
    { title: "Done", place: { view: "main", extra: true } },
  ])
    expect(() => decode(value)).toThrow();
});

test("places reject extra fields and non-JSON data, and keep a prototype key as data", () => {
  const decode = Schema.decodeUnknownSync(placeSchema, STRICT);
  for (const value of [
    { view: "main", extra: true },
    { view: "main", params: { value: Infinity } },
  ])
    expect(() => decode(value)).toThrow();
  const params = JSON.parse('{"__proto__":{"hidden":true},"answer":[null,true,42]}');
  const place = decode({ view: "main", params });
  expect(Object.keys(place.params ?? {})).toEqual(["__proto__", "answer"]);
  expect(place.params?.answer).toEqual([null, true, 42]);
  expect(Object.getPrototypeOf(place.params)).toBe(Object.prototype);
  expect(({} as { hidden?: boolean }).hidden).toBeUndefined();
});
