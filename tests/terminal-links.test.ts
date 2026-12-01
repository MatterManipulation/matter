import { PassThrough } from "node:stream";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import { expect, onTestFinished, test } from "vitest";
import { reachLine } from "../src/contract/devices-reach.ts";
import { Devices } from "../src/door/devices.ts";
import { TailscaleMissing } from "../src/door/tailnet.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import type { DevicesReach } from "../src/sdk/devices.ts";
import { pairAtTerminal, type TerminalAsks } from "../src/server/terminal-links.ts";
import { CODE, yes } from "./pairing-fixture.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** A fixture's name: no test reads a real tailnet's. */
const NAME = "computer.example.ts.net";
const PORT = ADDRESS_PORT;
/** What Tailscale said as the server started: devices can reach it. */
const SERVED: DevicesReach = {
  kind: "address",
  address: `https://${NAME}:${PORT}`,
  command: `tailscale serve --https=${PORT} --set-path=/ off`,
};

/** A stream as Node gives a process's own: a terminal's says `isTTY`, a
 * pipe's and a file's don't. No terminal is needed: this is the one
 * property the server's entry reads of its streams. */
const stream = (terminal: boolean) =>
  Object.assign(new PassThrough({ encoding: "utf8" }), terminal ? { isTTY: true } : {});

/** Devices on a home of its own, listening, over `tailnet`. */
async function devicesOver(tailnet: Effect.Effect<string, TailscaleMissing>) {
  const home = await tempFolder("terminal-links");
  const runtime = ManagedRuntime.make(
    Layer.effectDiscard(
      Devices.use((devices) => devices.listening({ address: PORT, door: PORT })),
    ).pipe(
      Layer.provideMerge(Devices.layerWith(fakeTailscale(tailnet))),
      Layer.provide(HomeFiles.layer),
      Layer.provide(Home.layerTest(home)),
    ),
  );
  onTestFinished(() => runtime.dispose());
  /** A redemption of `token`, as the device posts it, while it waits. */
  const opened = (token: string) =>
    runtime.runFork(
      Devices.use((devices) =>
        devices.redeem({
          token,
          origin: `https://${NAME}:${PORT}`,
          name: "Android, Chrome",
          code: "0471",
        }),
      ),
    );
  return {
    link: () => runtime.runPromise(Devices.use((devices) => devices.link("terminal", yes))),
    /** A link the terminal answers for, as the server's start makes it. */
    asking: (asks: TerminalAsks) =>
      runtime.runPromise(
        Devices.use((devices) =>
          devices.link("terminal", (asked) => Effect.promise((signal) => asks(asked, signal))),
        ),
      ),
    opened,
    named: (token: string) =>
      runtime.runPromise(Devices.use((devices) => Effect.succeed(devices.whose(token)?.name))),
    redeem: (token: string) =>
      runtime.runPromise(
        Effect.flip(
          Devices.use((devices) =>
            devices.redeem({
              token,
              origin: `https://${NAME}:${PORT}`,
              name: "iPhone, Safari",
              code: CODE,
            }),
          ),
        ).pipe(Effect.map((refused) => refused.code)),
      ),
  };
}

/** The next block `output` prints, which ends in what Enter does. */
const printed = (output: PassThrough) =>
  new Promise<string>((resolve) => {
    let text = "";
    const heard = (chunk: string) => {
      text += chunk;
      if (
        !/(Press Enter [^\n]*|Enter makes a new one in its place\.|y and Enter to pair)\n$/u.test(
          text,
        )
      )
        return;
      output.off("data", heard);
      resolve(text);
    };
    output.on("data", heard);
  });

/** The token of the link a block's first line gives. */
const tokenOf = (block: string) =>
  new URL(block.slice("Pair a device: ".length, block.indexOf("\n"))).hash.slice(1);

test("at a terminal: what Enter does, then a link only at Enter, each replacing the last", async () => {
  const devices = await devicesOver(Effect.succeed(NAME));
  const input = stream(true);
  const output = stream(true);
  let asked = 0;
  const stop = pairAtTerminal(input, output, SERVED, () => {
    asked += 1;
    return devices.link();
  });
  onTestFinished(stop);

  expect(await printed(output)).toBe("Press Enter for a pairing link.\n");
  expect(asked).toBe(0);
  const enter = async () => {
    const next = printed(output);
    input.write("\n");
    return next;
  };
  const first = await enter();
  expect(first).toMatch(
    new RegExp(
      `^Pair a device: https://${NAME}:${PORT}/pair#[A-Za-z0-9_-]{43}\nOpen it on the device within five minutes: it works once. Enter makes a new one in its place.\n$`,
      "u",
    ),
  );
  const second = await enter();
  expect(tokenOf(second)).not.toBe(tokenOf(first));
  // The last one is replaced.
  expect(await devices.redeem(tokenOf(first))).toBe("PAIRING_LINK_REFUSED");
});

