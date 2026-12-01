import {
  IPC_FAILURE,
  type IpcFailure,
  isIpcFailure,
  UNEXPECTED_MESSAGE,
} from "../sdk/ipc-failure.ts";
import {
  FrameUnreadable,
  readToClient,
  type Shape,
  type ToServer,
  UNREADABLE_CLOSE,
  written,
} from "./frames.ts";
import type { Closed, HeldSocket } from "./start.ts";

/** What the server sends a connection first: the table's shape, and the
 * value of each of its reads, which the client keeps current from then on:
 * a read the shape says a push carries (`heard`) takes each value pushed. */
interface Snapshot {
  readonly shape: Shape;
  readonly reads: Readonly<Record<string, unknown>>;
}

/** A client's side of a connection to the door, over one WebSocket. */
export interface DoorClient {
  /** The server's first frame; rejects with the connection's end
   * (`IpcFailure`) if it closes first. */
  readonly snapshot: Promise<Snapshot>;
  /** Calls the server's table: the reply, or a rejection with its failure
   * (`IpcFailure`). An abort, or a signal aborted already, cancels the call,
   * which then answers as its handler says a stopped one does. */
  readonly call: (path: string, args: readonly unknown[], signal?: AbortSignal) => Promise<unknown>;
  /** Hears one of the server's pushes; the answer stops hearing it. */
  readonly listen: (path: string, listener: (...args: unknown[]) => void) => () => void;
  /** How the connection closed, once it has. */
  readonly closed: Promise<Closed>;
  /** The paths of the calls under way. */
  readonly asking: () => readonly string[];
  /** Ends the connection here at once, before its socket's close comes,
   * which a dead network may never bring: each call under way fails with
   * `under` (it may have reached the server), each call after with `after`
   * (it surely didn't), the close included. Answers the paths of the calls
   * under way as it ended, a close's that came first included. */
  readonly retire: (under: IpcFailure, after: IpcFailure) => readonly string[];
}

/**
 * Speaks the door's frames over `held`'s socket, which may still be opening,
 * from the first message it received: `answer` answers the server's calls of
 * this client, by paths of the client's own; a rejection that isn't an
 * `IpcFailure` is answered as only that it failed. A frame this side can't
 * read closes the socket with its code as the reason, and so does any frame
 * before the snapshot, or a second one.
 */
export function doorClient(
  held: HeldSocket,
  answer: (path: string, args: readonly unknown[]) => Promise<unknown>,
): DoorClient {
  const { socket } = held;
  const waiting = new Map<
    number,
    { path: string; resolve(value: unknown): void; reject(failure: IpcFailure): void }
  >();
  const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  let next = 0;
  /** Why the connection closed, once it has: every call after fails so. */
  let ended: IpcFailure | undefined;
  let taken: (snapshot: Snapshot) => void = () => {};
  const opened = new Promise<void>((resolve) =>
    socket.addEventListener("open", () => resolve(), { once: true }),
  );
  const send = (frame: ToServer) => {
    const bytes = written(frame);
    if (socket.readyState === WebSocket.OPEN) socket.send(bytes);
    else void opened.then(() => socket.send(bytes));
  };
  const asking = () => [...waiting.values()].map((call) => call.path);
  /** Fails every call under way with `failure`; answers their paths. */
  const fail = (failure: IpcFailure) => {
    const paths = asking();
    for (const call of waiting.values()) call.reject(failure);
    waiting.clear();
    return paths;
  };
  /** The paths of the calls its close failed, which a retire after it answers. */
  let failedAtClose: readonly string[] = [];
  const closed = held.closed.then((closed) => {
    const failure: IpcFailure = {
      [IPC_FAILURE]: true,
      ...(closed.reason ? { code: closed.reason } : {}),
      message: "Matter's connection closed",
    };
    // Retired already, its calls failed as it said.
    ended ??= failure;
    failedAtClose = fail(failure);
    return closed;
  });
  /** Whether the snapshot came: it comes first, and once. */
  let snapshotted = false;
  /** Each read as the connection last heard it, by channel. */
  const reads: Record<string, unknown> = {};
  /** The read each push keeps current, by the push's channel. */
  const keeps = new Map<string, string>();
  const snapshot = new Promise<Snapshot>((resolve, reject) => {
    taken = resolve;
    void closed.then(() => reject(ended));
  });
  const answered = (id: number, value: Promise<unknown>) =>
    value.then(
      (reply) => send({ type: "reply", id, value: reply }),
      (failure: unknown) =>
        send({
          type: "failed",
          id,
          failure: isIpcFailure(failure)
            ? failure
            : { [IPC_FAILURE]: true, message: UNEXPECTED_MESSAGE },
        }),
    );
  const listen: DoorClient["listen"] = (path, listener) => {
    const heard = listeners.get(path) ?? new Set();
    listeners.set(path, heard.add(listener));
    return () => void heard.delete(listener);
  };
  const unreadable = () => socket.close(UNREADABLE_CLOSE, new FrameUnreadable().code);
  held.receive((data) => {
    let frame: ReturnType<typeof readToClient>;
    try {
      frame = readToClient(data instanceof ArrayBuffer ? new Uint8Array(data) : (data as string));
    } catch (error) {
      if (!(error instanceof FrameUnreadable)) throw error;
      return socket.close(UNREADABLE_CLOSE, error.code);
    }
    if ((frame.type === "snapshot") === snapshotted) return unreadable();
    switch (frame.type) {
      case "snapshot":
        snapshotted = true;
        Object.assign(reads, frame.reads);
        for (const entry of frame.shape)
          if (entry.heard)
            keeps.set(
              [entry.global, ...entry.heard].join("."),
              [entry.global, ...entry.path].join("."),
            );
        return taken({ shape: frame.shape, reads });
      case "call":
        return void answered(
          frame.id,
          Promise.resolve().then(() => answer(frame.path, frame.args)),
        );
      // A page's answer runs to its end, which the server no longer waits for.
      case "cancel":
        return;
      case "push": {
        // The read it carries is current before anyone hears it, and if nobody does.
        const kept = keeps.get(frame.path);
        if (kept) reads[kept] = frame.args[0];
        for (const listener of listeners.get(frame.path) ?? []) listener(...frame.args);
        return;
      }
      case "reply":
      case "failed": {
        const call = waiting.get(frame.id);
        if (!call) return unreadable();
        waiting.delete(frame.id);
        return frame.type === "reply" ? call.resolve(frame.value) : call.reject(frame.failure);
      }
    }
  });
  return {
    call: (path, args, signal) => {
      let cancel: (() => void) | undefined;
      return new Promise((resolve, reject) => {
        if (ended) return reject(ended);
        const id = next++;
        waiting.set(id, { path, resolve, reject });
        send({ type: "call", id, path, args: [...args] });
        cancel = () => send({ type: "cancel", id });
        if (signal?.aborted) cancel();
        else signal?.addEventListener("abort", cancel, { once: true });
        // A settled call lets go of its caller's signal, which may outlive
        // it by a window's whole life: nothing of the call is held after.
      }).finally(() => cancel && signal?.removeEventListener("abort", cancel));
    },
    listen,
    snapshot,
    closed,
    asking,
    retire: (under, after) => {
      ended = after;
      return [...failedAtClose, ...fail(under)];
    },
  };
}
