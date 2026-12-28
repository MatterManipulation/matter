import { watch } from "node:fs";
import { mkdir, readFile, symlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import type { ServerStart } from "../src/contract/server.ts";
import { HomeFiles } from "../src/home/home-files.ts";
import { QuarkStates } from "../src/quark-host/quark-states.ts";
import type { Reach } from "../src/server/computers.ts";
import { ownersLayer, serverLayer } from "../src/server/server-graph.ts";
import { ownSkillsIn } from "./own-skills.ts";
import { tempFolder } from "./temp-folder.ts";

/** What a test sees of the home's one writer: each file read and written, in
 * order, and each write after its layer's end began, which nothing may make. */
export interface Watched {
  readonly built: boolean;
  readonly reads: string[];
  readonly writes: string[];
  readonly late: string[];
}

/** The home's one writer, watched as `watched` says. */
const watchedFiles = (watched: { -readonly [K in keyof Watched]: Watched[K] }) =>
  Layer.effect(
    HomeFiles,
    Effect.gen(function* () {
      const files = yield* HomeFiles;
      watched.built = true;
      let ending = false;
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          ending = true;
        }),
      );
      const wrote = (file: string) => {
        watched.writes.push(file);
        if (ending) watched.late.push(file);
      };
      return HomeFiles.of({
        ...files,
        read: (path, format) =>
          Effect.andThen(
            Effect.sync(() => void watched.reads.push(path)),
            files.read(path, format),
          ),
        readFile: (file, format) =>
          Effect.andThen(
            Effect.sync(() => void watched.reads.push(file)),
            files.readFile(file, format),
          ),
        write: (path, format, value) =>
          Effect.andThen(
            Effect.sync(() => wrote(path)),
            files.write(path, format, value),
          ),
        writeFile: (file, format, value) =>
          Effect.andThen(
            Effect.sync(() => wrote(file)),
            files.writeFile(file, format, value),
          ),
        changeFile: (file, format, missing, change) =>
          Effect.andThen(
            Effect.sync(() => wrote(file)),
            files.changeFile(file, format, missing, change),
          ),
      });
    }),
  ).pipe(Layer.provide(HomeFiles.layer));

/** A server's start values for a test: `home`, Matter's own folder `root`,
 * and no updates. */
export const testStart = (home: string, root: string): ServerStart => ({
  home,
  root,
  node: process.execPath,
  development: false,
  locale: "en-US",
  shell: false,
  loader: { updates: false, version: "0.0.0-test", released: false },
});

/**
 * Main's owners as main builds them, on Node, over `home`, and the whole
 * server with its door (`server`), in Matter's own folder for a test
 * (`testRoot`); no desk is connected unless a test connects one, so what only a desktop
 * does fails `DESK_UNAVAILABLE`; what the home writes is `watched`.
 */
export async function owners(
  home: string,
  options: TestRootOptions & {
    reach?: Reach;
    skillsRoot?: string;
  } = {},
) {
  const root = await testRoot(options);
  const watched = {
    built: false,
    reads: [] as string[],
    writes: [] as string[],
    late: [] as string[],
  };
  const config = {
    ...testStart(home, root),
    files: watchedFiles(watched),
    skillsRoot: options.skillsRoot ?? join(root, "person-skills"),
    ownSkills: ownSkillsIn(root),
    ...(options.reach ? { reach: options.reach } : {}),
  };
  return {
    layer: ownersLayer(config),
    server: serverLayer(config),
    watched: watched as Watched,
  };
}

/** What a test's own folder of Matter's holds besides its themes and quark process. */
interface TestRootOptions {
  readonly kit?: string;
  readonly agent?: string;
  /** The page as `pnpm build` leaves it, which the listener serves. */
  readonly page?: string;
}

/** Matter's own folder for a test: this checkout's themes and the tests'
 * quark process, and no kit unless `kit` is given, no agent process unless
 * `agent` names the one to run, and no page unless `page` names it. */
export async function testRoot(options: TestRootOptions = {}) {
  const root = await tempFolder("main-root");
  await mkdir(join(root, "dist"), { recursive: true });
  await symlink(resolve("src/themes"), join(root, "dist", "themes"));
  await symlink(resolve("artifacts/test"), join(root, "dist", "quark-host"));
  if (options.agent) {
    await mkdir(join(root, "dist", "agent"), { recursive: true });
    await symlink(options.agent, join(root, "dist", "agent", "agent-process.mjs"));
  }
  if (options.page) await symlink(options.page, join(root, "dist", "renderer"));
  if (options.kit) {
    await mkdir(join(root, "artifacts"), { recursive: true });
    await symlink(options.kit, join(root, "artifacts", "kit"));
  }
  return root;
}

/** Answers once the text of `file` passes `holds`, as the file is written: no polling. */
const onceFile = (file: string, holds: (text: string) => boolean) =>
  new Promise<void>((resolve) => {
    const look = () =>
      void readFile(file, "utf8").then(
        (text) => {
          if (!holds(text)) return;
          watcher.close();
          resolve();
        },
        () => {},
      );
    const watcher = watch(dirname(file), look);
    look();
  });
/** Answers once `file` holds `line`. */
export const written = (file: string, line: string) =>
  onceFile(file, (text) => text.split("\n").includes(line));
/** Answers once `file` holds `times` lines with `fragment` in them. */
export const holding = (file: string, fragment: string, times = 1) =>
  onceFile(
    file,
    (text) => text.split("\n").filter((line) => line.includes(fragment)).length >= times,
  );

/** Done once the host and every quark it has are ready. */
export const quarksReady = QuarkStates.use((states) =>
  SubscriptionRef.changes(states.state).pipe(
    Stream.filter(
      (state) =>
        state.hostStatus === "ready" &&
        state.quarks.length > 0 &&
        state.quarks.every((quark) => quark.status === "ready"),
    ),
    Stream.runHead,
  ),
);
