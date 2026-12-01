import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { expect, test } from "vitest";
import { Permissions } from "../src/home/permissions.ts";
import type { InstalledQuark } from "../src/home/registry.ts";
import { QuarkSecrets } from "../src/home/secrets.ts";
import type { StopFollows } from "../src/quark-host/failures.ts";
import type { CodedFailure } from "../src/sdk/coded-error.ts";
import { matterFailureOf } from "../src/sdk/coded-error.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { QuarkChanges } from "../src/server/quark-changes.ts";
import { tookOver } from "../src/server/rebuilds.ts";
import { changesWorld, quark } from "./changes-world.ts";
import { tempFolder } from "./temp-folder.ts";

/** The registry's set, which a change's write moves. */
const registry = (quarks: readonly InstalledQuark[]) => Effect.runSync(Ref.make(quarks));
const shown = (snapshot: { installed: readonly { id: string }[] }) =>
  snapshot.installed.map((entry) => entry.id);

test("Restart quarks stops them as a restart, so a read in flight hears it will start again", async () => {
  const home = await tempFolder("changes");
  const stops: StopFollows[] = [];
  const { runtime } = changesWorld(home, registry([quark("board")]), { host: { stops } });
  expect(await runtime.runPromise(QuarkChanges.use((changes) => changes.restart))).toMatchObject({
    ok: true,
  });
  expect(stops).toEqual(["again"]);
});

test("a change that fails after writing the registry still publishes the quarks it wrote", async () => {
  const home = await tempFolder("changes");
  const installed = registry([quark("board")]);
  const { runtime } = changesWorld(home, installed, {
    failing: () =>
      matterFailureOf({
        code: "STORE_CLEANUP_FAILED",
        message: "Could not delete installation stores.",
      }),
  });
  const change = await runtime.runPromise(
    QuarkChanges.use((changes) =>
      changes.change(Ref.set(installed, [quark("board"), quark("vault")])),
    ),
  );
  expect(change.ok).toBe(false);
  const published = await runtime.runPromise(
    QuarkChanges.use((changes) => SubscriptionRef.get(changes.snapshot)),
  );
  expect(shown(published)).toEqual(["board", "vault"]);
});

test("a removed quark's secrets are collected only once its process has ended", async () => {
  const home = await tempFolder("changes");
  const installed = registry([quark("board"), quark("mail")]);
  // Mail's process holds on until the host takes the set without it.
  const holding = Effect.runSync(Ref.make<readonly string[]>(["board", "mail"]));
  const { runtime } = changesWorld(home, installed, {
    host: {
      apply: (quarks) =>
        Effect.as(
          Ref.set(
            holding,
            quarks.map((each) => each.installation),
          ),
          true,
        ),
      held: Ref.get(holding),
    },
  });
  await runtime.runPromise(QuarkSecrets.use((secrets) => secrets.set("mail", "token", "made-up")));
  const change = await runtime.runPromise(
    QuarkChanges.use((changes) => changes.change(Ref.set(installed, [quark("board")]))),
  );
  expect(change.ok).toBe(true);
  expect(await runtime.runPromise(Ref.get(holding))).toEqual(["board"]);
  expect(
    await runtime.runPromise(
      Effect.flip(QuarkSecrets.use((secrets) => secrets.get("mail", "token"))),
    ),
  ).toMatchObject({ code: "SECRET_INSTALLATION_REMOVED" });
});

test("a removed quark whose process still runs keeps its secrets, and the change says why", async () => {
  const home = await tempFolder("changes");
  const installed = registry([quark("board"), quark("mail")]);
  // Mail's process didn't stop: the host still holds it.
  const { runtime } = changesWorld(home, installed, {
    host: { held: Effect.succeed(["board", "mail"]) },
  });
  await runtime.runPromise(QuarkSecrets.use((secrets) => secrets.set("mail", "token", "made-up")));
  const change = await runtime.runPromise(
    QuarkChanges.use((changes) => changes.change(Ref.set(installed, [quark("board")]))),
  );
  expect(change).toMatchObject({ ok: false, problem: { code: "INSTALLATION_CLEANUP_FAILED" } });
  expect(
    await runtime.runPromise(QuarkSecrets.use((secrets) => secrets.get("mail", "token"))),
  ).toBe("made-up");
});

test("a switch goes with its permission: a package that drops it turns it off, and one declaring it again starts with it off", async () => {
  const home = await tempFolder("changes");
  /** Mail, its package declaring `permissions`. */
  const mail = (permissions: string[], error?: string) =>
    ({
      ...quark("mail"),
      manifest: { id: "mail", permissions: permissions.map((id) => ({ id, title: id })) },
      ...(error ? { error } : {}),
    }) as InstalledQuark;
  const installed = registry([mail(["send", "read"]), quark("board")]);
  const { runtime } = changesWorld(home, installed);
  const change = (quarks: readonly InstalledQuark[]) =>
    runtime.runPromise(QuarkChanges.use((changes) => changes.change(Ref.set(installed, quarks))));
  const switches = () => runtime.runPromise(Permissions.use((each) => each.current));
  await runtime.runPromise(
    Permissions.use((each) =>
      Effect.all([
        each.set("mail", "send", true),
        each.set("mail", "read", true),
        each.setSeeWindows(false),
      ]),
    ),
  );
  const onDisk = async () => JSON.parse(await readFile(join(home, "permissions.json"), "utf8"));

  await change([mail(["read"]), quark("board")]);
  expect(await onDisk()).toEqual({ installations: { mail: { read: true } }, seeWindows: false });
  await change([mail(["send", "read"]), quark("board")]);
  expect((await switches()).installations.mail).toEqual({ read: true });
  // A package Matter can't read says nothing of what it declares: its switches stay.
  await change([mail([], "Installed package unavailable"), quark("board")]);
  expect((await switches()).installations.mail).toEqual({ read: true });
});

