// An agent's matter_appearance as main answers it: the read, a change made
// at once and told with the look before it, and what is refused.
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { onTestFinished, test } from "vitest";
import type { ComputerToolAnswer } from "../src/contract/computer-agents.ts";
import { Appearance } from "../src/home/appearance.ts";
import { Permissions } from "../src/home/permissions.ts";
import { MATTER_AGENT } from "../src/quark-host/callers.ts";
import { DEFAULT_APPEARANCE, type Appearance as Look } from "../src/sdk/appearance.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { MATTER_TOOLS } from "../src/sdk/matter-names.ts";
import { agentAppearance } from "../src/server/agent-appearance.ts";
import { appearanceSnapshot, loadThemes } from "../src/server/themes.ts";
import { agentRequest, testTools } from "./endpoint-on.ts";
import { onHome } from "./home.ts";
import { tempFolder } from "./temp-folder.ts";

const SHIPPED = resolve("quarks/appearance/themes");
/** Matter's own themes and the ones Appearance ships, as main reads them. */
const catalogue = Effect.gen(function* () {
  const read = yield* loadThemes(resolve("src/themes"), [
    { id: "appearance", title: "Matter's themes", directory: SHIPPED, names: readdirSync(SHIPPED) },
  ]);
  if (Option.isNone(read)) return yield* Effect.die(new Error("No theme was read"));
  return read.value;
});

const offering = (id: string, names: readonly string[], enabled = true) =>
  ({
    installation: `${id}-1`,
    enabled,
    manifest: {
      id,
      title: id,
      backgrounds: names.map((name) => ({ name, title: name.toUpperCase() })),
    },
  }) as unknown as QuarkDescriptor;
/** Appearance's backgrounds, and one of a quark switched off. */
const QUARKS = [
  offering("appearance", ["space", "sky"]),
  offering("drift", ["tide"]),
  offering("asleep", ["night"], false),
];

/** The tool's main over a fresh home, with each look it told the windows. */
const withLook = <A, E>(
  test: (world: {
    look: ReturnType<typeof agentAppearance>;
    told: Look[];
    now: Effect.Effect<Look>;
    saved: Appearance["Service"];
    switches: Permissions["Service"];
  }) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const home = yield* Effect.promise(() => tempFolder("agent-look"));
    const themes = yield* catalogue;
    return yield* Effect.gen(function* () {
      const saved = yield* Appearance;
      const switches = yield* Permissions;
      const told: Look[] = [];
      const look = agentAppearance({
        looks: {
          painted: Effect.map(saved.current, (now) => appearanceSnapshot(now, themes)),
          change: saved.change,
        },
        quarks: Effect.succeed(QUARKS),
        switches,
        told: (before) => void told.push(before),
      });
      const now = Effect.map(saved.current, ({ appearance }) => appearance);
      return yield* test({ look, told, now, saved, switches });
    }).pipe(Effect.provide(onHome(home, Layer.mergeAll(Appearance.layer, Permissions.layer))));
  });

it.effect("the read says the look and lists what Settings offers here", () =>
  withLook(({ look }) =>
    Effect.gen(function* () {
      const read = yield* look.read;
      expect(read).toMatchObject({
        ok: true,
        background: { quark: "appearance", name: "space" },
        theme: "tokyo-night",
        mode: "dark",
        glass: "thin",
      });
      // An enabled quark's backgrounds, never a switched-off one's.
      expect(read.choices?.backgrounds).toEqual([
        { quark: "appearance", name: "space", title: "SPACE" },
        { quark: "appearance", name: "sky", title: "SKY" },
        { quark: "drift", name: "tide", title: "TIDE" },
      ]);
      expect(read.choices?.themes).toContainEqual({
        id: "appearance/catppuccin-latte",
        name: "Catppuccin Latte",
        mode: "light",
      });
      expect(read.choices?.modes).toEqual(["dark", "light"]);
      expect(read.choices?.glass).toContain("frosted");
    }),
  ),
);

it.effect(
  "a change applies at once, and each one tells the look before it, which saved again undoes it",
  () =>
    withLook(({ look, told, now, saved }) =>
      Effect.gen(function* () {
        const first = yield* look.set({ background: { quark: "drift", name: "tide" } });
        expect(first).toMatchObject({
          background: { quark: "drift", name: "tide" },
          theme: "tokyo-night",
        });
        expect((yield* now).backdrop).toEqual({ quark: "drift", name: "tide" });
        const second = yield* look.set({ mode: "light", glass: "frosted" });
        expect(second).toMatchObject({ mode: "light", glass: "frosted" });
        expect(told).toHaveLength(2);
        expect(told[0]).toEqual(DEFAULT_APPEARANCE);
        expect(told[1]).toEqual({
          ...DEFAULT_APPEARANCE,
          backdrop: { quark: "drift", name: "tide" },
        });
        // The newest toast's Undo goes back one, then the older one's to the start.
        yield* saved.save(told[1] as Look);
        expect(yield* now).toEqual(told[1]);
        yield* saved.save(told[0] as Look);
        expect(yield* now).toEqual(DEFAULT_APPEARANCE);
        // Dark again finds the dark theme the person had, as Settings' own press does.
        yield* look.set({ mode: "light" });
        yield* look.set({ mode: "dark" });
        expect((yield* now).theme).toBe("tokyo-night");
      }),
    ),
);

