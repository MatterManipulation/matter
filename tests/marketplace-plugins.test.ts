import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Stream from "effect/Stream";
import { expect } from "vitest";
import { EngineLauncher, type Launch } from "../src/agent/drivers/engine.ts";
import {
  installMarketplacePlugin,
  marketplacePlugins,
  uninstallMarketplacePlugin,
} from "../src/agent/drivers/marketplace-plugins.ts";

const PROGRAM = {
  binary: "/usr/local/bin/engine",
  env: { PATH: "/usr/local/bin" },
  folder: "/tmp/matter-catalogue",
} as const;

interface Reply {
  readonly code?: number | null;
  readonly stdout: string;
}

function fakeLauncher(replies: readonly Reply[]) {
  const calls: Launch[] = [];
  let index = 0;
  const service: EngineLauncher["Service"] = {
    launch: (spec) => {
      calls.push(spec);
      const reply = replies[index++];
      if (!reply) return Effect.die(new Error(`Unexpected launch: ${spec.args.join(" ")}`));
      const bytes = Buffer.from(reply.stdout, "utf8");
      return Effect.succeed({
        write: () => Effect.void,
        output: bytes.length ? Stream.make(bytes) : Stream.empty,
        exited: Effect.succeed({ code: reply.code ?? 0, signal: null }),
        track: Effect.void,
      });
    },
  };
  return { calls, service };
}

it.effect(
  "lists Claude marketplace plugins with exact identity, merged metadata, and user-only switches",
  () =>
    Effect.gen(function* () {
      const launcher = fakeLauncher([
        {
          stdout: JSON.stringify({
            installed: [
              {
                id: "slack@official",
                scope: "user",
                enabled: true,
                installedAt: "2026-12-01T09:00:00.000Z",
                version: "1.2.0",
                installPath: "/home/alex/.claude/plugins/cache/official/slack",
                mcpServers: { slack: { command: "node", env: { SECRET: "token" } } },
              },
              {
                id: "jira@official",
                scope: "project",
                enabled: false,
                projectPath: "/work/repo",
              },
            ],
            available: [
              {
                pluginId: "slack@official",
                marketplaceName: "official",
                name: "slack",
                displayName: "Slack",
                description: "  Send Slack messages  ",
                source: "https://example.invalid/slack.git",
              },
              {
                pluginId: "slack@team",
                marketplaceName: "team",
                name: "slack",
                description: "Internal Slack bridge",
              },
              {
                pluginId: "evil@other",
                marketplaceName: "official",
                name: "spoofed",
                description: "Mismatched pluginId must be ignored",
              },
            ],
          }),
        },
      ]);

      const items = yield* marketplacePlugins(PROGRAM).pipe(
        Effect.provideService(EngineLauncher, launcher.service),
      );

      expect(launcher.calls).toEqual([
        {
          command: PROGRAM.binary,
          args: ["plugin", "list", "--available", "--json"],
          cwd: PROGRAM.folder,
          env: PROGRAM.env,
        },
      ]);
      expect(items).toEqual([
        {
          id: "slack",
          marketplace: "official",
          name: "Slack",
          description: "Send Slack messages",
          state: "enabled",
          switchable: true,
          removable: true,
        },
        {
          id: "jira",
          marketplace: "official",
          name: "jira",
          state: "disabled",
        },
        {
          id: "slack",
          marketplace: "team",
          name: "slack",
          description: "Internal Slack bridge",
          state: "available",
        },
      ]);
      for (const item of items) {
        expect(Object.keys(item).sort()).toEqual(
          expect.arrayContaining(["id", "marketplace", "name", "state"]),
        );
        expect("installPath" in item).toBe(false);
        expect("mcpServers" in item).toBe(false);
        expect("url" in item).toBe(false);
        expect("source" in item).toBe(false);
      }
    }).pipe(Effect.scoped),
);

