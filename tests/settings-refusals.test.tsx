// @vitest-environment jsdom
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QuarkSettings } from "../src/renderer/settings/QuarkSettings.tsx";
import { defineQuark } from "../src/sdk/backend/quark.ts";
import type { QuarkDescriptor } from "../src/sdk/contracts.ts";
import { failureContent } from "../src/sdk/mcp-results.ts";
import type { AnyMethodRef } from "../src/sdk/service.ts";
import { defineSettings, Setting, settingsService } from "../src/sdk/settings.ts";
import { startQuark } from "../src/testing/index.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const alphabet = "letters, digits and dashes only";
const text = Setting.text({ title: "Bastion user", help: "Login name.", default: "guest" });
const settings = defineSettings({
  bastionUsername: {
    ...text,
    schema: Schema.toType(text.schema).check(
      Schema.isPattern(/^[a-zA-Z0-9-]+$/, { message: alphabet }),
    ),
  },
  plainUsername: {
    ...text,
    row: { ...text.row, title: "Plain user" },
    schema: Schema.toType(text.schema).check(Schema.isPattern(/^[a-zA-Z0-9-]+$/)),
  },
});
const hook = settingsService(settings) as unknown as { set: AnyMethodRef };
const definition = defineQuark({ services: [], settings, start: Effect.succeed([]) });
const descriptor: QuarkDescriptor = {
  installation: "probe",
  revision: "one",
  enabled: true,
  status: "ready",
  run: 1,
  source: { kind: "folder", path: "/probe" },
  manifest: {
    id: "probe",
    title: "Probe",
    version: "1",
    kit: "2026.11.30.05",
    icon: "icon.svg",
    description: "Probe",
    operations: [],
    settingRows: Object.values(settings).map(({ key, spec }) => ({
      key,
      kind: "text",
      title: spec.row.title,
      help: spec.row.help,
      default: spec.default,
    })),
  },
};

it.effect(
  "a narrowed row's title and schema reason reach its field and an agent, with plain words when there is no message",
  () =>
    Effect.gen(function* () {
      const quark = yield* startQuark(definition);
      const run = Effect.runPromiseWith(yield* Effect.context<never>());
      const container = document.createElement("div");
      document.body.append(container);
      const root = createRoot(container);
      yield* Effect.addFinalizer(() =>
        Effect.promise(async () => {
          await act(async () => root.unmount());
          container.remove();
        }),
      );
      yield* Effect.promise(() =>
        act(async () =>
          root.render(
            <QuarkSettings
              quark={descriptor}
              settings={{
                live: {
                  "probe:bastionUsername": { value: "guest" },
                  "probe:plainUsername": { value: "guest" },
                },
                changed: [],
                call: (_quark, row, _method, value) =>
                  run(quark.call(hook.set, { key: row.key, value })),
              }}
            />,
          ),
        ),
      );
      for (const [key, title, message] of [
        ["bastionUsername", "Bastion user", `Bastion user: ${alphabet}`],
        ["plainUsername", "Plain user", "Plain user can't be that."],
      ]) {
        const field = container.querySelector<HTMLInputElement>(`input[aria-label="${title}"]`);
        if (!field) throw new Error(`No field ${title}`);
        yield* Effect.promise(() =>
          act(async () => {
            field.focus();
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
              field,
              "bad name",
            );
            field.dispatchEvent(new Event("input", { bubbles: true }));
          }),
        );
        yield* Effect.promise(() => act(async () => field.blur()));
        const row = field.closest("fieldset");
        const alert = row?.querySelector('[role="alert"]');
        expect(alert?.textContent).toBe(message);
        // It is the row's note, which describes the row under its name and
        // field, never beside the field where a long one squeezes the name.
        const notes = (row?.getAttribute("aria-describedby") ?? "")
          .split(" ")
          .map((id) => document.getElementById(id));
        expect(notes.some((note) => note?.contains(alert ?? null))).toBe(true);
        expect(field.value).toBe("bad name");
        const failure = yield* Effect.flip(quark.call(hook.set, { key, value: "bad name" }));
        expect(failureContent(failure).content).toEqual([
          { type: "text", text: JSON.stringify({ ok: false, code: "INVALID_INPUT", message }) },
        ]);
      }
      yield* quark.call(hook.set, { key: "bastionUsername", value: "guest-2" });
    }).pipe(Effect.scoped),
);
