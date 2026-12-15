import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 900,
    height: 700,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  const run = <T>(code: string): Promise<T> => page.executeJavaScript(code);
  const frame = () => run("new Promise(requestAnimationFrame)");
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const centre = (selector: string, text: string) =>
    run<{ x: number; y: number }>(`{
      const element = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.trim() === ${JSON.stringify(text)});
      const box = element.getBoundingClientRect();
      ({ x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) });
    }`);
  const move = async (to: { x: number; y: number }) => {
    page.sendInputEvent({ type: "mouseMove", ...to });
    await frame();
  };
  const press = async (at: { x: number; y: number }, button: "left" | "right") => {
    page.sendInputEvent({ type: "mouseDown", button, clickCount: 1, ...at });
    page.sendInputEvent({ type: "mouseUp", button, clickCount: 1, ...at });
    await frame();
    await frame();
  };
  const key = async (keyCode: string, modifiers: "shift"[] = []) => {
    page.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    page.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    await frame();
    await frame();
  };
  const menus = () =>
    run<{ label: string; top: number; left: number; bottom: number; right: number }[]>(
      `[...document.querySelectorAll('[role="menu"]')].map(m => { const b = m.getBoundingClientRect(); return { label: m.getAttribute('aria-label'), top: b.top, left: b.left, bottom: b.bottom, right: b.right }; })`,
    );
  const focused = () =>
    run<string>(
      `document.activeElement?.querySelector('.matter-action-label')?.textContent ?? document.activeElement?.className ?? ''`,
    );
  try {
    await window.loadFile(file);
    await frame();
    const body = await run<{ top: number; left: number; bottom: number; right: number }>(
      `JSON.parse(JSON.stringify(document.querySelector('.proof-body').getBoundingClientRect()))`,
    );

    // At the window's right and bottom edges it opens the other way, inside.
    const corner = await centre(".proof-link", "Corner");
    const at = { x: corner.x + 40, y: corner.y };
    await press(at, "right");
    const [edge] = await menus();
    await key("Escape");
    const afterEscape = await menus();

    // Resting on Snooze opens its submenu; a diagonal crossing Settle keeps it.
    const first = await centre(".proof-link", "First");
    await press(first, "right");
    const snooze = await centre(".matter-action", "Snooze");
    await move({ x: snooze.x - 30, y: snooze.y });
    await move(snooze);
    await wait(400);
    await frame();
    const rested = (await menus()).map((menu) => menu.label);
    const target = await centre(".matter-action", "Until next week");
    const kept: number[] = [];
    let crossedSettle = false;
    const steps = 14;
    for (let step = 1; step <= steps; step++) {
      const point = {
        x: Math.round(snooze.x + ((target.x - snooze.x) * step) / steps),
        y: Math.round(snooze.y + ((target.y - snooze.y) * step) / steps),
      };
      await move(point);
      const over = await run<string>(
        `document.elementFromPoint(${point.x}, ${point.y})?.closest('.matter-action')?.textContent ?? ''`,
      );
      if (over.includes("Settle")) crossedSettle = true;
      kept.push((await menus()).length);
    }
    await press(target, "left");
    const chosen = await run<string[]>("window.chosen.slice()");
    const closed = await menus();

    // Down the menu onto Settle, resting: the submenu goes.
    await press(first, "right");
    await move({ x: snooze.x - 30, y: snooze.y });
    await move(snooze);
    await wait(400);
    const settle = await centre(".matter-action", "Settle");
    await move({ x: settle.x - 40, y: snooze.y + 6 });
    await move({ x: settle.x - 40, y: settle.y });
    await wait(450);
    await frame();
    const away = (await menus()).map((menu) => menu.label);
    const lit = await focused();
    // A press outside closes it.
    await press({ x: body.right - 20, y: body.top + 20 }, "left");
    const pressedAway = await menus();

    // Shift+F10 on the focused row opens it once, on its first action.
    const second = await centre(".proof-link", "Second");
    await press(second, "left");
    await key("F10", ["shift"]);
    const keyed = (await menus()).map((menu) => menu.label);
    const keyedFocus = await focused();
    await key("Escape");
    const back = await run<string>("document.activeElement?.textContent ?? ''");

    // A real Tab closes it with the focus back on the row, not past it.
    await key("F10", ["shift"]);
    await key("Tab");
    const tabbed = {
      menus: (await menus()).length,
      focus: await run<string>("document.activeElement?.textContent ?? ''"),
    };

    // Opened by the pointer resting, the keys go into the submenu from its row.
    await press(first, "right");
    const snoozeRow = await centre(".matter-action", "Snooze");
    await move({ x: snoozeRow.x - 30, y: snoozeRow.y });
    await move(snoozeRow);
    await wait(400);
    await move({ x: snoozeRow.x - 20, y: snoozeRow.y + 2 });
    await key("Right");
    const entered = await focused();
    await key("Escape");

    // In a window too short for it, the keys scroll the action they light into view.
    await run("document.querySelector('.proof-body').style.height = '170px'");
    await frame();
    await press(first, "right");
    await key("End");
    const lastLit = await run<{ name: string; inside: boolean }>(`(() => {
      const row = document.activeElement, menu = row.closest('[role="menu"]');
      const r = row.getBoundingClientRect(), m = menu.getBoundingClientRect();
      return { name: row.querySelector('.matter-action-label')?.textContent ?? '', inside: r.top >= m.top - 1 && r.bottom <= m.bottom + 1 };
    })()`);
    await key("Escape");

    // In a narrow window where capping maxWidth wraps a row's detail to two lines,
    // the menu grows with it so the final row stays visible and clickable.
    await run(`(() => {
      const b = document.querySelector('.proof-body');
      b.style.width = '210px';
      b.style.height = '320px';
      document.querySelector('.proof-top').style.width = '180px';
    })()`);
    await frame();
    const wrappedTrigger = await centre(".proof-link", "Wrapped");
    await press(wrappedTrigger, "right");
    await wait(220);
    await frame();
    const wrappedState = await run<{
      detailHeight: number;
      visible: boolean;
      point: { x: number; y: number };
    }>(`(() => {
      const menu = document.querySelector('[role="menu"]');
      const detail = menu.querySelector('.matter-action-detail');
      const rows = [...menu.querySelectorAll('.matter-action')];
      const last = rows.at(-1);
      const m = menu.getBoundingClientRect();
      const r = last.getBoundingClientRect();
      const point = { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
      const hit = document.elementFromPoint(point.x, point.y)?.closest('.matter-action') === last;
      return {
        detailHeight: detail.getBoundingClientRect().height,
        visible: hit && r.top >= m.top - 1 && r.bottom <= m.bottom + 1 && menu.scrollHeight <= menu.clientHeight + 1,
        point,
      };
    })()`);
    await press(wrappedState.point, "left");
    const wrappedChosen = await run<string[]>("window.chosen.slice()");
    const wrapped = {
      detailHeight: wrappedState.detailHeight,
      visible: wrappedState.visible,
      chosen: wrappedChosen,
    };

    process.stdout.write(
      `MENU ${JSON.stringify({
        tabbed,
        entered,
        lastLit,
        wrapped,
        body,
        at,
        edge,
        afterEscape,
        rested,
        kept,
        crossedSettle,
        chosen,
        closed,
        away,
        lit,
        pressedAway,
        keyed,
        keyedFocus,
        back,
      })}\n`,
    );
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}
void main();
