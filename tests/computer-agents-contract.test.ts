import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vitest";
import { LINKED_REPLIES } from "../src/agent/protocol.ts";
import {
  COMPUTER_IMAGE_MAX_BYTES,
  FOLLOW_WAIT_MAX_MS,
  FOLLOWED_MAX,
  TOLD_MAX,
} from "../src/contract/computer-agents.ts";
import {
  computerHelpersAnswerSchema,
  computerHelpersAskedSchema,
  computerToolAnswerSchema,
  computerToolAskedSchema,
} from "../src/contract/computer-agents-schema.ts";
import { QUARK_LIMITS } from "../src/sdk/limits.ts";

const decodes =
  <S extends Schema.Top>(schema: S) =>
  (value: unknown) =>
    Result.isSuccess(
      Schema.decodeUnknownResult(schema as never, { onExcessProperty: "error" })(value),
    );
const toolAsked = decodes(computerToolAskedSchema);
const toolAnswer = decodes(computerToolAnswerSchema);
const followAsked = decodes(computerHelpersAskedSchema);
const followAnswer = decodes(computerHelpersAnswerSchema);

const ID = "a".repeat(32);
const bound = { access: "asks", run: 1, at: 1 };
const origin = {
  conversation: { kind: "matter" },
  call: "call-1",
  helper: ID,
  bound,
};
const start = { build: "b", tool: "matter_subagent_start", input: { prompt: "go" }, origin };
const followed = { helper: ID, bound, stop: false };
const ended = (id: string) => ({
  id,
  kind: "ended",
  state: "done",
  message: { text: "It answered" },
});

describe("one call of a tool from another computer", () => {
  it("takes a start with its origin, a tree's tool with its helper, and the engines", () => {
    expect(toolAsked(start)).toBe(true);
    expect(toolAsked({ build: "b", tool: "matter_subagent_read", input: {}, helper: ID })).toBe(
      true,
    );
    expect(toolAsked({ build: "b", tool: "matter_engines", input: {} })).toBe(true);
  });

  it("refuses a tool outside the set, a start without its origin, a tree's tool without its tree", () => {
    expect(toolAsked({ build: "b", tool: "matter_computer_add", input: {} })).toBe(false);
    // Its waits are the follow's: another computer asks none of a tree here.
    expect(toolAsked({ build: "b", tool: "matter_subagent_wait", input: {}, helper: ID })).toBe(
      false,
    );
    expect(toolAsked({ build: "b", tool: "matter_subagent_start", input: {} })).toBe(false);
    expect(toolAsked({ build: "b", tool: "matter_subagent_send", input: {} })).toBe(false);
  });

  it("takes a message only with its bound, and no other tree's tool with one", () => {
    const send = { build: "b", tool: "matter_subagent_send", input: {}, helper: ID };
    expect(toolAsked(send)).toBe(false);
    expect(toolAsked({ ...send, bound })).toBe(true);
    expect(toolAsked({ ...send, bound: { access: "asks" } })).toBe(false);
    expect(toolAsked({ ...send, tool: "matter_subagent_read", bound })).toBe(false);
  });

  it("takes installs and screenshot, and refuses tools outside the closed list", () => {
    for (const tool of ["matter_quark_install", "matter_quark_install_folder", "matter_screenshot"])
      expect(toolAsked({ build: "b", tool, input: {} }), tool).toBe(true);
    for (const tool of [
      "matter_quark_remove",
      "matter_quark_switch",
      "matter_quark_restart",
      "matter_quark_upstream",
      "matter_marketplaces",
      "matter_marketplace_add",
      "matter_marketplace_remove",
      "matter_schedules",
      "matter_schedule_set",
      "matter_schedule_remove",
      "matter_schedule_run",
    ])
      expect(toolAsked({ build: "b", tool, input: {} }), tool).toBe(false);
  });

  it("answers text or bounded images, and refuses empty, unsupported, too many or oversized images", () => {
    for (const mimeType of ["image/png", "image/jpeg", "image/webp", "image/gif"])
      expect(toolAnswer({ content: [{ type: "image", mimeType, data: "aGVsbG8=" }] })).toBe(true);
    expect(toolAnswer({ content: [{ type: "image", mimeType: "image/png", data: "" }] })).toBe(
      false,
    );
    expect(
      toolAnswer({ content: [{ type: "image", mimeType: "image/svg+xml", data: "aGVsbG8=" }] }),
    ).toBe(false);
    expect(
      toolAnswer({
        content: [
          {
            type: "image",
            mimeType: "image/png",
            data: "A".repeat(COMPUTER_IMAGE_MAX_BYTES + 1),
          },
        ],
      }),
    ).toBe(false);
    // Total image bytes across multiple parts are bounded too.
    expect(
      toolAnswer({
        content: [
          {
            type: "image",
            mimeType: "image/png",
            data: "A".repeat(Math.floor(COMPUTER_IMAGE_MAX_BYTES / 2) + 1),
          },
          {
            type: "image",
            mimeType: "image/png",
            data: "A".repeat(Math.floor(COMPUTER_IMAGE_MAX_BYTES / 2) + 1),
          },
        ],
      }),
    ).toBe(false);
    expect(
      toolAnswer({
        content: Array.from({ length: QUARK_LIMITS.images + 1 }, () => ({
          type: "image",
          mimeType: "image/png",
          data: "aGVsbG8=",
        })),
      }),
    ).toBe(false);
  });

  it("refuses an origin past its bounds", () => {
    expect(toolAsked({ ...start, origin: { ...origin, helper: "not-hex" } })).toBe(false);
    expect(
      toolAsked({ ...start, origin: { ...origin, bound: { ...bound, access: "everything" } } }),
    ).toBe(false);
    expect(toolAsked({ ...start, origin: { ...origin, folder: "relative/path" } })).toBe(false);
    expect(toolAsked({ ...start, origin: { ...origin, folder: "/work" } })).toBe(true);
    expect(toolAsked({ ...start, origin: { ...origin, call: "x".repeat(257) } })).toBe(false);
    expect(toolAsked({ ...start, extra: true })).toBe(false);
  });
});

