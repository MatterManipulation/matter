import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import type { CommandOptions, Processes } from "../sdk/backend/services.ts";
import { ProcessFailed } from "../sdk/failures.ts";
import { COMMAND_CHUNK_BYTES } from "./command-chunk.ts";
import type { CommandRequest } from "./command-protocol.ts";
import { isFailure, type Native } from "./quark-natives.ts";

/** The streams pull one chunk at a time; no reader means no output requests. */
export function processesOf(native: Native): typeof Processes.Service {
  const request = Effect.fn("Processes.request")(function* (request: CommandRequest) {
    return (yield* native
      .Command({ request })
      .pipe(Effect.catch((error) => refused(request.command, error)))).value;
  });
  // An end main refused, as when a loaded machine runs out its check that
  // the command exited, is no bug of this run: its scope's work stands and
  // its log says so. Main still holds the command, so the quark's stop says
  // it didn't stop.
  const end = (command: string) =>
    request({ action: "end", command }).pipe(
      Effect.catch((failure) =>
        Effect.logWarning(
          `Matter couldn't end a command (${failure.reason}): ${failure.description}`,
        ),
      ),
    );
  const start = (input: CommandRequest) =>
    Effect.acquireRelease(request(input), () => end(input.command));
  const output = (command: string, pipe?: "stdout" | "stderr") =>
    Stream.unfold(undefined, () =>
      request(pipe ? { action: "read", command, pipe } : { action: "pty-read", command }).pipe(
        Effect.map((data) =>
          data === null ? undefined : ([Buffer.from(data, "base64"), undefined] as const),
        ),
      ),
    ).pipe(
      Stream.ensuring(
        request(
          pipe ? { action: "discard", command, pipe } : { action: "pty-discard", command },
        ).pipe(Effect.orDie),
      ),
    );
  const exited = (command: string) =>
    native.CommandExit({ command }).pipe(
      Effect.catch((error) => refused(command, error)),
      Effect.flatMap((exit) =>
        exit.kind === "ended"
          ? Effect.fail(
              new ProcessFailed({
                command,
                reason: "COMMAND_ENDED",
                description: "The command was ended by its owner.",
              }),
            )
          : Effect.succeed(exit),
      ),
      Effect.forkScoped,
      Effect.map((fiber) => Fiber.join(fiber)),
    );
  const optionsOf = (options?: CommandOptions) => ({
    ...(options?.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options?.env
      ? {
          env: Object.fromEntries(
            Object.entries(options.env).map(([key, value]) => [key, value ?? null]),
          ),
        }
      : {}),
  });
  return {
    command: Effect.fn("Processes.command")(function* (file, args, options) {
      const command = randomUUID();
      const pid = Number(
        yield* start({
          action: "start",
          command,
          file,
          args: [...args],
          options: optionsOf(options),
        }),
      );
      const exit = yield* exited(command);
      return {
        pid,
        end: Effect.gen(function* () {
          yield* request({ action: "close-input", command });
        }).pipe(Effect.withSpan("Processes.end")),
        stop: Effect.asVoid(request({ action: "end", command })),
        stdout: output(command, "stdout"),
        stderr: output(command, "stderr"),
        exited: exit,
        write: Effect.fn("Processes.write")(function* (input) {
          const bytes = Buffer.from(input);
          for (let at = 0; at < bytes.length; at += COMMAND_CHUNK_BYTES)
            yield* request({
              action: "write",
              command,
              data: bytes.subarray(at, at + COMMAND_CHUNK_BYTES).toString("base64"),
            });
        }),
      };
    }),
    pty: Effect.fn("Processes.pty")(function* (file, args, options) {
      const command = randomUUID();
      yield* start({
        action: "start-pty",
        command,
        file,
        args: [...args],
        options: { ...optionsOf(options), cwd: options.cwd ?? process.cwd() },
        size: { cols: options.cols, rows: options.rows },
      });
      const exit = yield* exited(command);
      return {
        output: output(command).pipe(Stream.decodeText()),
        exited: exit,
        write: Effect.fn("Processes.pty.write")(function* (input) {
          for (const data of wholeCharacters(input, COMMAND_CHUNK_BYTES))
            yield* request({ action: "pty-write", command, data });
        }),
        resize: Effect.fn("Processes.pty.resize")(function* (cols, rows) {
          yield* request({ action: "pty-resize", command, size: { cols, rows } });
        }),
      };
    }),
  };
}

/** Main's refusal, as the quark reads it; anything else means the channel is gone. */
function refused(command: string, error: unknown) {
  if (!isFailure(error) || error.code === undefined) return Effect.die(error);
  return Effect.fail(
    new ProcessFailed({ command, reason: error.code, description: error.message }),
  );
}

/** `text` in parts of at most `bytes` of UTF-8 each, split between characters. */
export function wholeCharacters(text: string, bytes: number): string[] {
  if (Buffer.byteLength(text) <= bytes) return text ? [text] : [];
  const parts: string[] = [];
  let start = 0;
  let size = 0;
  for (let at = 0; at < text.length; ) {
    const point = text.codePointAt(at) ?? 0;
    const width = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    const length = point > 0xffff ? 2 : 1;
    if (size + width > bytes) {
      parts.push(text.slice(start, at));
      start = at;
      size = 0;
    }
    size += width;
    at += length;
  }
  parts.push(text.slice(start));
  return parts;
}
