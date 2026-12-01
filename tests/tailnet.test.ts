import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, test } from "@effect/vitest";
import * as Effect from "effect/Effect";
import {
  ownPeers,
  readTailnetName,
  serveCommand,
  servesMatter,
  stepOf,
  tailnetName,
  tailscale,
  tailscaleProgram,
} from "../src/door/tailnet.ts";
import { served } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";

/** What `tailscale status --json` prints, with a fixture's name: only the
 * keys Matter reads, beside one of the many it doesn't. */
const status = (backend: string, self: object | null) =>
  JSON.stringify({ Version: "1.90.0", BackendState: backend, Self: self });
const HTTPS = { https: null, "https://tailscale.com/cap/funnel": null };
const NAME = "computer.example.ts.net";

it.effect("the name is this computer's on its tailnet, without its final dot", () =>
  Effect.gen(function* () {
    expect(yield* tailnetName(status("Running", { DNSName: `${NAME}.`, CapMap: HTTPS }))).toBe(
      NAME,
    );
    // A CLI too old to report capabilities is let through.
    expect(yield* tailnetName(status("Running", { DNSName: `${NAME}.` }))).toBe(NAME);
  }),
);

it.effect("each way of having no name answers its step, in its own words", () =>
  Effect.gen(function* () {
    const refused = (printed: string) =>
      Effect.map(Effect.flip(tailnetName(printed)), (failure) => ({
        code: failure.code,
        step: stepOf(failure),
        message: failure.message,
      }));
    const signedOut = yield* refused(status("NeedsLogin", null));
    const stopped = yield* refused(status("Stopped", { DNSName: `${NAME}.`, CapMap: HTTPS }));
    const noHttps = yield* refused(
      status("Running", { DNSName: `${NAME}.`, CapMap: { "https://tailscale.com/cap/ssh": null } }),
    );
    const noName = yield* refused(status("Running", { DNSName: "", CapMap: HTTPS }));
    const unreadable = yield* refused("failed to connect");
    expect(signedOut).toEqual({
      code: "TAILSCALE_OFF",
      step: "signIn",
      message: "Open Tailscale on this computer and sign in.",
    });
    expect(stopped).toEqual(signedOut);
    expect(noHttps).toEqual({
      code: "TAILNET_HTTPS_OFF",
      step: "https",
      message: "In Tailscale's admin console, under DNS, turn on MagicDNS and HTTPS Certificates.",
    });
    expect(noName).toEqual(noHttps);
    expect(unreadable).toEqual({
      code: "TAILSCALE_UNANSWERED",
      step: "restart",
      message: "Tailscale on this computer didn't answer. Restart it.",
    });
  }),
);

/** `body` with only `folder` on the PATH. */
const onlyOnPath = <A, E>(folder: string, body: Effect.Effect<A, E>) =>
  Effect.suspend(() => {
    const path = process.env.PATH;
    process.env.PATH = folder;
    return body.pipe(
      Effect.ensuring(
        Effect.sync(() => {
          process.env.PATH = path;
        }),
      ),
    );
  });

it.live.skipIf(process.platform !== "linux")(
  "no Tailscale on the PATH, or one that can't run, asks to install it",
  () =>
    Effect.gen(function* () {
      const empty = yield* Effect.promise(() => tempFolder("no-tailscale"));
      const broken = yield* Effect.promise(() => tempFolder("broken-tailscale"));
      yield* Effect.promise(async () => {
        await writeFile(join(broken, "tailscale"), "#!/bin/sh\nexit 127\n");
        await chmod(join(broken, "tailscale"), 0o755);
      });
      for (const folder of [empty, broken])
        expect(yield* onlyOnPath(folder, Effect.flip(readTailnetName))).toMatchObject({
          code: "TAILSCALE_MISSING",
          message: "Install Tailscale on this computer and sign in to it.",
        });
    }),
);

