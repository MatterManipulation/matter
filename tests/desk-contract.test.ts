import { expect, it } from "@effect/vitest";
import * as Arbitrary from "effect/Arbitrary";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expectTypeOf, test } from "vitest";
import {
  ChooserUnavailable,
  type DESK,
  type DeskService,
  deskEntries,
  deskFailure,
  WindowRecordingFailed,
  WindowRecordingUnavailable,
} from "../src/contract/desk.ts";
import type { DictationEvent } from "../src/contract/desk-dictation.ts";
import { PageStopped, PageTimedOut, type WebDeskEvent } from "../src/contract/desk-web.ts";
import { readToClient, readToServer, written } from "../src/contract/frames.ts";
import type { DeskGone } from "../src/door/desk.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import { failureOf } from "../src/sdk/errors.ts";
import { IPC_FAILURE } from "../src/sdk/ipc-failure.ts";
import { webRequestSchema } from "../src/sdk/web-schema.ts";
import type { AttentionDesk } from "../src/server/attention.ts";
import type { ChooserDesk } from "../src/server/choosers.ts";
import type { OpenDesk, UpdateDesk, WebDesk, WindowDesk } from "../src/server/desks.ts";
import type { DictationDesk } from "../src/server/dictation-desk.ts";
import { manifestSchema, releaseFileSchema, untrusted } from "../src/updates/manifest.ts";

const options = { arbitrary: { seed: "matter-desk-20261119", runs: 50, size: 8 } };
const STRICT = { onExcessProperty: "error" } as const;

/** Whether every string in `value` is well-formed UTF-16: CBOR's text is
 * UTF-8, which carries no lone surrogate, so one arrives as U+FFFD, as it
 * does on the page's table. */
const wellFormed = (value: unknown): boolean =>
  typeof value === "string"
    ? value.isWellFormed()
    : Array.isArray(value)
      ? value.every(wellFormed)
      : typeof value === "object" && value !== null
        ? Object.entries(value).every(([key, each]) => key.isWellFormed() && wellFormed(each))
        : true;
/** A schema's values the codec carries as they are. */
const carried = <A>(schema: Schema.Codec<A>) =>
  Arbitrary.schema(schema).pipe(Arbitrary.filter(wellFormed));

const handle = "0123456789abcdef0123456789abcdef";
/** One of each event the shell says of its web surfaces and pages. */
const webSaid: readonly WebDeskEvent[] = [
  { type: "web", run: "run-1", event: { type: "closed", handle, reason: "stopping" } },
  {
    type: "window",
    push: "matter.web.onShortcut",
    args: [
      handle,
      { key: "k", code: "KeyK", altKey: false, ctrlKey: true, metaKey: false, shiftKey: false },
    ],
  },
  { type: "window", push: "matter.web.onFocusBack", args: [handle] },
  { type: "window", push: "matter.web.onRecording", args: [handle, true] },
  { type: "window", push: "matter.pages.onHeight", args: ["matter-page://a/", 320] },
  { type: "window", push: "matter.pages.onWheel", args: ["matter-page://a/"] },
  { type: "window", push: "matter.pages.onEscape", args: ["matter-page://a/"] },
];

/** Arguments drawn by hand where a check can't be drawn from: a quark's ID
 * is checked by its rules, which no arbitrary knows. */
const drawn: Readonly<Record<string, Arbitrary.Arbitrary<readonly unknown[]>>> = {
  "web.request": carried(webRequestSchema).pipe(
    Arbitrary.map((request) => [
      {
        run: "run-1",
        identity: { id: "pages", installation: "inst1", revision: "r1" },
        request,
        person: true,
      },
    ]),
  ),
};

/** Answers drawn by hand where a check can't be drawn from: an archive's
 * address is checked by its rules, which no arbitrary knows. */
const answers: Readonly<Record<string, Arbitrary.Arbitrary<unknown>>> = {
  "update.verify": carried(
    Schema.Struct({
      ...manifestSchema.fields,
      archive: Schema.Struct({
        ...releaseFileSchema.fields,
        url: Schema.Literal("https://mattermanipulation.com/updates/linux-x64/Matter.tar.gz"),
      }),
    }),
  ),
};

/** One failure of each that a call of the table gives, by the call's path. */
const failures: Readonly<Record<string, readonly unknown[]>> = {
  "chooser.folder": [new ChooserUnavailable()],
  "chooser.file": [new ChooserUnavailable()],
  "chooser.saveAs": [new ChooserUnavailable()],
  "window.record": [new WindowRecordingUnavailable()],
  "window.recorded": [
    new WindowRecordingFailed({ why: "bytes" }),
    new WindowRecordingFailed({ why: "encoder" }),
  ],
  "update.verify": [untrusted("latest.json's signature doesn't match Matter's release key")],
  "web.drawPage": [
    new PageStopped({ reason: "crashed", console: [{ level: "error", text: "boom" }] }),
    new PageTimedOut({ console: [], more: 3 }),
  ],
  // Any of Matter's, as the shell met it: it arrives as it was, words and fields.
  "web.request": [
    matterFailureOf({
      code: "WEB_TOO_MANY",
      message: "Too many pages are open.",
      guidance: "Close one.",
      agentGuidance: "Close a page you opened.",
      detail: { what: "pages", most: 64 },
    }),
  ],
};