test("a start whose devices need a step first says why, offers no link, and Enter prints nothing", async () => {
  expect(reachLine({ kind: "step", step: "install" })).toBe(
    "To open Matter from another device: Install Tailscale on this computer and sign in to it. Then start Matter again.",
  );
  const input = stream(true);
  const output = stream(true);
  let asked = 0;
  onTestFinished(
    pairAtTerminal(input, output, { kind: "step", step: "install" }, async () => {
      asked += 1;
      return "never";
    }),
  );
  input.write("\n");
  // Nothing reads it, and nothing is printed or asked.
  expect(input.readableFlowing).toBeNull();
  expect([output.read(), asked]).toEqual([null, 0]);
});

test("at a terminal, Tailscale stopped since the start: at Enter, the step in the link's place, and Enter tries again", async () => {
  const devices = await devicesOver(Effect.fail(new TailscaleMissing()));
  const input = stream(true);
  const output = stream(true);
  onTestFinished(pairAtTerminal(input, output, SERVED, devices.link));
  await printed(output);
  const said = "Install Tailscale on this computer and sign in to it.\nPress Enter to try again.\n";
  for (const _ of [1, 2]) {
    const next = printed(output);
    input.write("\n");
    expect(await next).toBe(said);
  }
});

test("a start with Funnel on for Matter's address says so, offers no link, and Enter prints nothing", () => {
  const funnel: DevicesReach = {
    kind: "funnel",
    address: `https://${NAME}:${PORT}`,
    command: `tailscale funnel --https=${PORT} off`,
  };
  expect(reachLine(funnel)).toBe(
    `Matter's address is open to the internet through Tailscale Funnel. Run this to stop it, then start Matter again: tailscale funnel --https=${PORT} off`,
  );
  const input = stream(true);
  const output = stream(true);
  let asked = 0;
  onTestFinished(
    pairAtTerminal(input, output, funnel, async () => {
      asked += 1;
      return "never";
    }),
  );
  input.write("\n");
  expect(input.readableFlowing).toBeNull();
  expect([output.read(), asked]).toEqual([null, 0]);
});

test("into a pipe, or from one, it prints no link and reads nothing", () => {
  const cases: [boolean, boolean][] = [
    [true, false],
    [false, true],
  ];
  for (const [inputIsTerminal, outputIsTerminal] of cases) {
    const input = stream(inputIsTerminal);
    const output = stream(outputIsTerminal);
    let asked = 0;
    pairAtTerminal(input, output, SERVED, async () => {
      asked += 1;
      return "never";
    });
    expect(asked).toBe(0);
    // Nothing reads it: a stream no one reads is not flowing.
    expect(input.readableFlowing).toBeNull();
    expect(output.read()).toBeNull();
  }
});

test("a device that opens the terminal's link is in only at y there; any other line, or the ask ending, keeps it out", async () => {
  const devices = await devicesOver(Effect.succeed(NAME));
  const input = stream(true);
  const output = stream(true);
  onTestFinished(pairAtTerminal(input, output, SERVED, devices.asking));
  await printed(output);
  const enter = async (line = "") => {
    const next = printed(output);
    input.write(`${line}\n`);
    return next;
  };
  const asked = async () => {
    const link = await enter();
    const question = printed(output);
    const waiting = devices.opened(tokenOf(link));
    expect(await question).toBe(
      "Pair Android, Chrome? Only if it is your device and its screen shows the code 0471: y and Enter to pair\n",
    );
    return waiting;
  };

  const yes = await asked();
  input.write("y\n");
  const { token } = await Effect.runPromise(Fiber.join(yes));
  expect(await devices.named(token)).toBe("Android, Chrome");

  const no = await asked();
  expect(await enter("")).toBe("Not paired.\nPress Enter for a pairing link.\n");
  expect((await Effect.runPromise(Effect.flip(Fiber.join(no)))).code).toBe("PAIRING_LINK_REFUSED");

  // Two minutes passed, or the device stopped waiting: its redemption ends.
  const gone = await asked();
  const said = printed(output);
  await Effect.runPromise(Fiber.interrupt(gone));
  expect(await said).toBe(
    "Not paired: two minutes passed, or the device stopped waiting.\nPress Enter for a pairing link.\n",
  );
  // The next Enter makes a link again, not an answer.
  expect(await enter()).toMatch(/^Pair a device: /u);
});

test("while one device waits on the terminal, another is refused: y answers only the question on screen", async () => {
  const devices = await devicesOver(Effect.succeed(NAME));
  const asks: Parameters<Parameters<typeof pairAtTerminal>[3]>[0][] = [];
  const input = stream(true);
  const output = stream(true);
  onTestFinished(
    pairAtTerminal(input, output, SERVED, (ask) => {
      asks.push(ask);
      return devices.asking(ask);
    }),
  );
  await printed(output);
  const shown = printed(output);
  input.write("\n");
  await shown;
  const ask = asks[0];
  if (!ask) throw new Error("No link was asked for");
  const question = printed(output);
  const first = ask({ name: "Android, Chrome", code: "0471" }, new AbortController().signal);
  await question;
  // A second device, by a link made before the first one's question showed.
  expect(await ask({ name: "iPhone, Safari", code: "9999" }, new AbortController().signal)).toBe(
    false,
  );
  input.write("y\n");
  expect(await first).toBe(true);
});
