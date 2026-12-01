// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WaitingDialog } from "../src/renderer/WaitingDialog.tsx";
import type { ConfirmationRequest, ConfirmationResolution } from "../src/sdk/confirmations.ts";
import type { ShownConversation } from "../src/sdk/desktop.ts";
import { ConfirmationForm } from "../src/ui/conversation/ConfirmationForm.tsx";
import { QuarkMessage } from "../src/ui/conversation/MessageRows.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const byRole = (role: string, name: string) =>
  [
    ...document.querySelectorAll<HTMLElement>(
      role === "button" ? "button,[role=button]" : `[role=${role}]`,
    ),
  ].find((element) => (element.getAttribute("aria-label") ?? element.textContent) === name) ?? null;
const press = async (element: HTMLElement | null) => {
  if (!element) throw new Error("No control to press");
  await act(async () => element.click());
};
const request: ConfirmationRequest = {
  id: "restore",
  title: "Restore these files?",
  rows: [],
  confirmLabel: "Restore",
  danger: true,
  requester: { id: "code", title: "Code", installation: "code-1" },
  askedAt: 1,
};
const note = (text: string) => (
  <QuarkMessage
    id="told"
    quark={{ id: "code", title: "Code" }}
    iconUrl={undefined}
    agent={undefined}
    text={text}
  />
);

test("a typed ask's source opens on click or Enter without answering; its input still submits", async () => {
  const opened: string[] = [];
  const answers: ConfirmationResolution[] = [];
  await act(async () =>
    root.render(
      <ConfirmationForm
        request={{
          ...request,
          danger: undefined,
          input: {
            label: "Token",
            secret: true,
            source: { label: "Create a token", url: "https://example.com/new?kind=token" },
          },
        }}
        answer={async (resolution) => {
          answers.push(resolution);
          return { ok: true };
        }}
        armed
        openLink={(url) => void opened.push(url)}
      />,
    ),
  );
  const input = host.querySelector<HTMLInputElement>("input");
  const link = host.querySelector<HTMLAnchorElement>("a");
  if (!input || !link) throw new Error("Missing typed ask");
  expect(link.textContent).toBe("Create a tokenexample.com");
  expect(input.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "made-up-token",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press(link);
  link.focus();
  await act(async () =>
    link.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    ),
  );
  expect(opened).toEqual([
    "https://example.com/new?kind=token",
    "https://example.com/new?kind=token",
  ]);
  expect(answers).toEqual([]);
  expect(byRole("button", "Restore")?.getAttribute("disabled")).toBeNull();
  // The browser submits this form when Enter is pressed in its input.
  await act(async () => input.form?.requestSubmit());
  expect(answers).toEqual([{ id: request.id, decision: "confirmed", inputValue: "made-up-token" }]);
});

test("a fitting one-line quark message is text, with no disclosure", async () => {
  await act(async () => root.render(note("Files restored.")));
  expect(document.body.textContent).toContain("Files restored.");
  expect(byRole("button", "Files restored.")).toBeNull();
});

test("a multiline quark message opens its markdown and folds by the same first line", async () => {
  await act(async () => root.render(note("Watch PR\n\n- **Checks failed**\n- Review requested")));
  const toggle = byRole("button", "Watch PR");
  expect(toggle?.getAttribute("aria-expanded")).toBe("false");
  expect(document.body.textContent).not.toContain("Checks failed");
  await press(toggle);
  expect(toggle?.getAttribute("aria-expanded")).toBe("true");
  expect(document.body.textContent).toContain("Checks failed");
  expect(document.body.textContent).toContain("Review requested");
  expect(byRole("button", "Watch PR")).toBe(toggle);
  await press(toggle);
  expect(document.body.textContent).not.toContain("Checks failed");
});

test("a one-line quark message becomes a disclosure when it no longer fits", async () => {
  let width = 400;
  let resized: (() => void) | undefined;
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(300);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  await act(async () => root.render(note("Checks finished and the review is ready.")));
  expect(byRole("button", "Checks finished and the review is ready.")).toBeNull();
  width = 200;
  await act(async () => resized?.());
  const toggle = byRole("button", "Checks finished and the review is ready.");
  expect(toggle?.getAttribute("aria-expanded")).toBe("false");
  await press(toggle);
  expect(toggle?.getAttribute("aria-expanded")).toBe("true");
});

const waiting = (
  incoming: ConfirmationRequest,
  answer: (resolution: ConfirmationResolution) => Promise<{ ok: boolean }>,
  go: (conversation: ShownConversation) => void = () => {},
) => (
  <WaitingDialog
    items={[
      {
        computer: "here",
        kind: "confirmation",
        id: incoming.id,
        askedAt: incoming.askedAt,
        request: incoming,
      },
    ]}
    iconOf={() => undefined}
    answer={(_item, resolution) => answer(resolution)}
    approve={async () => false}
    reply={async () => false}
    onLater={() => {}}
    go={go}
    shows={() => false}
    top={60}
  />
);

