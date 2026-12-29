// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { commandKey } from "../src/renderer/command-key.ts";
import { stageMark } from "../src/renderer/mark-place.ts";
import { Nucleus } from "../src/renderer/Nucleus.tsx";
import { appearanceSnapshot } from "./appearance-fixture.ts";
import { layoutStubs } from "./message-box-fixture.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("a GPU reset gives the mark a new canvas, and a second one a canvas drawn in 2D", async () => {
  layoutStubs();
  // A window that always grants WebGL2: what was asked of each canvas's context, its kind first.
  const asked = new Map<HTMLCanvasElement, string[]>();
  const answers: Record<string, unknown> = {
    createProgram: {},
    getProgramParameter: true,
    createRadialGradient: { addColorStop() {} },
  };
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string) {
    const calls = asked.get(this) ?? [kind];
    asked.set(this, calls);
    const answer = (_: object, name: string) => () => {
      calls.push(name);
      return answers[name];
    };
    return new Proxy({}, { get: answer });
  } as HTMLCanvasElement["getContext"];
  const props = {
    palette: appearanceSnapshot().themes[0]?.palette,
    label: "Matter",
    place: stageMark(),
    command: commandKey("linux"),
    children: () => null,
  } as unknown as ComponentProps<typeof Nucleus>;
  const page = document.createElement("div");
  const root = createRoot(page);
  await act(async () => root.render(<Nucleus {...props} />));
  const shown = () => page.querySelector("canvas") as HTMLCanvasElement;
  const reset = (canvas: HTMLCanvasElement) =>
    act(async () => {
      canvas.dispatchEvent(new Event("webglcontextlost"));
      await new Promise(requestAnimationFrame);
    });

  const first = shown();
  await reset(first);
  const second = shown();
  expect(second).not.toBe(first);
  expect(asked.get(second)).toEqual(expect.arrayContaining(["webgl2", "drawArraysInstanced"]));
  expect(asked.get(first)).toContain("deleteProgram");
  await reset(second);
  expect(asked.get(shown())).toEqual(expect.arrayContaining(["2d", "drawImage"]));
  await act(async () => root.unmount());
});