it("Serve forwards Matter when a site on its address's port sends its root to the door", () => {
  const forwards = (printed: string) => servesMatter(printed, 4000, 4100)?.forwards;
  // As Tailscale keeps what `tailscale serve --bg --https=4000 http://127.0.0.1:4100` set.
  expect(servesMatter(served(4000, 4100), 4000, 4100)).toEqual({
    forwards: true,
    taken: false,
    funnel: false,
  });
  // A port alone, or localhost, as Tailscale keeps one given so.
  const site = (proxy: string, mount = "/") =>
    JSON.stringify({ Web: { [`${NAME}:4000`]: { Handlers: { [mount]: { Proxy: proxy } } } } });
  expect(forwards(site("4100"))).toBe(true);
  expect(forwards(site("http://localhost:4100"))).toBe(true);
  // A `tailscale serve` still running in a terminal.
  expect(
    forwards(JSON.stringify({ Foreground: { session: JSON.parse(served(4000, 4100)) } })),
  ).toBe(true);
  // Nothing served; another port of either; another path; another host; what isn't its status.
  expect(servesMatter("null", 4000, 4100)).toEqual({
    forwards: false,
    taken: false,
    funnel: false,
  });
  expect(forwards(served(4000, 4101))).toBe(false);
  expect(forwards(served(4001, 4100))).toBe(false);
  expect(forwards(site("http://127.0.0.1:4100", "/matter"))).toBe(false);
  expect(forwards(site("http://192.168.1.2:4100"))).toBe(false);
  // What can't be read is unknown, which is never "not forwarding".
  expect(servesMatter("failed to connect to local Tailscale", 4000, 4100)).toBeUndefined();
});