test("a person's confirmation holds background focus, starts on Cancel, and returns to the opener", async () => {
  const answers: ConfirmationResolution[] = [];
  await act(async () =>
    root.render(
      <div>
        <button type="button">Restore files</button>
      </div>,
    ),
  );
  const opener = byRole("button", "Restore files");
  opener?.focus();
  await act(async () =>
    root.render(
      <div>
        <button type="button">Restore files</button>
        {waiting({ ...request, caller: { kind: "person" } }, async (answer) => {
          answers.push(answer);
          return { ok: true };
        })}
      </div>,
    ),
  );
  const cancel = byRole("button", "Cancel");
  expect(cancel).not.toBeNull();
  expect(document.activeElement).toBe(cancel);
  opener?.focus();
  expect(document.activeElement).toBe(cancel);
  await act(async () =>
    cancel?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  expect(answers).toEqual([{ id: "restore", decision: "cancelled" }]);
  await act(async () =>
    root.render(
      <div>
        <button type="button">Restore files</button>
      </div>,
    ),
  );
  expect(document.activeElement).toBe(byRole("button", "Restore files"));
});

test("an agent's confirmation leaves background controls reachable", async () => {
  await act(async () =>
    root.render(
      <>
        <button type="button">Read conversation</button>
        {waiting({ ...request, caller: { kind: "matter-agent" } }, async () => ({ ok: true }))}
      </>,
    ),
  );
  const background = byRole("button", "Read conversation");
  background?.focus();
  expect(document.activeElement).toBe(background);
  expect(byRole("button", "Later")).not.toBeNull();
});

test("what an agent asks in a conversation out of sight is one line that goes there", async () => {
  const went: ShownConversation[] = [];
  await act(async () =>
    root.render(
      waiting(
        { ...request, caller: { kind: "matter-agent" } },
        async () => ({ ok: true }),
        (conversation) => went.push(conversation),
      ),
    ),
  );
  const line = document.querySelector('[role="dialog"]');
  expect(line?.getAttribute("aria-label")).toContain("Restore these files?");
  expect(byRole("dialog", "Waiting for you")).toBeNull();
  // Its answers are the conversation's: the line only goes there.
  expect(byRole("button", "Restore")).toBeNull();
  await press(byRole("button", "Open"));
  expect(went).toEqual([{ kind: "matter" }]);
});

test("a request no conversation asked keeps its card, answered there", async () => {
  await act(async () =>
    root.render(waiting({ ...request, caller: { kind: "outside" } }, async () => ({ ok: true }))),
  );
  expect(byRole("dialog", "Waiting for you")?.textContent).toContain("Restore these files?");
  expect(byRole("button", "Restore")).not.toBeNull();
  expect(byRole("button", "Open")).toBeNull();
});

test("a person's confirmation takes precedence over older agent work until answered", async () => {
  const older = {
    ...request,
    id: "agent",
    title: "An agent's question",
    caller: { kind: "matter-agent" as const },
  };
  const mine = { ...request, caller: { kind: "person" as const } };
  await act(async () =>
    root.render(
      <WaitingDialog
        items={[older, mine].map((request) => ({
          computer: "here",
          kind: "confirmation",
          id: request.id,
          askedAt: request.askedAt,
          request,
        }))}
        iconOf={() => undefined}
        answer={async () => ({ ok: true })}
        approve={async () => false}
        reply={async () => false}
        onLater={() => {}}
        go={() => {}}
        shows={() => false}
        top={60}
      />,
    ),
  );
  expect(byRole("button", "Cancel")).not.toBeNull();
  expect(document.body.textContent).toContain("Restore these files?");
  expect(document.body.textContent).not.toContain("An agent's question");
  expect(byRole("button", "Next request")).toBeNull();
});

test.each(["Allow", "Decline", "Later"])(
  "notification consent uses the notification card and offers %s",
  async (choice) => {
    const answers: ConfirmationResolution[] = [];
    let later = false;
    const incoming = {
      ...request,
      id: "consent",
      title: "Let Code notify you?",
      danger: false,
      confirmLabel: "Allow",
      notification: { title: "Review ready", body: "The local changes are ready to read." },
    };
    await act(async () =>
      root.render(
        <WaitingDialog
          items={[
            {
              computer: "here",
              kind: "confirmation",
              id: incoming.id,
              askedAt: 1,
              request: incoming,
            },
          ]}
          iconOf={() => undefined}
          answer={async (_item, answer) => {
            answers.push(answer);
            return { ok: true };
          }}
          approve={async () => false}
          reply={async () => false}
          onLater={() => {
            later = true;
          }}
          go={() => {}}
          shows={() => false}
          top={60}
        />,
      ),
    );
    expect(byRole("dialog", "Waiting for you")).toBeNull();
    const card = byRole("status", "Let Code notify you?");
    expect(card?.textContent).toContain("Let Code notify you?");
    expect(card?.textContent).toContain("Review ready");
    expect(card?.textContent).toContain("The local changes are ready to read.");
    await act(async () => vi.advanceTimersByTime(7_000));
    expect(byRole("status", "Let Code notify you?")).toBe(card);
    await press(byRole("button", choice));
    expect(later).toBe(choice === "Later");
    expect(answers).toEqual(
      choice === "Later"
        ? []
        : [{ id: "consent", decision: choice === "Allow" ? "confirmed" : "cancelled" }],
    );
  },
);

test("under a finger, Return in a card's one field answers nothing, a requested secret among them; its button answers", async () => {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: query === "(pointer: coarse)",
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList,
  );
  const answers: ConfirmationResolution[] = [];
  await act(async () =>
    root.render(
      <ConfirmationForm
        request={{
          ...request,
          danger: undefined,
          confirmLabel: "Save",
          input: { label: "Token", secret: true },
        }}
        answer={async (resolution) => {
          answers.push(resolution);
          return { ok: true };
        }}
        armed
        openLink={() => {}}
      />,
    ),
  );
  const input = host.querySelector<HTMLInputElement>("input");
  if (!input) throw new Error("No field");
  expect(input.getAttribute("enterkeyhint")).toBe("done");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      "made-up-token",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  // What the browser does on Return in its one field: nothing is answered.
  await act(async () => input.form?.requestSubmit());
  expect(answers).toEqual([]);
  await press(byRole("button", "Save"));
  expect(answers).toEqual([{ id: request.id, decision: "confirmed", inputValue: "made-up-token" }]);
});

