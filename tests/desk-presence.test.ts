import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { MainWindow } from "../src/shell/main-window.ts";
import { fakeLink, LOOK } from "./desk-link-fake.ts";
import { fakeWindow, SHOWN_APP } from "./main-window-fake.ts";

it.effect(
  "Matter's window tells the server each change of whether it is on screen and focused, in Electron's turn",
  () => {
    const now = { visible: true, focused: true, hidden: false };
    let heard = () => {};
    const link = fakeLink();
    const presence = () =>
      link.told.filter(([path]) => path === "presence").map(([, each]) => each);
    return Effect.gen(function* () {
      const fake = fakeWindow({ visible: () => now.visible, focused: () => now.focused });
      const window = yield* MainWindow;
      yield* window.paint(LOOK);
      // Nothing is said before the window opens.
      expect(presence()).toEqual([]);
      yield* window.open(() => fake.window);
      expect(presence()).toEqual([{ visible: true, focused: true }]);
      now.focused = false;
      // Unsaid until the window says it changed.
      expect(presence()).toHaveLength(1);
      fake.window.emit("blur");
      expect(presence().at(-1)).toEqual({ visible: true, focused: false });
      now.visible = false;
      fake.window.emit("minimize");
      expect(presence().at(-1)).toEqual({ visible: false, focused: false });
      now.visible = true;
      now.focused = true;
      fake.window.emit("restore");
      expect(presence().at(-1)).toEqual({ visible: true, focused: true });
      // A Mac hides the app as a whole, which the window doesn't say.
      now.hidden = true;
      heard();
      expect(presence().at(-1)).toEqual({ visible: false, focused: true });
    }).pipe(
      Effect.provide(
        MainWindow.layer(
          {
            now: () => now.hidden,
            changes: (listener) => {
              heard = listener;
              return () => {};
            },
          },
          () => {},
          () => false,
        ).pipe(Layer.provide(link.layer)),
      ),
    );
  },
);

it.effect(
  "once a quit began, Matter's window answers none and opens none: a second launch or the server's front brings nothing forward",
  () => {
    let quitting = false;
    return Effect.gen(function* () {
      const window = yield* MainWindow;
      yield* window.paint(LOOK);
      const fake = fakeWindow();
      yield* window.open(() => fake.window);
      expect(window.front()).toBe(fake.window);
      expect(fake.brought).toEqual(["show", "focus"]);
      quitting = true;
      expect(window.current()).toBeUndefined();
      expect(window.front()).toBeUndefined();
      expect(fake.brought).toEqual(["show", "focus"]);
      // A start still under way opens none: it ends there.
      let made = 0;
      const opened = yield* Effect.exit(
        window.open(() => {
          made += 1;
          return fakeWindow().window;
        }),
      );
      expect(Exit.hasInterrupts(opened)).toBe(true);
      expect(made).toBe(0);
    }).pipe(
      Effect.provide(
        MainWindow.layer(
          SHOWN_APP,
          () => {},
          () => quitting,
        ).pipe(Layer.provide(fakeLink().layer)),
      ),
    );
  },
);