describe("the follow", () => {
  it("takes up to the most helpers and the longest wait, and no more", () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, at) => ({
        ...followed,
        helper: at.toString(16).padStart(32, "0"),
      }));
    expect(
      followAsked({ build: "b", helpers: many(FOLLOWED_MAX), waitMs: FOLLOW_WAIT_MAX_MS }),
    ).toBe(true);
    expect(followAsked({ build: "b", helpers: many(FOLLOWED_MAX + 1), waitMs: 0 })).toBe(false);
    expect(followAsked({ build: "b", helpers: [followed], waitMs: FOLLOW_WAIT_MAX_MS + 1 })).toBe(
      false,
    );
    expect(followAsked({ build: "b", helpers: [followed], waitMs: 1.5 })).toBe(false);
  });

  const standing = { id: "s1", asks: { approvals: 0, questions: [] } };
  it("answers each helper where it stands, or gone, with at most the most told", () => {
    const told = (count: number) => Array.from({ length: count }, (_, at) => ended(`e${at}`));
    expect(followAnswer({ helpers: [{ helper: ID, standing, told: told(TOLD_MAX) }] })).toBe(true);
    expect(followAnswer({ helpers: [{ helper: ID, standing, told: told(TOLD_MAX + 1) }] })).toBe(
      false,
    );
    expect(followAnswer({ helpers: [{ helper: ID, standing: "gone", told: [] }] })).toBe(true);
    expect(followAnswer({ helpers: [{ helper: ID, told: [] }] })).toBe(false);
    expect(followAnswer({ helpers: [] })).toBe(true);
  });

  it("refuses a told thing of no kind it knows, and a standing that settled in no way it knows", () => {
    expect(
      followAnswer({ helpers: [{ helper: ID, standing, told: [{ id: "x", kind: "paused" }] }] }),
    ).toBe(false);
    expect(
      followAnswer({
        helpers: [
          { helper: ID, standing: { ...standing, settled: { state: "paused" } }, told: [] },
        ],
      }),
    ).toBe(false);
  });
});

describe("the agent process's answers to another computer's requests", () => {
  it("are read as what each request is answered with, and nothing else passes", () => {
    const reads = <K extends keyof typeof LINKED_REPLIES>(kind: K, value: unknown) =>
      Result.isSuccess(
        Schema.decodeUnknownResult(LINKED_REPLIES[kind], { onExcessProperty: "error" })(value),
      );
    expect(reads("start", { text: "Started", failed: false })).toBe(true);
    expect(reads("start", { helpers: [] })).toBe(false);
    expect(reads("changes", { helpers: [] })).toBe(true);
    expect(reads("changes", { text: "Started", failed: false })).toBe(false);
    const helper = { kind: "helper", parent: { kind: "matter" }, helper: ID };
    expect(reads("apply", [helper])).toBe(true);
    expect(reads("close-device", [{ kind: "matter" }])).toBe(false);
  });
});