it.effect("asking for what is set already changes nothing and tells nothing", () =>
  withLook(({ look, told }) =>
    Effect.gen(function* () {
      const same = yield* look.set({ mode: "dark", theme: "tokyo-night", glass: "thin" });
      expect(same.next).toContain("nothing changed");
      expect(told).toEqual([]);
      // Dark asked of a dark theme keeps it, rather than taking dark's first.
      yield* look.set({ theme: "appearance/nord" });
      expect(yield* look.set({ mode: "dark" })).toMatchObject({
        theme: "appearance/nord",
        next: expect.stringContaining("nothing changed"),
      });
      expect(told).toHaveLength(1);
    }),
  ),
);

it.effect("background none is the theme's plain backdrop", () =>
  withLook(({ look, now }) =>
    Effect.gen(function* () {
      expect(yield* look.set({ background: null })).toMatchObject({ background: null });
      expect((yield* now).backdrop).toBeNull();
    }),
  ),
);

it.effect("with the person's switch off, a change is refused saying where to turn it on", () =>
  withLook(({ look, told, now, switches }) =>
    Effect.gen(function* () {
      yield* switches.setChangeLook(false);
      const refused = yield* Effect.flip(look.set({ theme: "appearance/nord" }));
      expect(refused.code).toBe("LOOK_CHANGE_OFF");
      expect(refused.guidance).toContain("Settings → Allowed actions");
      expect(yield* now).toEqual(DEFAULT_APPEARANCE);
      expect(told).toEqual([]);
      // A read still says what is set.
      expect((yield* look.read).theme).toBe("tokyo-night");
      yield* switches.setChangeLook(true);
      expect((yield* look.set({ theme: "appearance/nord" })).theme).toBe("appearance/nord");
    }),
  ),
);

it.effect("what Settings couldn't choose is refused, naming what is installed", () =>
  withLook(({ look, told, now }) =>
    Effect.gen(function* () {
      const background = yield* Effect.flip(
        look.set({ background: { quark: "asleep", name: "night" } }),
      );
      expect(background.code).toBe("UNKNOWN_BACKGROUND");
      expect(background.message).toBe(
        "No background night of asleep is installed here. Installed: appearance's space, sky; drift's tide.",
      );
      const theme = yield* Effect.flip(look.set({ theme: "solarized" }));
      expect(theme.code).toBe("UNKNOWN_THEME");
      expect(theme.message).toContain("appearance/catppuccin-latte");
      const mismatch = yield* Effect.flip(
        look.set({ theme: "appearance/catppuccin-latte", mode: "dark" }),
      );
      expect(mismatch.code).toBe("THEME_MODE_MISMATCH");
      // A refused part changes none of the rest.
      expect(yield* Effect.flip(look.set({ glass: "glow", theme: "solarized" }))).toMatchObject({
        code: "UNKNOWN_THEME",
      });
      expect(yield* now).toEqual(DEFAULT_APPEARANCE);
      expect(told).toEqual([]);
    }),
  ),
);

/** The tool as agents call it, main's answers played by the test: what it
 * asked of main here, and of the Mac. */
async function toolWith(
  there: ComputerToolAnswer = { content: [{ type: "text", text: "the Mac's look" }] },
) {
  const asked: unknown[] = [];
  const answer = { ok: true, background: null, theme: "tokyo-night", mode: "dark", glass: "thin" };
  const tools = testTools(await tempFolder("look-tool"), {
    state: { hostStatus: "ready", quarks: [] } as never,
    main: {
      look: {
        read: async () => {
          asked.push("read");
          return answer;
        },
        set: async (change) => {
          asked.push(change);
          return { ...answer, next: "Changed." };
        },
      },
      elsewhere: {
        on: (on) => Effect.succeed(on === "Mac" ? MAC : undefined),
        tool: (_computer, call) => {
          asked.push(call);
          return there;
        },
      },
    },
  });
  onTestFinished(() => tools.dispose());
  const request = agentRequest(MATTER_AGENT);
  const call = async (input: unknown) => {
    const result = await tools.call(MATTER_TOOLS.appearance, input, request);
    return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  };
  return { asked, call };
}
const MAC = {
  id: "0d9c3a4e-8f5b-4c1d-9a2e-6b7f8c9d0e1f",
  name: "Mac",
  device: "7c1f2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b",
};

test("the tool reads with nothing given, changes with anything given, and asks another computer for its own", async () => {
  const look = await toolWith();
  expect(JSON.parse(await look.call({}))).toEqual({
    background: null,
    theme: "tokyo-night",
    mode: "dark",
    glass: "thin",
  });
  expect(JSON.parse(await look.call({ theme: "appearance/nord", background: null }))).toMatchObject(
    { next: "Changed." },
  );
  expect(await look.call({ on: "Mac", mode: "light" })).toBe("the Mac's look");
  expect(look.asked).toEqual([
    "read",
    { theme: "appearance/nord", background: null },
    { tool: MATTER_TOOLS.appearance, input: { mode: "light" } },
  ]);
  // A glass Settings doesn't offer is refused before main hears of it.
  expect(JSON.parse(await look.call({ glass: "mirror" }))).toMatchObject({ code: "INVALID_INPUT" });
  expect(look.asked).toHaveLength(3);
});

test("a change the other computer's switch refuses names that computer, whose Settings turns it on", async () => {
  const off = {
    ok: false,
    code: "LOOK_CHANGE_OFF",
    message: "The person turned off agents changing Matter's look.",
    guidance: "Ask them to turn it on in Settings → Allowed actions.",
  };
  const look = await toolWith({
    content: [{ type: "text", text: JSON.stringify(off) }],
    isError: true,
  });
  expect(JSON.parse(await look.call({ on: "Mac", theme: "appearance/nord" }))).toMatchObject({
    code: "LOOK_CHANGE_OFF",
    message: "The person turned off agents changing Matter's look on Mac.",
    guidance: expect.stringContaining("Settings → Allowed actions on Mac"),
  });
});