it.effect(
  "lists Claude installed-only snapshot from bare array and blocks multi-scope switches",
  () =>
    Effect.gen(function* () {
      const launcher = fakeLauncher([
        {
          stdout: JSON.stringify([
            {
              id: "example@skills-dir",
              scope: "user",
              enabled: true,
              installPath: "/tmp/skills/example",
            },
            {
              id: "local-only@test-plugins",
              scope: "local",
              enabled: false,
            },
            {
              id: "both@test-plugins",
              scope: "user",
              enabled: false,
              installedAt: "2026-12-01T09:00:00.000Z",
            },
            {
              id: "both@test-plugins",
              scope: "project",
              enabled: true,
            },
          ]),
        },
      ]);

      const items = yield* marketplacePlugins(PROGRAM, false).pipe(
        Effect.provideService(EngineLauncher, launcher.service),
      );

      expect(launcher.calls.map((call) => call.args)).toEqual([["plugin", "list", "--json"]]);
      expect(items).toEqual([
        {
          id: "example",
          marketplace: "skills-dir",
          name: "example",
          state: "enabled",
          switchable: true,
        },
        {
          id: "local-only",
          marketplace: "test-plugins",
          name: "local-only",
          state: "disabled",
        },
        {
          id: "both",
          marketplace: "test-plugins",
          name: "both",
          state: "enabled",
        },
      ]);
    }).pipe(Effect.scoped),
);

it.effect("installs Claude plugins only after rechecking fresh available list", () =>
  Effect.gen(function* () {
    const availablePayload = JSON.stringify({
      installed: [],
      available: [
        {
          pluginId: "example@test-plugins",
          marketplaceName: "test-plugins",
          name: "example",
          description: "Example plugin",
          installPolicy: "AVAILABLE",
        },
      ],
    });
    const launcher = fakeLauncher([
      { stdout: availablePayload },
      { stdout: JSON.stringify({ ok: true }) },
    ]);

    yield* installMarketplacePlugin(PROGRAM, "example", "test-plugins").pipe(
      Effect.provideService(EngineLauncher, launcher.service),
    );
    expect(launcher.calls.map((call) => call.args)).toEqual([
      ["plugin", "list", "--available", "--json"],
      ["plugin", "install", "example@test-plugins", "--json"],
    ]);
  }).pipe(Effect.scoped),
);

const CLAUDE_OWN = {
  id: "example@test-plugins",
  scope: "user",
  enabled: true,
  installedAt: "2026-12-01T09:00:00.000Z",
};
it.effect("uninstalls only the person's own plugin, with its saved data kept", () =>
  Effect.gen(function* () {
    const launcher = fakeLauncher([{ stdout: JSON.stringify([CLAUDE_OWN]) }, { stdout: "{}" }]);
    yield* uninstallMarketplacePlugin(PROGRAM, "example", "test-plugins").pipe(
      Effect.provideService(EngineLauncher, launcher.service),
    );
    expect(launcher.calls.map((call) => call.args)).toEqual([
      ["plugin", "list", "--json"],
      ["plugin", "uninstall", "example@test-plugins", "--scope", "user", "--keep-data", "--json"],
    ]);
  }).pipe(Effect.scoped),
);

it.effect("uninstalls nothing once the plugin is gone, elsewhere too or not the person's", () =>
  Effect.gen(function* () {
    const cases = [
      [],
      [{ ...CLAUDE_OWN, id: "example@other" }],
      [{ ...CLAUDE_OWN, scope: "managed" }],
      [CLAUDE_OWN, { ...CLAUDE_OWN, scope: "project" }],
    ] as const;
    const launcher = fakeLauncher(cases.map((list) => ({ stdout: JSON.stringify(list) })));
    for (let i = 0; i < cases.length; i++) {
      const refused = yield* Effect.flip(
        uninstallMarketplacePlugin(PROGRAM, "example", "test-plugins").pipe(
          Effect.provideService(EngineLauncher, launcher.service),
        ),
      );
      expect(refused._tag).toBe("ENGINE_REFUSED");
    }
    expect(launcher.calls.map((call) => call.args)).toEqual(
      cases.map(() => ["plugin", "list", "--json"]),
    );
  }).pipe(Effect.scoped),
);

it.effect("a failed uninstall is refused without the CLI's own output", () =>
  Effect.gen(function* () {
    const launcher = fakeLauncher([
      { stdout: JSON.stringify([CLAUDE_OWN]) },
      { code: 1, stdout: "SECRET_TOKEN=should-not-appear" },
    ]);
    const failed = yield* Effect.flip(
      uninstallMarketplacePlugin(PROGRAM, "example", "test-plugins").pipe(
        Effect.provideService(EngineLauncher, launcher.service),
      ),
    );
    expect(failed._tag).toBe("ENGINE_REFUSED");
    expect(JSON.stringify(failed) + failed.message).not.toContain("SECRET_TOKEN");
  }).pipe(Effect.scoped),
);

