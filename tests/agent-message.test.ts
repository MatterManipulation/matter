import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { expect, test } from "vitest";
import { AGENT_MESSAGE_MAX, agentMessageSchema } from "../src/sdk/agents.ts";

const message = { id: "message", from: { kind: "person" as const } };
const item = { kind: "link" as const, url: "https://example.com/notes", title: "Notes" };

test("messages need words or context and preserve the text the caller supplied", () => {
  for (const text of ["", " \n\t"])
    expect(
      Schema.decodeUnknownSync(agentMessageSchema, { onExcessProperty: "error" })({
        ...message,
        text,
        context: [item],
      }),
    ).toEqual({
      ...message,
      text,
      context: [item],
    });
  expect(
    Schema.decodeUnknownSync(agentMessageSchema, { onExcessProperty: "error" })({
      ...message,
      text: " hello ",
    }).text,
  ).toBe(" hello ");
  for (const text of ["", " \n\t"])
    for (const context of [undefined, []])
      expect(
        Result.isSuccess(
          Schema.decodeUnknownResult(agentMessageSchema, { onExcessProperty: "error" })({
            ...message,
            text,
            context,
          }),
        ),
      ).toBe(false);
});

test("context-only messages carry fifty items and refuse excess count or bytes", () => {
  expect(
    Result.isSuccess(
      Schema.decodeUnknownResult(agentMessageSchema, { onExcessProperty: "error" })({
        ...message,
        text: "",
        context: Array(50).fill(item),
      }),
    ),
  ).toBe(true);
  for (const input of [
    { ...message, id: "" },
    { ...message, id: "x".repeat(129) },
    { ...message, text: "x".repeat(AGENT_MESSAGE_MAX + 1) },
    { ...message, context: Array(51).fill(item) },
    { ...message, context: [{ kind: "link", url: "invalid" }] },
    { ...message, from: { kind: "other" } },
    { ...message, extra: true },
  ])
    expect(
      Result.isSuccess(
        Schema.decodeUnknownResult(agentMessageSchema, { onExcessProperty: "error" })({
          text: "",
          context: [item],
          ...input,
        }),
      ),
    ).toBe(false);
});
