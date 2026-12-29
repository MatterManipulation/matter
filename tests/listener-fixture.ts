import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { type IncomingHttpHeaders, request } from "node:http";
import { join } from "node:path";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import { saysNotPaired } from "../src/contract/computer-paths.ts";
import { Connection } from "../src/door/connection.ts";
import { deviceTickets } from "../src/door/device-tickets.ts";
import { type ApprovesKnock, Devices } from "../src/door/devices.ts";
import { makeDoor } from "../src/door/dispatch.ts";
import { sessionCookieName } from "../src/door/session.ts";
import { StartSecret } from "../src/door/start-secret.ts";
import type { Tailscale } from "../src/door/tailnet.ts";
import { ThisComputer } from "../src/home/computer.ts";
import { ADDRESS_PORT } from "../src/home/door-ports.ts";
import { Home } from "../src/home/home.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import { Attachments } from "../src/server/attachments.ts";
import { ComputerAgents } from "../src/server/computer-agents.ts";
import { Computers } from "../src/server/computers.ts";
import { UpdateDesk, WindowDesk } from "../src/server/desks.ts";
import { AppDocuments, appPage } from "../src/server/mcp-apps.ts";
import { RemoteUpdate } from "../src/server/remote-update.ts";
import { ServedPackages } from "../src/server/served-packages.ts";
import { listenedRoutes } from "../src/server/served-routes.ts";
import { SkillsSync } from "../src/server/skills-sync.ts";
import { Updates } from "../src/updates/updates.ts";
import { CODE, yes } from "./pairing-fixture.ts";
import { served } from "./served-door.ts";
import { fakeTailscale } from "./tailscale-fixture.ts";
import { tempFolder } from "./temp-folder.ts";
import { testSides } from "./test-connection.ts";

export const IMPORT_MAP = '{"imports":{"react":"/vendor/react.js","effect/":"/vendor/effect/"}}';
/** The page's own head script, as Matter's `index.html` carries it. */
export const FIRST_LOOK =
  /<script id="matter-first-look"[^>]*>([^<]*)<\/script>/.exec(
    readFileSync("src/renderer/index.html", "utf8"),
  )?.[1] ?? "";
/** A script long enough to be sent compressed, and a font as long, which never is. */
export const WORDS = `export const words = "${"matter ".repeat(400)}";`;
export const FONT = Buffer.alloc(4096, "wOF2");
/** A fixture's tailnet name: no test reads a real tailnet's. */
export const NAME = "computer.example.ts.net";

/** What a page under test has: Matter's files (its document, vendored
 * modules, one by an import map prefix, a chunk and a font), a package served at revision
 * `r1`, an attachment's copy, a file on the disk beside a folder, and a file
 * outside Matter's files that no path reaches. */
const fixture = Effect.promise(async () => {
  const root = await tempFolder("served-routes");
  const ui = join(root, "ui");
  await mkdir(join(ui, "vendor", "effect"), { recursive: true });
  await writeFile(
    join(ui, "index.html"),
    `<!doctype html><title>Matter</title><script type="importmap">${IMPORT_MAP}</script><script id="matter-first-look">${FIRST_LOOK}</script>`,
  );
  await writeFile(join(ui, "vendor", "react.js"), "export default 'react';");
  await writeFile(join(ui, "vendor", "effect", "Effect.js"), "export const gen = 1;");
  await writeFile(join(ui, "vendor", "words.js"), WORDS);
  await mkdir(join(ui, "assets"));
  await writeFile(join(ui, "assets", "chunk-c1.js"), "export const later = 1;");
  await mkdir(join(ui, "fonts"));
  await writeFile(join(ui, "fonts", "face.woff2"), FONT);
  await writeFile(join(root, "secret.txt"), "not Matter's");
  const quark = join(root, "weather");
  await mkdir(quark);
  await writeFile(join(quark, "ui.js"), "export default {};");
  await writeFile(join(quark, "ui.js.map"), '{"version":3}');
  const attachment = join(root, "attached.html");
  await writeFile(attachment, "<script>parent.matter</script>");
  const disk = join(root, "notes.txt");
  await writeFile(disk, "0123456789");
  const home = join(root, "home");
  await mkdir(home);
  return { root, ui, quark, attachment, disk, home };
});

const document = appPage({
  uri: "ui://weather/forecast",
  mimeType: "text/html;profile=mcp-app",
  text: "<!doctype html><p>Forecast</p>",
});
const bound = {
  owner: { kind: "matter" as const },
  app: {
    engine: "claude" as const,
    session: "s1",
    server: "weather",
    identity: { digest: "a".repeat(64), declared: "your settings", reached: "weather" },
    call: "s1:toolu_1",
  },
};

/** What a listener's test is given: the documents, packages and secret it is
 * served with. No desk holds what app documents' frames load. */
export const listenerServices = Layer.mergeAll(
  AppDocuments.layer.pipe(
    Layer.provide(
      Layer.succeed(WindowDesk, {
        allowFrames: () => Effect.die(new Error("No desk is asked for a device's document")),
        forgetFrames: () => Effect.void,
      } as unknown as WindowDesk["Service"]),
    ),
  ),
  ServedPackages.layer,
  StartSecret.layer,
);

/** One request at the listener, as a browser sends it: whatever `Host` and
 * headers it says, and its bytes as they came back, since Node's own client
 * decodes nothing. */
export const sentTo =
  (port: number) =>
  (
    method: string,
    path: string,
    headers: Record<string, string> = {},
    body?: string,
    signal?: AbortSignal,
  ): Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }> =>
    new Promise((answered, failed) => {
      const asked = request(
        { host: "127.0.0.1", port, method, path, headers, signal },
        (response) => {
          const parts: Buffer[] = [];
          response.on("data", (part: Buffer) => parts.push(part));
          response.on("end", () =>
            answered({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(parts),
            }),
          );
        },
      );
      asked.on("error", failed);
      asked.end(body);
    });