it.effect("refuses invalid names before launching the CLI", () =>
  Effect.gen(function* () {
    const launcher = fakeLauncher([]);
    const badPairs: readonly (readonly [string, string])[] = [
      ["--yes", "official"],
      ["example", "-y"],
      ["a@b", "official"],
      ["../evil", "official"],
      ["https://evil.example/plugin", "official"],
      ["constructor", "official"],
    ];

    for (const [name, marketplace] of badPairs) {
      const exit = yield* Effect.exit(
        installMarketplacePlugin(PROGRAM, name, marketplace).pipe(
          Effect.provideService(EngineLauncher, launcher.service),
        ),
      );
      expect(Exit.isFailure(exit)).toBe(true);
    }
    expect(launcher.calls).toEqual([]);
  }).pipe(Effect.scoped),
);

it.effect(
  "refuses install when the fresh list is stale, already installed, mismatched, or unavailable",
  () =>
    Effect.gen(function* () {
      const cases = [
        {
          payload: { installed: [], available: [] },
        },
        {
          payload: {
            installed: [{ id: "example@test-plugins", scope: "user", enabled: true }],
            available: [
              {
                pluginId: "example@test-plugins",
                marketplaceName: "test-plugins",
                name: "example",
              },
            ],
          },
        },
        {
          payload: {
            installed: [],
            available: [
              {
                pluginId: "other@evil-market",
                marketplaceName: "test-plugins",
                name: "example",
              },
            ],
          },
        },
        {
          payload: {
            installed: [],
            available: [
              {
                pluginId: "example@test-plugins",
                marketplaceName: "test-plugins",
                name: "example",
                installPolicy: "NOT_AVAILABLE",
              },
            ],
          },
        },
      ];

      const launcher = fakeLauncher(
        cases.map(({ payload }) => ({ stdout: JSON.stringify(payload) })),
      );
      for (let i = 0; i < cases.length; i++) {
        const exit = yield* Effect.exit(
          installMarketplacePlugin(PROGRAM, "example", "test-plugins").pipe(
            Effect.provideService(EngineLauncher, launcher.service),
          ),
        );
        expect(Exit.isFailure(exit)).toBe(true);
      }
      expect(launcher.calls.map((call) => call.args)).toEqual(
        cases.map(() => ["plugin", "list", "--available", "--json"]),
      );
    }).pipe(Effect.scoped),
);

it.effect(
  "reads a 6,551-plugin (~4 MiB) Claude available list and rejects non-zero CLI exits without leaking stdout",
  () =>
    Effect.gen(function* () {
      const padding = "x".repeat(520);
      const available = Array.from({ length: 6551 }, (_, index) => ({
        pluginId: `plugin-${index}@official`,
        marketplaceName: "official",
        name: `plugin-${index}`,
        description: `Plugin ${index} ${padding}`,
      }));
      const largeStdout = JSON.stringify({ installed: [], available });
      expect(Buffer.byteLength(largeStdout, "utf8")).toBeGreaterThan(4_000_000);

      const launcher = fakeLauncher([
        { stdout: largeStdout },
        { code: 1, stdout: "SECRET_TOKEN=should-not-appear" },
      ]);

      const items = yield* marketplacePlugins(PROGRAM).pipe(
        Effect.provideService(EngineLauncher, launcher.service),
      );
      expect(items).toHaveLength(6551);
      expect(items[0]).toEqual({
        id: "plugin-0",
        marketplace: "official",
        name: "plugin-0",
        description: `Plugin 0 ${padding}`,
        state: "available",
      });

      const failed = yield* Effect.flip(
        marketplacePlugins(PROGRAM).pipe(Effect.provideService(EngineLauncher, launcher.service)),
      );
      expect(failed._tag).toBe("ENGINE_REFUSED");
      expect(failed.message).not.toContain("SECRET_TOKEN");
    }).pipe(Effect.scoped),
);
