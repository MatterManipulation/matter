// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { Command } from "../src/sdk/agent-commands.ts";
import { CONTEXT_ITEMS_PER_MESSAGE } from "../src/sdk/context-items.ts";
import { ConversationComposer } from "../src/ui/conversation/Composer.tsx";
import type { MessageDraft } from "../src/ui/conversation/message-draft.ts";
import { messageBox, press, typeIn, writeIn } from "./message-box-fixture.ts";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
/** What `@` was asked for, in order. */
let asked: string[] = [];
async function show({
  tooLarge = false,
  full = false,
  folder = true,
  commands,
}: {
  tooLarge?: boolean;
  full?: boolean;
  folder?: boolean;
  commands?: Command[];
} = {}) {
  asked = [];
  function Host() {
    const [draft, setDraft] = useState<MessageDraft>({
      text: "",
      chips: full
        ? Array.from({ length: CONTEXT_ITEMS_PER_MESSAGE }, (_, i) => ({
            kind: "path",
            id: `/work/${i}`,
            item: { kind: "file", path: `/work/${i}`, title: `${i}` },
          }))
        : [],
    });
    return (
      <ConversationComposer
        conversation="c"
        draft={draft}
        onDraftChange={setDraft}
        running={false}
        availability={{ kind: "ready" }}
        onSend={async () => {}}
        onStop={async () => {}}
        {...(commands ? { commands } : {})}
        {...(folder
          ? {
              find: async (query: string) => {
                asked.push(query);
                return {
                  ok: true as const,
                  root: "/work",
                  separator: "/" as const,
                  entries:
                    tooLarge || !"found.ts".includes(query)
                      ? []
                      : [{ path: "found.ts", folder: false }],
                  ...(tooLarge ? { tooLarge: true as const } : {}),
                };
              },
            }
          : {})}
      />
    );
  }
  await act(async () => root.render(<Host />));
  return messageBox(container, "Message");
}
const filesMenu = () => container.querySelector('[role="listbox"][aria-label="Files"]');

test("@ asks main for what is typed as it changes, and offers what main found", async () => {
  const field = await show();
  await writeIn(field, "@fo");
  await act(async () => {});
  expect(asked.at(-1)).toBe("fo");
  expect(filesMenu()?.textContent).toContain("found.ts");
  await writeIn(field, "@missing");
  await act(async () => {});
  expect(asked.at(-1)).toBe("missing");
  expect(filesMenu()?.textContent).toContain("No file or folder here fits that");
});

test("a folder too large to search through says so in one sentence", async () => {
  const field = await show({ tooLarge: true });
  await writeIn(field, "@plan");
  await act(async () => {});
  expect(filesMenu()?.textContent).toBe("This folder is too large to search through.");
});

test("with no folder, @ opens no menu, and the box doesn't offer it", async () => {
  const field = await show({ folder: false });
  expect(field.placeholder).toBe("Ask for anything");
  await writeIn(field, "@src");
  await act(async () => {});
  expect(filesMenu()).toBeNull();
});

test("a folder picked after @ goes with the message as a folder", async () => {
  const sent: unknown[] = [];
  function Host() {
    const [draft, setDraft] = useState<MessageDraft>({ text: "", chips: [] });
    return (
      <ConversationComposer
        conversation="c"
        draft={draft}
        onDraftChange={setDraft}
        running={false}
        availability={{ kind: "ready" }}
        onSend={async (_text, context) => void sent.push(...context)}
        onStop={async () => {}}
        find={async () => ({
          ok: true as const,
          root: "/work",
          separator: "/" as const,
          entries: [{ path: "bakery/notes", folder: true }],
        })}
      />
    );
  }
  await act(async () => root.render(<Host />));
  const field = await messageBox(container, "Message");
  await writeIn(field, "Look in @notes");
  await act(async () => {});
  await press(field, "Enter");
  await press(field, "Enter");
  expect(sent).toEqual([
    { kind: "file", path: "/work/bakery/notes", title: "bakery/notes/", folder: true },
  ]);
});

test("the box names each sign it completes here: @ with a folder, $ with skills, / with commands", async () => {
  expect((await show()).placeholder).toBe("Ask for anything. @ files");
  expect((await show({ commands: [{ name: "compact" }] })).placeholder).toBe(
    "Ask for anything. @ files, / commands",
  );
  const all = await show({
    commands: [{ name: "compact" }, { name: "review", skill: "anywhere" }],
  });
  expect(all.placeholder).toBe("Ask for anything. @ files, $ skills, / commands");
});

test("a path that does not fit stays typed and the box explains why", async () => {
  const field = await show({ full: true });
  await typeIn(field, "@found");
  await press(field, "Enter");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("didn’t fit");
  expect(field.value).toBe("@found");
});

test("Stop follows the runtime stopping state and can recover without ending the turn", async () => {
  const draw = async (stopping: boolean) =>
    act(async () =>
      root.render(
        <ConversationComposer
          conversation="stop"
          draft={{ text: "", chips: [] }}
          onDraftChange={() => {}}
          availability={{ kind: "ready" }}
          running
          stopping={stopping}
          onSend={async () => {}}
          onStop={async () => {}}
        />,
      ),
    );
  await draw(true);
  expect(
    container.querySelector<HTMLButtonElement>('button[aria-label="Stopping"]')?.disabled,
  ).toBe(true);
  await draw(false);
  const stop = container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]');
  expect(stop?.disabled).toBe(false);
  await act(async () => stop?.click());
  expect(container.querySelector<HTMLButtonElement>('button[aria-label="Stop"]')?.disabled).toBe(
    false,
  );
});

test("the message combobox exposes its list only while open", async () => {
  const field = await show();
  expect(field.getAttribute("role")).toBe("combobox");
  expect(field.getAttribute("aria-expanded")).toBe("false");
  expect(field.hasAttribute("aria-controls")).toBe(false);
  await typeIn(field, "@found");
  expect(field.getAttribute("aria-expanded")).toBe("true");
  expect(
    document
      .getElementById(field.getAttribute("aria-activedescendant") ?? "")
      ?.getAttribute("role"),
  ).toBe("option");
  await press(field, "Escape");
  expect(field.getAttribute("aria-expanded")).toBe("false");
  expect(field.hasAttribute("aria-controls")).toBe(false);
  expect(field.hasAttribute("aria-activedescendant")).toBe(false);
});

test("the box counts as Matter does, in characters: a full message ending in an emoji keeps it and sends, and one over says by how much", async () => {
  const sent: string[] = [];
  function Host() {
    const [draft, setDraft] = useState<MessageDraft>({ text: "", chips: [] });
    return (
      <ConversationComposer
        conversation="c"
        draft={draft}
        onDraftChange={setDraft}
        availability={{ kind: "ready" }}
        onSend={async (text) => void sent.push(text)}
      />
    );
  }
  await act(async () => root.render(<Host />));
  const field = await messageBox(container, "Message");
  const send = () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Send"]') ?? undefined;
  // 200,000 characters, the last an emoji that takes two of the browser's units.
  const full = `${"a".repeat(199_999)}🚀`;
  await writeIn(field, `${full}b`);
  // Over by one: nothing is cut, the box says so, and nothing can be sent.
  expect(field.value).toBe(`${full}b`);
  expect(field.maxLength).toBe(-1);
  expect(container.textContent).toContain("1 character over the limit");
  expect(send()?.disabled).toBe(true);
  await writeIn(field, full);
  expect(container.textContent).not.toContain("over the limit");
  expect(send()?.disabled).toBe(false);
  await act(async () => send()?.click());
  expect(sent).toEqual([full]);
});