// What the server asks crosses as a call to the desk and its answer as a
// reply; what the desk tells crosses to the server. Each value of each
// entry's schema is the value that arrives, read by the same schema.
for (const { path, kind, entry } of deskEntries()) {
  if (entry.kind === "call") {
    const args = entry.args as Schema.Codec<readonly unknown[]>;
    const result = entry.result as Schema.Codec<unknown>;
    it.effect.prop(
      `${path}'s arguments and answer survive the door's frames`,
      { sent: drawn[path] ?? carried(args), answered: answers[path] ?? carried(result) },
      ({ sent, answered }) =>
        Effect.sync(() => {
          const call = readToClient(written({ type: "call", id: 0, path, args: [...sent] }));
          if (call.type !== "call") throw new Error(`${path} arrived as a ${call.type}`);
          expect(Schema.decodeUnknownSync(args, STRICT)(call.args)).toEqual(sent);
          const reply = readToServer(written({ type: "reply", id: 0, value: answered }));
          if (reply.type !== "reply")
            throw new Error(`${path}'s answer arrived as a ${reply.type}`);
          expect(Schema.decodeUnknownSync(result, STRICT)(reply.value)).toEqual(answered);
        }),
      options,
    );
  } else if (path === "web") {
    // Its payloads are taken on the shell's word, with no schema to draw
    // values from: one of each kind it says.
    it.effect(`${kind} ${path} survives the door's frames`, () =>
      Effect.sync(() => {
        for (const told of webSaid) {
          const call = readToServer(written({ type: "call", id: 0, path, args: [told] }));
          if (call.type !== "call") throw new Error(`${path} arrived as a ${call.type}`);
          const args = entry.args as Schema.Codec<readonly unknown[]>;
          expect(Schema.decodeUnknownSync(args, STRICT)(call.args)).toEqual([told]);
        }
      }),
    );
  } else {
    const args = entry.args as Schema.Codec<readonly unknown[]>;
    const result = entry.result as Schema.Codec<unknown>;
    it.effect.prop(
      `${kind} ${path} and its answer survive the door's frames`,
      { told: carried(args), answered: carried(result) },
      ({ told, answered }) =>
        Effect.sync(() => {
          const call = readToServer(written({ type: "call", id: 0, path, args: [...told] }));
          if (call.type !== "call") throw new Error(`${path} arrived as a ${call.type}`);
          expect(Schema.decodeUnknownSync(args, STRICT)(call.args)).toEqual(told);
          const reply = readToClient(written({ type: "reply", id: 0, value: answered }));
          if (reply.type !== "reply")
            throw new Error(`${path}'s answer arrived as a ${reply.type}`);
          expect(Schema.decodeUnknownSync(result, STRICT)(reply.value)).toEqual(answered);
        }),
      options,
    );
  }
}

it.effect("a failure each call gives crosses the door's frames whole and is its class again", () =>
  Effect.sync(() => {
    const giving = deskEntries().filter(
      ({ entry }) => entry.kind === "call" && entry.failure !== Schema.Never,
    );
    expect(giving.map(({ path }) => path).sort()).toEqual(Object.keys(failures).sort());
    for (const { path, entry } of giving) {
      if (entry.kind !== "call") continue;
      for (const failure of failures[path] ?? []) {
        const sent = { [IPC_FAILURE]: true as const, ...failureOf(failure) };
        const frame = readToServer(written({ type: "failed", id: 0, failure: sent as never }));
        if (frame.type !== "failed") throw new Error(`${path} failed as a ${frame.type}`);
        const back = deskFailure(entry.failure, matterFailureOf(frame.failure));
        expect(back).toBeDefined();
        expect(Object.getPrototypeOf(back)).toBe(Object.getPrototypeOf(failure));
        expect(failureOf(back)).toEqual(failureOf(failure));
      }
    }
    // A failure a call doesn't give is none of its own.
    const folder = deskEntries().find(({ path }) => path === "chooser.folder")?.entry;
    if (folder?.kind !== "call") throw new Error("chooser.folder is a call");
    expect(
      deskFailure(folder.failure, matterFailureOf({ code: "PAGE_TIMED_OUT", message: "Late" })),
    ).toBeUndefined();
  }),
);

test("every desk service is its part of the table: no member the table lacks, none it doesn't hold", () => {
  // Attention is only told: with no desk, nothing. Every other is asked, and fails with none.
  expectTypeOf<AttentionDesk["Service"]>().toEqualTypeOf<DeskService<"attention">>();
  expectTypeOf<ChooserDesk["Service"]>().toEqualTypeOf<DeskService<"chooser", DeskGone>>();
  expectTypeOf<OpenDesk["Service"]>().toEqualTypeOf<DeskService<"open", DeskGone>>();
  expectTypeOf<WindowDesk["Service"]>().toEqualTypeOf<DeskService<"window", DeskGone>>();
  expectTypeOf<UpdateDesk["Service"]>().toEqualTypeOf<DeskService<"update", DeskGone>>();
  expectTypeOf<WebDesk["Service"]>().toEqualTypeOf<DeskService<"web", DeskGone>>();
  expectTypeOf<Omit<DictationDesk["Service"], "events">>().toEqualTypeOf<
    DeskService<"dictation", DeskGone>
  >();
  expectTypeOf<(typeof DESK.events.dictation.args)["Type"]>().toEqualTypeOf<
    readonly [DictationEvent]
  >();
  expectTypeOf<keyof typeof DESK.calls>().toEqualTypeOf<
    "attention" | "chooser" | "open" | "window" | "update" | "dictation" | "web"
  >();
  expectTypeOf<keyof AttentionDesk["Service"]>().toEqualTypeOf<
    "badge" | "notify" | "close" | "attend" | "nudge" | "front"
  >();
  // A value the schema doesn't describe can't be passed.
  const note: Parameters<AttentionDesk["Service"]["notify"]>[1] = { title: "Matter", body: "" };
  // @ts-expect-error A notification's words are its title and its body, both strings.
  const unsaid: Parameters<AttentionDesk["Service"]["notify"]>[1] = { title: "Matter" };
  expect([note, unsaid]).toHaveLength(2);
});