it("Funnel is on for Matter's address when AllowFunnel says so of a site on its port, kept or in a terminal", () => {
  const funnel = (allowed: Record<string, boolean> | undefined, foreground = false) => {
    const config = { ...JSON.parse(served(4000, 4100)), AllowFunnel: allowed };
    const printed = JSON.stringify(foreground ? { Foreground: { session: config } } : config);
    return servesMatter(printed, 4000, 4100)?.funnel;
  };
  expect(funnel({ [`${NAME}:4000`]: true })).toBe(4000);
  expect(funnel({ [`${NAME}:4000`]: true }, true)).toBe(4000);
  // Another address's that doesn't reach Matter's door, one said off, and none.
  expect(funnel({ [`${NAME}:443`]: true })).toBe(false);
  expect(funnel({ [`${NAME}:4000`]: false })).toBe(false);
  expect(funnel(undefined)).toBe(false);
  // Funnel's own port sending a path to Matter's door: Matter is on the
  // internet there, whatever Matter's own address port is.
  const onFunnelsPort = JSON.stringify({
    Web: { [`${NAME}:443`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:4100" } } } },
    AllowFunnel: { [`${NAME}:443`]: true },
  });
  expect(servesMatter(onFunnelsPort, 4000, 4100)).toEqual({
    forwards: false,
    taken: false,
    funnel: 443,
  });
});

it.effect(
  "the Serve command names the program the server would run: on the PATH, the Mac app's, or plain",
  () =>
    Effect.gen(function* () {
      const folder = yield* Effect.promise(() => tempFolder("tailscale-on-path"));
      const program = join(folder, "tailscale");
      yield* Effect.promise(async () => {
        await writeFile(program, "#!/bin/sh\n");
        await chmod(program, 0o755);
      });
      // On the PATH: its name, as the person's shell finds it.
      const onPath = yield* tailscaleProgram(folder, "linux");
      expect(onPath).toBe("tailscale");
      // The address's port on the tailnet, in front of the door's.
      expect(serveCommand(onPath, true, 4000, 4100, "linux")).toBe(
        "tailscale serve --bg --https=4000 http://127.0.0.1:4100",
      );
      // A Mac with none on the PATH, whose Tailscale is the app: the app's own program.
      expect(
        serveCommand(
          "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
          true,
          4000,
          4000,
          "darwin",
        ),
      ).toBe(
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale serve --bg --https=4000 http://127.0.0.1:4000",
      );
      // None found: plain `tailscale`, which works once Tailscale is installed.
      const none = yield* tailscaleProgram(
        yield* Effect.promise(() => tempFolder("empty")),
        "linux",
      );
      expect(none).toBeUndefined();
      expect(serveCommand(none, true, 4000, 4000, "linux")).toBe(
        "tailscale serve --bg --https=4000 http://127.0.0.1:4000",
      );
      // A program whose path a shell would split is quoted as one word.
      expect(serveCommand("/opt/Tail Scale/tailscale", true, 4000, 4000, "linux")).toBe(
        "'/opt/Tail Scale/tailscale' serve --bg --https=4000 http://127.0.0.1:4000",
      );
      // Off, in the words of the run that turns it off: the root path alone.
      expect(serveCommand(onPath, false, 4000, 4100, "linux")).toBe(
        "tailscale serve --https=4000 --set-path=/ off",
      );
    }),
);

/** A stand-in `tailscale`, alone on the PATH the run reads: no run here can
 * reach this machine's own. It writes what it was asked beside itself and
 * ends with `exit`, after `said` on its standard error. Builtins only: the
 * PATH holds nothing else. */
const standIn = (exit: number, said = "") =>
  Effect.promise(async () => {
    const folder = await tempFolder("tailscale-serve");
    const program = join(folder, "tailscale");
    await writeFile(
      program,
      `#!/bin/sh\necho "$@" >> "$0.asked"\n${said ? `echo '${said}' >&2\n` : ""}exit ${exit}\n`,
    );
    await chmod(program, 0o755);
    return { folder, asked: () => readFile(`${program}.asked`, "utf8") };
  });

it.live.skipIf(process.platform !== "linux")(
  "Serve is turned on in the command's own words, and off at the root path of the address's port alone",
  () =>
    Effect.gen(function* () {
      const { folder, asked } = yield* standIn(0);
      yield* onlyOnPath(folder, tailscale.serve(true, 4000, 4100));
      yield* onlyOnPath(folder, tailscale.serve(false, 4000, 4100));
      // On, as the command a terminal is shown says it.
      expect(yield* Effect.promise(asked)).toBe(
        "serve --bg --https=4000 http://127.0.0.1:4100\nserve --https=4000 --set-path=/ off\n",
      );
    }),
);

it.live.skipIf(process.platform !== "linux")(
  "a run Tailscale refuses, or no Tailscale, is the one refusal, with nothing Tailscale printed in it",
  () =>
    Effect.gen(function* () {
      const said = "Access denied: serve config denied on computer.example.ts.net";
      const { folder } = yield* standIn(1, said);
      const empty = yield* Effect.promise(() => tempFolder("no-tailscale"));
      for (const path of [folder, empty]) {
        const refused = yield* onlyOnPath(path, Effect.flip(tailscale.serve(true, 4000, 4100)));
        expect({ code: refused.code, message: refused.message }).toEqual({
          code: "TAILSCALE_REFUSED",
          message: "Tailscale didn't allow it. Run this in a terminal on this computer:",
        });
        expect(JSON.stringify(refused)).not.toContain("computer.example");
        expect(JSON.stringify(refused)).not.toContain("Access denied");
      }
    }),
);

test("Matter's address is taken where a site on its port sends its root anywhere but this home's door or the door it moved from", () => {
  const sites = (roots: Readonly<Record<string, string>>, paths: object = {}) =>
    JSON.stringify({
      Web: Object.fromEntries(
        Object.entries(roots).map(([site, to]) => [
          site,
          { Handlers: { "/": { Proxy: to }, ...paths } },
        ]),
      ),
    });
  const read = (printed: string, before?: number) => {
    const said = servesMatter(printed, 4000, 4100, before);
    return said && { forwards: said.forwards, taken: said.taken };
  };
  // Another Matter's door, from a `--bg` forward or a terminal's.
  expect(read(sites({ [`${NAME}:4000`]: "http://127.0.0.1:4200" }))).toEqual({
    forwards: false,
    taken: { port: 4200 },
  });
  // Written to localhost: said so, as either loopback address may hold it.
  expect(read(sites({ [`${NAME}:4000`]: "http://localhost:4200" }))).toEqual({
    forwards: false,
    taken: { port: 4200, localhost: true },
  });
  // Off this computer, a root that isn't a forward at all, or a plain TCP
  // forward of the port: nothing Matter reads, so never nobody's.
  expect(read(sites({ [`${NAME}:4000`]: "http://192.168.1.9:80" }))).toEqual({
    forwards: false,
    taken: "unknown",
  });
  expect(
    read(JSON.stringify({ Web: { [`${NAME}:4000`]: { Handlers: { "/": { Path: "/srv" } } } } })),
  ).toEqual({ forwards: false, taken: "unknown" });
  expect(read(JSON.stringify({ TCP: { "4000": { TCPForward: "127.0.0.1:22" } } }))).toEqual({
    forwards: false,
    taken: "unknown",
  });
  // A path under the address that isn't its root, or another port's plain forward: not taken.
  expect(
    read(JSON.stringify({ Web: { [`${NAME}:4000`]: { Handlers: { "/x": { Path: "/srv" } } } } })),
  ).toEqual({ forwards: false, taken: false });
  expect(read(JSON.stringify({ TCP: { "4001": { TCPForward: "127.0.0.1:22" } } }))).toEqual({
    forwards: false,
    taken: false,
  });
  expect(
    read(
      JSON.stringify({
        Foreground: {
          s1: { Web: { [`${NAME}:4000`]: { Handlers: { "/": { Proxy: "4200" } } } } },
        },
      }),
    ),
  ).toEqual({ forwards: false, taken: { port: 4200 } });
  // This home's own: now, or before it moved, which it replaces.
  expect(read(sites({ [`${NAME}:4000`]: "http://127.0.0.1:4100" }))).toEqual({
    forwards: true,
    taken: false,
  });
  expect(read(sites({ [`${NAME}:4000`]: "http://127.0.0.1:4099" }), 4099)).toEqual({
    forwards: false,
    taken: false,
  });
  expect(read(sites({ [`${NAME}:4000`]: "http://127.0.0.1:4099" }))).toEqual({
    forwards: false,
    taken: { port: 4099 },
  });
  // Another port's site, or only a path under the address: not the address's root.
  expect(read(sites({ [`${NAME}:4001`]: "http://127.0.0.1:4200" }))).toEqual({
    forwards: false,
    taken: false,
  });
  expect(read("null")).toEqual({ forwards: false, taken: false });
});

it.effect(
  "the person's own computers are the peers online, of this computer's owner, not shared in",
  () =>
    Effect.gen(function* () {
      const peer = (name: string, more: object) => ({
        DNSName: `${name}.example.ts.net.`,
        TailscaleIPs: [`100.64.0.${name.length}`, "fd7a:115c:a1e0::1"],
        Online: true,
        UserID: 7,
        OS: "macOS",
        ...more,
      });
      const printedFor = (owner: number | undefined, tags?: readonly string[]) =>
        JSON.stringify({
          BackendState: "Running",
          Self: { DNSName: `${NAME}.`, CapMap: HTTPS, UserID: owner, Tags: tags },
          Peer: {
            "nodekey:a": peer("studio", {}),
            "nodekey:b": peer("asleep", { Online: false }),
            "nodekey:c": peer("anas", { UserID: 8 }),
            "nodekey:d": peer("shared", { ShareeNode: true }),
            "nodekey:e": peer("", { DNSName: "" }),
            "nodekey:f": peer("unowned", { UserID: undefined }),
            // Tagged, it runs as its tags: its UserID names no person.
            "nodekey:g": peer("server", { Tags: ["tag:server"] }),
          },
        });
      expect(yield* ownPeers(printedFor(7))).toEqual([
        { name: "studio.example.ts.net", addresses: ["100.64.0.6", "fd7a:115c:a1e0::1"] },
      ]);
      // No owner said for this computer: nobody is its own.
      expect(yield* ownPeers(printedFor(undefined))).toEqual([]);
      // This computer tagged: nobody's, so none is its person's own.
      expect(yield* ownPeers(printedFor(7, ["tag:server"]))).toEqual([]);
      // Signed out, none can be read.
      expect(
        (yield* Effect.flip(ownPeers(JSON.stringify({ BackendState: "NeedsLogin" })))).code,
      ).toBe("TAILSCALE_OFF");
    }),
);
