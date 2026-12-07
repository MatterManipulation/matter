// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WaitingDialog } from "../src/renderer/WaitingDialog.tsx";
import type { ConfirmationRequest, ConfirmationResolution } from "../src/sdk/confirmations.ts";
import { ConfirmationForm } from "../src/ui/conversation/ConfirmationForm.tsx";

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

const waiting = (
  incoming: ConfirmationRequest,
  answer: (resolution: ConfirmationResolution) => Promise<{ ok: boolean }>,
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
    go={() => {}}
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
