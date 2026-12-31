// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { WaitingDialog } from "../src/renderer/WaitingDialog.tsx";
import type { ConfirmationRequest, ConfirmationResolution } from "../src/sdk/confirmations.ts";
import { ConfirmationForm } from "../src/ui/conversation/ConfirmationForm.tsx";
import { press, typeInto } from "./page-controls.ts";
import { container as host, root, rootPerTest } from "./page-root.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
rootPerTest();

const byRole = (role: string, name: string) =>
  [
    ...document.querySelectorAll<HTMLElement>(
      role === "button" ? "button,[role=button]" : `[role=${role}]`,
    ),
  ].find((element) => (element.getAttribute("aria-label") ?? element.textContent) === name) ?? null;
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
  await typeInto(input, "made-up-token");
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
  requests: readonly ConfirmationRequest[],
  answer: (resolution: ConfirmationResolution) => Promise<{ ok: boolean }> = async () => ({
    ok: true,
  }),
  onLater = () => {},
  onMore = () => {},
) => (
  <WaitingDialog
    items={requests.map((request) => ({
      computer: "here",
      kind: "confirmation",
      id: request.id,
      askedAt: request.askedAt,
      request,
    }))}
    answer={(_item, resolution) => answer(resolution)}
    approve={async () => false}
    reply={async () => false}
    onLater={onLater}
    go={() => {}}
    shows={() => false}
    onMore={onMore}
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
        {waiting([{ ...request, caller: { kind: "person" } }], async (answer) => {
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
  await act(async () => root.render(waiting([older, mine])));
  expect(byRole("button", "Cancel")).not.toBeNull();
  expect(document.body.textContent).toContain("Restore these files?");
  expect(document.body.textContent).not.toContain("An agent's question");
  // Theirs to answer before anything else: nothing on it leads elsewhere.
  for (const name of ["1 more waiting", "Open", "Put away"])
    expect(byRole("button", name)).toBeNull();
});

test.each(["Allow", "Decline", "Put away"])(
  "notification consent is a question like any other, with the notification it asks about, and offers %s",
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
        waiting(
          [incoming],
          async (answer) => {
            answers.push(answer);
            return { ok: true };
          },
          () => {
            later = true;
          },
        ),
      ),
    );
    const card = byRole("dialog", "Waiting for you");
    expect(card?.textContent).toContain("Let Code notify you?");
    expect(card?.textContent).toContain("Review ready");
    expect(card?.textContent).toContain("The local changes are ready to read.");
    // News leaves by itself; a question stays.
    await act(async () => vi.advanceTimersByTime(7_000));
    expect(byRole("dialog", "Waiting for you")).toBe(card);
    await press(byRole("button", choice));
    expect(later).toBe(choice === "Put away");
    expect(answers).toEqual(
      choice === "Put away"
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
  await typeInto(input, "made-up-token");
  // What the browser does on Return in its one field: nothing is answered.
  await act(async () => input.form?.requestSubmit());
  expect(answers).toEqual([]);
  await press(byRole("button", "Save"));
  expect(answers).toEqual([{ id: request.id, decision: "confirmed", inputValue: "made-up-token" }]);
});

test("a card says how many more wait: a press lists them, and Right on the item shows the next", async () => {
  const consent = {
    ...request,
    id: "consent",
    title: "Let Code notify you?",
    confirmLabel: "Allow",
    notification: { title: "Review ready" },
  };
  const other = { ...request, caller: { kind: "outside" as const } };
  let listed = 0;
  await act(async () =>
    root.render(
      waiting([consent, other], undefined, undefined, () => {
        listed += 1;
      }),
    ),
  );
  const card = () => byRole("dialog", "Waiting for you");
  expect(card()?.querySelector("h2")?.textContent).toBe("Let Code notify you?");
  await press(byRole("button", "1 more waiting"));
  expect(listed).toBe(1);
  await act(async () =>
    card()
      ?.querySelector(".waiting-detail")
      ?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })),
  );
  expect(card()?.querySelector("h2")?.textContent).toBe("Restore these files?");
});
