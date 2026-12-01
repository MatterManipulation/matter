// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { type WindowFrame, WindowFrameContext } from "../src/ui/frame.tsx";
import { ModalBackdrop, ModalPanel } from "../src/ui/Modal.tsx";
import { QuarkScopeContext } from "../src/ui/scope.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
});

const panel = { collapsed: false, width: undefined, resize: () => {}, present: () => () => {} };

/** A quark's window as Matter's frame draws it: its body, under a header,
 * and where its dialogs are drawn, over the body. */
function quarkWindow() {
  const window = document.createElement("div");
  window.dataset.windowId = "alpha";
  const body = document.createElement("div");
  const sheets = document.createElement("div");
  window.append(body, sheets);
  document.body.append(window);
  const frame: WindowFrame = {
    active: true,
    inSight: true,
    sidebar: panel,
    endPanel: panel,
    command: () => () => {},
    showActions: () => () => {},
    showAsk: () => () => {},
    dialogs: { body, layer: sheets },
  };
  return { body, sheets, frame };
}

const button = (label: string) =>
  [...document.querySelectorAll("button")].find((each) => each.textContent === label) ?? null;

test("a dialog over all of Matter opened from a quark's sheet goes back to the window once both close, the sheet first", async () => {
  const { body, frame } = quarkWindow();
  const container = document.createElement("div");
  body.append(container);
  const root = createRoot(container);
  const draw = (open: { sheet: boolean; matter: boolean }) =>
    act(async () =>
      root.render(
        <>
          <QuarkScopeContext.Provider value={{ id: "alpha", installation: "alpha" }}>
            <WindowFrameContext.Provider value={frame}>
              <button type="button">Ask</button>
              {open.sheet && (
                <ModalBackdrop onClose={() => {}}>
                  <ModalPanel width="narrow" aria-label="Alpha asks">
                    <button type="button">In Alpha's sheet</button>
                  </ModalPanel>
                </ModalBackdrop>
              )}
            </WindowFrameContext.Provider>
          </QuarkScopeContext.Provider>
          {open.matter && (
            <ModalBackdrop onClose={() => {}}>
              <ModalPanel width="narrow" aria-label="Matter asks">
                <button type="button">In Matter's dialog</button>
              </ModalPanel>
            </ModalBackdrop>
          )}
        </>,
      ),
    );
  await draw({ sheet: false, matter: false });
  const ask = button("Ask");
  ask?.focus();
  await draw({ sheet: true, matter: false });
  expect(document.activeElement).toBe(button("In Alpha's sheet"));
  // Matter's dialog opens from inside the sheet, and the sheet closes beneath it.
  await draw({ sheet: true, matter: true });
  await draw({ sheet: false, matter: true });
  await act(async () => {});
  expect(document.activeElement).toBe(button("In Matter's dialog"));
  await draw({ sheet: false, matter: false });
  await act(async () => {});
  expect(document.activeElement).toBe(ask);
  root.unmount();
});

test("a dialog drawn in one of Matter's windows leaves its other windows usable, unlike one drawn in none", async () => {
  const { body, sheets, frame } = quarkWindow();
  const conversation = document.createElement("div");
  conversation.append(Object.assign(document.createElement("button"), { textContent: "Send" }));
  document.body.append(conversation);
  const show = async (inFrame: boolean) => {
    const container = document.createElement("div");
    body.append(container);
    const root = createRoot(container);
    const dialog = (
      <ModalBackdrop onClose={() => {}}>
        <ModalPanel width="narrow" aria-label="Install Alpha?">
          <button type="button">Install</button>
        </ModalPanel>
      </ModalBackdrop>
    );
    await act(async () =>
      root.render(
        inFrame ? (
          <WindowFrameContext.Provider value={frame}>{dialog}</WindowFrameContext.Provider>
        ) : (
          dialog
        ),
      ),
    );
    return root;
  };
  const inWindow = await show(true);
  expect(sheets.contains(button("Install"))).toBe(true);
  expect(button("Send")?.closest("[inert]")).toBeNull();
  await act(async () => inWindow.unmount());
  const overAll = await show(false);
  expect(sheets.contains(button("Install"))).toBe(false);
  expect(button("Send")?.closest("[inert]")).not.toBeNull();
  await act(async () => overAll.unmount());
});

test("a quark's dialog opened while its web page had the focus closes without throwing, back to its window's title", async () => {
  const { body, frame } = quarkWindow();
  const title = document.createElement("button");
  title.className = "floating-window-drag";
  body.before(title);
  // A page's webview, whose focus Electron's throws on while it isn't attached.
  const page = document.createElement("webview");
  page.tabIndex = 0;
  body.append(page);
  const container = document.createElement("div");
  body.append(container);
  const root = createRoot(container);
  const draw = (open: boolean) =>
    act(async () =>
      root.render(
        <QuarkScopeContext.Provider value={{ id: "alpha", installation: "alpha" }}>
          <WindowFrameContext.Provider value={frame}>
            {open && (
              <ModalBackdrop onClose={() => {}}>
                <ModalPanel width="narrow" aria-label="The page asks">
                  <button type="button">OK</button>
                </ModalPanel>
              </ModalBackdrop>
            )}
          </WindowFrameContext.Provider>
        </QuarkScopeContext.Provider>,
      ),
    );
  await draw(false);
  page.focus();
  page.focus = () => {
    throw new TypeError("Cannot read properties of null (reading 'focus')");
  };
  await draw(true);
  expect(document.activeElement).toBe(button("OK"));
  await draw(false);
  await act(async () => {});
  expect(document.activeElement).toBe(title);
  root.unmount();
});