test("a failed cleanup remains on the Quarks page, in the person's words, until a successful retry", async () => {
  const home = await tempFolder("cleanup-problem");
  const installed = registry([quark("board")]);
  let refuses = true;
  const { runtime, logged } = changesWorld(home, installed, {
    failing: () =>
      refuses
        ? matterFailureOf({
            code: "STORE_CLEANUP_FAILED",
            message: "Could not delete installation stores.",
            guidance: "Check write access, then restart.",
          })
        : undefined,
  });
  const changes = <A>(use: (changes: QuarkChanges["Service"]) => Effect.Effect<A>) =>
    runtime.runPromise(QuarkChanges.use(use));
  expect(await changes((each) => each.change(Effect.void))).toMatchObject({
    ok: false,
    problem: { code: "STORE_CLEANUP_FAILED" },
  });
  // The person reads what happened and what to do; its code is for the log.
  const problem = (await changes((each) => each.read)).problem;
  expect(problem).toBe("Could not delete installation stores. Check write access, then restart.");
  expect(logged.some((line) => line.includes("STORE_CLEANUP_FAILED"))).toBe(true);
  refuses = false;
  expect(await changes((each) => each.restart)).toMatchObject({ ok: true });
  expect((await changes((each) => each.read)).problem).toBeUndefined();
});

test("a build again the person's own install took over answers so without logging a failure; any other failure is logged", async () => {
  const home = await tempFolder("changes");
  const { runtime, logged } = changesWorld(home, registry([quark("graph")]));
  const install = (failure: CodedFailure) =>
    runtime.runPromise(
      QuarkChanges.use((changes) => changes.install(Effect.fail(failure), tookOver)),
    );
  const taken = await install(
    matterFailureOf({ code: "QUARK_CHANGED", message: "graph changed since you looked at it" }),
  );
  expect(taken).toMatchObject({ ok: false, problem: { code: "QUARK_CHANGED" } });
  expect(logged).toEqual([]);
  await install(matterFailureOf({ code: "PROVIDER_MISSING", message: "It needs Infrastructure" }));
  expect(logged).toEqual([expect.stringContaining("PROVIDER_MISSING")]);
});

test("commit reports QUARK_START_FAILED when the installed revision stands failed, and succeeds when disabled or ready", async () => {
  const home = await tempFolder("changes-start");
  const greeter = (enabled = true): InstalledQuark => ({
    ...quark("greeter"),
    enabled,
    manifest: { ...quark("greeter").manifest, title: "Greeter" },
  });
  const installed = registry([]);
  let nextStatus: "failed" | "disabled" | "ready" = "failed";
  const { runtime } = changesWorld(home, installed, {
    host: {
      apply: (quarks, states) =>
        states
          .update((state) => ({
            ...state,
            quarks: quarks.map((each): QuarkDescriptor => {
              const base = {
                manifest: each.manifest,
                installation: each.installation,
                revision: each.revision,
                enabled: each.enabled,
                source: { kind: "folder" as const, path: "/quarks/greeter" },
              };
              if (nextStatus === "ready") return { ...base, status: "ready", run: 1 };
              if (nextStatus === "disabled") return { ...base, status: "disabled" };
              return {
                ...base,
                status: "failed",
                error: "Saved by a newer version.\nUpdate the quark.",
                detail: "STATE_UNREADABLE: Saved by a newer version.",
              };
            }),
          }))
          .pipe(Effect.as(true)),
    },
  });
  const commit = (entry: InstalledQuark) =>
    runtime.runPromise(
      Effect.result(
        QuarkChanges.use((changes) =>
          changes.commit(
            Effect.as(Ref.set(installed, [entry]), { id: entry.manifest.id, title: "Greeter" }),
            (saved) => saved,
          ),
        ),
      ),
    );

  const failed = await commit(greeter(true));
  expect(failed._tag).toBe("Success");
  if (failed._tag === "Success")
    expect(failed.success).toMatchObject({
      value: { id: "greeter", title: "Greeter" },
      startFailure: {
        code: "QUARK_START_FAILED",
        message: "Greeter installed, but didn't start: Saved by a newer version.",
        guidance: "Update the quark.",
        agentGuidance: "Update the quark.",
        detail: { report: "STATE_UNREADABLE: Saved by a newer version." },
      },
    });

  nextStatus = "disabled";
  const disabled = await commit(greeter(false));
  expect(disabled._tag).toBe("Success");
  if (disabled._tag === "Success") expect(disabled.success.startFailure).toBeUndefined();

  nextStatus = "ready";
  const ready = await commit(greeter(true));
  expect(ready._tag).toBe("Success");
  if (ready._tag === "Success") expect(ready.success.startFailure).toBeUndefined();
});