test("a fact's whole value is available in a tooltip; code details remain readable", async () => {
  const value =
    "README.md changes, src/cli.js changes, and the complete explanation of the files being restored.";
  await act(async () =>
    root.render(
      <ConfirmationForm
        request={{
          ...request,
          rows: [{ label: "Files", value }],
          details: {
            label: "Command",
            items: [{ body: "git restore -- README.md src/cli.js", code: true }],
          },
        }}
        answer={async () => ({ ok: true })}
        armed
        openLink={() => {}}
      />,
    ),
  );
  const fact = document.querySelector<HTMLElement>(`[aria-label="${value}"]`);
  expect(fact?.textContent).toBe(value);
  await act(async () => fact?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
  await act(async () => fact?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true })));
  await act(async () => vi.advanceTimersByTime(500));
  expect(byRole("tooltip", value)?.textContent).toBe(value);
  expect(document.body.textContent).toContain("git restore -- README.md src/cli.js");
});

test("details with no heading and an item with no title draw their words alone, nothing empty", async () => {
  const body = "Create a classic token with the repo scope.";
  await act(async () =>
    root.render(
      <ConfirmationForm
        request={{ ...request, rows: [], details: { items: [{ body }] } }}
        answer={async () => ({ ok: true })}
        armed
        openLink={() => {}}
      />,
    ),
  );
  const details = [...document.querySelectorAll("section")].find((section) =>
    section.textContent?.includes(body),
  );
  // Its words, and no heading or title line above them: an empty one shows
  // no text, so only its element can say it is there.
  expect(details?.textContent).toBe(body);
  expect(details?.querySelector("h4, span")).toBeNull();
});

test("a notification consent still lets the person reach another waiting request", async () => {
  const consent = {
    ...request,
    id: "consent",
    title: "Let Code notify you?",
    confirmLabel: "Allow",
    notification: { title: "Review ready" },
  };
  await act(async () =>
    root.render(
      <WaitingDialog
        items={[consent, { ...request, caller: { kind: "outside" as const } }].map((request) => ({
          computer: "here",
          kind: "confirmation",
          id: request.id,
          askedAt: request.askedAt,
          request,
        }))}
        iconOf={() => undefined}
        answer={async () => ({ ok: true })}
        approve={async () => false}
        reply={async () => false}
        onLater={() => {}}
        go={() => {}}
        shows={() => false}
        top={60}
      />,
    ),
  );
  expect(byRole("status", "Let Code notify you?")).not.toBeNull();
  await press(byRole("button", "Next request"));
  expect(byRole("dialog", "Waiting for you")?.textContent).toContain("Restore these files?");
});
