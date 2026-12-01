import { QUARK_LIMITS } from "./limits.ts";

export const CONTEXT_LIMITS = {
  titleChars: 200,
  /** What has no address goes as text, as long as an agent's tool answer may be. */
  textBytes: QUARK_LIMITS.agentResultBytes,
  /** One item as JSON, with everything it carries. */
  itemBytes: 81_920,
  pathChars: 4_096,
  urlChars: 4_096,
} as const;

/** A passage the person quoted from an answer, sent with their message as words. */
export type { Quote } from "./context-items-schema.ts";

/** Keeps a message's quoted passages a list a person can still read; bytes are capped apart. */
export const QUOTES_PER_MESSAGE = 50;

/** Keeps a message's context a list a person can still read; bytes are capped apart. */
export const CONTEXT_ITEMS_PER_MESSAGE = 50;

export type ContextItem = typeof import("./context-items-schema.ts").contextItemSchema.Type;

/** The name Matter shows for an item a message carries. */
export const contextTitle = (item: ContextItem) =>
  item.title ?? (item.kind === "file" ? item.path : item.kind === "link" ? item.url : "");