/** A JSON POST at the door at `port`: its status and words, and whether it
 * says in Matter's own word that the asker isn't paired. */
export const posted = async (
  port: number,
  path: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal,
) => {
  const said = await sentTo(port)(
    "POST",
    path,
    { ...headers, "content-type": "application/json" },
    body,
    signal,
  );
  return {
    status: said.status,
    body: said.body.toString(),
    notPaired: saysNotPaired(said.headers),
  };
};

/**
 * The real listener's routes over a page's files, with the real devices of a
 * home of the fixture's own, listening as a tailnet's name at `port`, an
 * app's document opened by a paired device's connection, and the package
 * served at `r1`, which is also the running one. `signed` is what the shell
 * sends; `device` makes a link and redeems it as a browser at `origin` does,
 * answering its cookie.
 */
export const listening = Effect.suspend(() => listeningWith());

/** A development run's updates, and another computer's press answered as
 * its `RemoteUpdate` would with no desk to restart: what a listener's test
 * of anything but an update runs with. */
export const noUpdates = RemoteUpdate.layerWith(Effect.succeed(0)).pipe(
  Layer.provideMerge(Updates.layerOff("0.0.0-test", false)),
  Layer.provide(
    Layer.succeed(UpdateDesk, {
      restart: Effect.die(new Error("No listener's test restarts Matter")),
    } as unknown as UpdateDesk["Service"]),
  ),
);

/** Another computer's agents, as a listener's test of anything else meets
 * them: every call of theirs fails. */
export const noAgents = ComputerAgents.of({
  tool: () => Effect.succeed("unpaired"),
  follow: () => Effect.succeed("failed"),
});

/** `listening`, over a home whose `devices.json` holds `held`, as written,
 * this Matter's updates as `updates` says them, `tailscale` turning its
 * forward, another computer's agents answered by `agents`, and another
 * computer's knock by `knocks` (refused unless said). Remote access is on: a
 * device comes in only while it is. */
export const listeningWith = (
  held?: string,
  updates: Layer.Layer<RemoteUpdate | Updates> = noUpdates,
  tailscale: Tailscale = fakeTailscale(),
  agents: ComputerAgents["Service"] = noAgents,
  knocks: ApprovesKnock = () => Effect.succeed(false),
  skillsSync?: SkillsSync["Service"],
) =>
  Effect.gen(function* () {
    const files = yield* fixture;
    if (held !== undefined)
      yield* Effect.promise(() => writeFile(join(files.home, "devices.json"), held));
    const weather = {
      manifest: { id: "weather" },
      revision: "r1",
      directory: files.quark,
      enabled: true,
    } as InstalledQuark;
    yield* (yield* ServedPackages).remember([weather]);
    const secret = yield* StartSecret;
    const owned = yield* Layer.build(
      Computers.layer.pipe(
        Layer.provideMerge(updates),
        Layer.provideMerge(Layer.mergeAll(Devices.layerWith(tailscale), ThisComputer.layer)),
        Layer.provideMerge(HomeFiles.layer),
        Layer.provide(Home.layerTest(files.home)),
      ),
    );
    const devices = Context.get(owned, Devices);
    const self = yield* Context.get(owned, ThisComputer).now;
    const tickets = deviceTickets(Date.now);
    const routed = listenedRoutes(files.ui, secret, tickets, knocks).pipe(
      Effect.provide(owned),
      Effect.provideService(ComputerAgents, agents),
      Effect.provideService(QuarkStates, {
        installed: Ref.makeUnsafe([weather]),
      } as unknown as QuarkStates["Service"]),
      Effect.provideService(Attachments, {
        copy: (id: string, name: string) =>
          Effect.succeed(id === "a1" && name === "attached.html" ? files.attachment : undefined),
      } as unknown as Attachments["Service"]),
    );
    const routes = yield* skillsSync
      ? Effect.provideService(routed, SkillsSync, skillsSync)
      : routed;
    const listener = yield* Effect.promise(() =>
      served(
        makeDoor(() => {}),
        undefined,
        routes,
        false,
        { devices },
      ),
    );
    yield* devices.listening({ address: ADDRESS_PORT, door: listener.port, forward: true });
    const origin = `https://${NAME}:${ADDRESS_PORT}`;
    const connection = yield* Connection.make({ device: "a-device" }, testSides().sides);
    const token = yield* (yield* AppDocuments)
      .add(bound, document)
      .pipe(Effect.provideService(Connection, connection));
    /** A device paired here: a phone, or with `computer`, another computer's
     * Matter, which says that ID as it pairs. */
    const pairedAs = (computer?: string) =>
      Effect.gen(function* () {
        const link = new URL(yield* devices.link("terminal", yes));
        const paired = yield* devices.redeem({
          token: link.hash.slice(1),
          origin,
          name: computer === undefined ? "iPhone, Safari" : "Matter on studio",
          code: CODE,
          ...(computer === undefined ? {} : { computer }),
        });
        return { ...paired, cookie: `${sessionCookieName(ADDRESS_PORT)}=${paired.token}` };
      });
    const device = pairedAs();
    return {
      files,
      token,
      secret,
      devices,
      computers: Context.get(owned, Computers),
      device,
      computerDevice: pairedAs,
      origin,
      listener,
      self,
      tickets,
      send: sentTo(listener.port),
      signed: { authorization: `Bearer ${Redacted.value(secret)}` },
    };
  });
