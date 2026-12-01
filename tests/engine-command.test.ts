import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { expect, test } from "vitest";
import { commandToEnd, lastLine, runEngineCommand } from "../src/agent/engine-command.ts";
import type { ProcessIdentity } from "../src/agent/process-tree.ts";

it.live("sign-in streams the engine's URL, accepts a code and releases its recorded process", () =>
  Effect.gen(function* () {
    const recorded: ProcessIdentity[] = [];
    const released: ProcessIdentity[] = [];
    yield* Effect.scoped(
      Effect.gen(function* () {
        const process = yield* runEngineCommand({
          binary: globalThis.process.execPath,
          args: [
            "-e",
            "console.log('https://example.test/sign-in'); process.stdin.once('data', code => { process.exit(code.toString().trim() === 'test-code' ? 0 : 1); });",
          ],
          env: globalThis.process.env,
          owned: (identity) => recorded.push(identity),
          released: (identities) => released.push(...identities),
        });
        const printed = yield* process.output.pipe(Stream.runCollect, Effect.forkScoped);
        yield* process.write("test-code\n");
        expect(yield* process.exited).toBe(0);
        // Its output ends with it, read to its last word.
        expect([...(yield* Fiber.join(printed))].join("")).toContain(
          "https://example.test/sign-in",
        );
        expect(recorded).toHaveLength(1);
      }),
    );
    expect(released).toEqual(recorded);
  }),
);

it.live(
  "a command run to its end answers its exit and its last line, read from its first word, and reads only the input it is given",
  () =>
    Effect.gen(function* () {
      const recorded: ProcessIdentity[] = [];
      const released: ProcessIdentity[] = [];
      const heard: string[] = [];
      const toEnd = (binary: string, args: string[], input: string) =>
        Effect.scoped(
          commandToEnd(
            {
              binary,
              args,
              env: globalThis.process.env,
              input,
              owned: (identity) => recorded.push(identity),
              released: (identities) => released.push(...identities),
            },
            (line) => Effect.sync(() => void heard.push(line)),
          ),
        );
      const node = globalThis.process.execPath;
      // Ended before its record is written, it is read all the same.
      expect(
        yield* toEnd(
          node,
          [
            "-e",
            "console.log('Checking'); console.error('Error: 403 for sk-ant-0123456789abcdefghij'); process.exit(3)",
          ],
          "",
        ),
      ).toEqual({ code: 3, last: "Error: 403 for …" });
      expect(heard).toEqual(["Checking", "Error: 403 for …"]);
      // A question it asks reads the end of its input, not a wait.
      expect(
        yield* toEnd(
          node,
          ["-e", "process.stdin.resume(); process.stdin.on('end', () => console.log('no answer'))"],
          "",
        ),
      ).toEqual({ code: 0, last: "no answer" });
      // An installer's script, on the shell's stdin.
      if (globalThis.process.platform !== "win32")
        expect(yield* toEnd("sh", [], "echo from the script\n")).toMatchObject({
          code: 0,
          last: "from the script",
        });
      expect(released).toEqual(recorded);
    }),
);

it.live("a command's output waiting to be read is bounded where it is kept, its latest kept", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const command = yield* runEngineCommand({
        binary: globalThis.process.execPath,
        args: [
          "-e",
          "const chunk = 'x'.repeat(65535) + '\\n'; for (let i = 0; i < 160; i++) process.stdout.write(chunk); console.log('last of 10 MB');",
        ],
        env: globalThis.process.env,
        input: "",
        owned: () => {},
        released: () => {},
      });
      // Nothing reads it until it has ended.
      yield* command.exited;
      const kept = [...(yield* command.output.pipe(Stream.runCollect))].join("");
      expect(kept.length).toBeLessThan(2_000_000);
      expect(kept.trimEnd().endsWith("last of 10 MB")).toBe(true);
    }),
  ),
);

test.runIf(process.platform !== "win32")(
  "a last line never spells out the person's home folder, however short",
  () => {
    expect(lastLine("Error: EACCES: permission denied, mkdir '/home/ad/.local'", "/home/ad")).toBe(
      "Error: EACCES: permission denied, mkdir '~/.local'",
    );
    expect(lastLine("in /home/ad", "/home/ad")).toBe("in ~");
    // Another name that starts the same is someone else's.
    expect(lastLine("cannot read /home/ada/x", "/home/ad")).toBe("cannot read /home/ada/x");
  },
);
