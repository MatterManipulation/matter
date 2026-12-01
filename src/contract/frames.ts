import type * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { matterFailure } from "../sdk/coded-error.ts";
import { IPC_FAILURE } from "../sdk/ipc-failure.ts";
import { decodeValue, encodeValue } from "./codec.ts";

/**
 * The frames of a connection to the door, one per binary WebSocket message.
 * Each side numbers the calls it makes; a reply, a failure or a cancel names
 * the call it is about by its caller's number, so calls go both ways on one
 * socket. A page calls the server's table (`channels.ts`); the server calls
 * a client by a path of the client's own, and pushes a page the table's
 * pushes, each after the snapshot it opens with. A desk is sent no snapshot
 * and no push: the server calls it by the desk's table (`desk.ts`), and it
 * calls the server only with that table's events.
 */
const id = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const path = Schema.String.check(Schema.isBetweenCodePoints(1, 256));

const call = Schema.Struct({
  type: Schema.Literal("call"),
  id,
  path,
  args: Schema.Array(Schema.Unknown),
});
const reply = Schema.Struct({ type: Schema.Literal("reply"), id, value: Schema.Unknown });
/** A call that didn't succeed, as the caller reads it (`IpcFailure`). A
 * page is told a failure's code and words; a desk tells the server a coded
 * failure whole, its agent's words and its fields (`detail`) too, so the
 * server raises its class again (`failureOf`, `deskFailure`). */
const failed = Schema.Struct({
  type: Schema.Literal("failed"),
  id,
  failure: Schema.Struct({
    [IPC_FAILURE]: Schema.Literal(true),
    code: Schema.optionalKey(Schema.String),
    message: Schema.String,
    guidance: Schema.optionalKey(Schema.String),
    agentGuidance: Schema.optionalKey(Schema.String),
    detail: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
});
/** The caller no longer wants the call it numbered `id`, which the callee
 * interrupts: it still hears its end. Either side may cancel its own calls. */
const cancel = Schema.Struct({ type: Schema.Literal("cancel"), id });
const push = Schema.Struct({
  type: Schema.Literal("push"),
  path,
  args: Schema.Array(Schema.Unknown),
});
/** The table's shape, which a client builds its bridges from: each entry's
 * global, its path under it, and its kind, and for a read kept current, the
 * path of the push that carries its value. Its channel is the global and
 * path, dot-joined. */
const shape = Schema.Array(
  Schema.Struct({
    global: Schema.Literals(["matter", "matterAgent"]),
    path: Schema.Array(Schema.String),
    kind: Schema.Literals(["request", "read", "push"]),
    heard: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
);
export type Shape = typeof shape.Type;
/** The server's first frame to a connection, and only that once: the
 * table's shape and the value of each of its reads, by path. */
const snapshot = Schema.Struct({
  type: Schema.Literal("snapshot"),
  shape,
  reads: Schema.Record(Schema.String, Schema.Unknown),
});

/** What a client sends the server. */
const toServer = Schema.Union([call, reply, failed, cancel]);
/** What the server sends a client. */
const toClient = Schema.Union([snapshot, call, reply, failed, cancel, push]);
export type ToServer = typeof toServer.Type;
export type ToClient = typeof toClient.Type;

/** Bytes that aren't a frame this side may receive: the connection closes,
 * with this code as its reason. */
export class FrameUnreadable extends matterFailure<FrameUnreadable>()("FRAME_UNREADABLE", {
  message: "Matter couldn't read what this connection sent",
}) {}
/** The close code for a frame that can't be read: one of the codes a page
 * may close with itself (a browser refuses to send WebSocket's own 1007). */
export const UNREADABLE_CLOSE = 4007;

const STRICT = { onExcessProperty: "error" } as const;
const reader =
  <A>(decode: (value: unknown) => Option.Option<A>) =>
  (data: Uint8Array | string): A => {
    if (typeof data === "string") throw new FrameUnreadable();
    let value: unknown;
    try {
      value = decodeValue(data);
    } catch {
      throw new FrameUnreadable();
    }
    const frame = decode(value);
    if (frame._tag === "None") throw new FrameUnreadable();
    return frame.value;
  };

/** A message the server received as its frame; `FrameUnreadable` otherwise. */
export const readToServer = reader(Schema.decodeUnknownOption(toServer, STRICT));
/** A message a client received as its frame; `FrameUnreadable` otherwise. */
export const readToClient = reader(Schema.decodeUnknownOption(toClient, STRICT));

/** A frame's bytes; throws on a value the codec can't carry. */
export const written = (frame: ToServer | ToClient) => encodeValue(frame);
