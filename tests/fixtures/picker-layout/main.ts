import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** The agent picker at a phone's size under a finger: upright, opened on
 * Claude's long list and its efforts, then looking at Codex's list; on its
 * side, opened from a box at the page's foot. Where it is, what of each list
 * a finger can reach, its tabs' targets and what has the focus. */
async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 360,
    height: 780,
    useContentSize: true,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  try {
    await window.loadFile(file);
    page.debugger.attach("1.3");
    await page.debugger.sendCommand("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 5,
    });
    // A few hundred frames at most: past them, what shows says why.
    const until = (test: string) =>
      page.executeJavaScript(`new Promise((done, fail) => {
        let left = 300;
        const at = () => (${test}) ? done() : --left > 0 ? requestAnimationFrame(at) : fail(new Error("Not drawn: " + document.body.innerText.slice(0, 300)));
        at();
      })`);
    const frames = () =>
      page.executeJavaScript(
        "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))",
      );
    // What a finger sees of each row: its middle is the row itself, not
    // clipped by a scroll or covered.
    const read = () =>
      page.executeJavaScript(`(() => {
        const menu = document.querySelector('[role="dialog"][aria-label="Agent and model"]');
        const box = menu.getBoundingClientRect();
        const seen = (row) => {
          const r = row.getBoundingClientRect();
          const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return r.height > 0 && row.contains(at);
        };
        const group = (label) => {
          const rows = [...(menu.querySelector('[role="radiogroup"][aria-label="' + label + '"]')?.querySelectorAll('.conversation-picker-row') ?? [])];
          return { rows: rows.length, seen: rows.filter(seen).length };
        };
        // Each of the rail's tabs is 40 px across and high, whether or not
        // the rail has scrolled it into sight; one in sight answers a finger
        // 19 px from its middle each way.
        const rail = menu.querySelector('.conversation-picker-rail');
        const shownIn = rail.getBoundingClientRect();
        const all = [...menu.querySelectorAll('.conversation-picker-agent')];
        const tabs = all.every((tab) => {
          const r = tab.getBoundingClientRect();
          if (r.width < 39.5 || r.height < 39.5) return false;
          if (r.top < shownIn.top || r.bottom > shownIn.bottom) return true;
          const x = r.left + r.width / 2, y = r.top + r.height / 2;
          return [[-19, 0], [19, 0], [0, -19], [0, 19]].every(([dx, dy]) =>
            document.elementFromPoint(x + dx, y + dy)?.closest('.conversation-picker-agent') === tab);
        });
        const pane = menu.querySelector('.conversation-picker-pane');
        const foot = menu.querySelector('.conversation-picker-foot');
        const paneBox = pane?.getBoundingClientRect();
        const footBox = foot && !foot.hidden ? foot.getBoundingClientRect() : null;
        const plan = foot?.querySelector('button[aria-label="Permissions"]');
        const planBox = plan?.getBoundingClientRect();
        const planAt = planBox
          ? document.elementFromPoint(planBox.left + planBox.width / 2, planBox.top + planBox.height / 2)
          : null;
        const fastSwitch = menu.querySelector('[role="switch"]');
        const fastMode = Boolean(fastSwitch && fastSwitch.getBoundingClientRect().height > 0);
        const effortGroup = menu.querySelector('.conversation-picker-values[data-effort]');
        const effortShown = Boolean(effortGroup && effortGroup.getBoundingClientRect().height > 0);
        return {
          top: box.top, bottom: box.bottom, height: box.height,
          models: group('Model'), effort: group('Effort'), tabs, tabCount: all.length,
          focusMoved: menu.contains(document.activeElement),
          fastMode,
          effortShown,
          paneAboveFoot: !footBox || !paneBox || paneBox.bottom <= footBox.top + 0.5,
          planHit: !plan || (planBox.height > 0 && plan.contains(planAt)),
        };
      })()`);
    const open = async () => {
      await until(
        "matchMedia('(pointer: coarse)').matches && document.querySelector('button[aria-label=\"Agent and model\"]')",
      );
      await page.executeJavaScript(
        `document.querySelector('button[aria-label="Agent and model"]').click()`,
      );
      await until("document.querySelectorAll('.conversation-picker-row').length >= 2");
      // Read once it has opened: an opening menu takes no finger.
      await until(
        "getComputedStyle(document.querySelector('[role=\"dialog\"][aria-label=\"Agent and model\"]')).opacity === '1'",
      );
      await frames();
      return read();
    };
    const opened = await open();
    await page.executeJavaScript(
      `[...document.querySelectorAll('[role="radio"]')].find((b) => b.getAttribute('aria-label') === 'Codex').click()`,
    );
    await until(
      "[...document.querySelectorAll('.conversation-picker-row')].some((row) => row.textContent.includes('codex model'))",
    );
    await frames();
    const looking = await read();
    // Upright with keyboard up at 360px: nothing overprints Plan, and searching hides Effort and Fast mode.
    window.setContentSize(360, 360);
    await window.loadFile(file);
    const keyboard = await open();
    await page.executeJavaScript(`(() => {
      const input = document.querySelector('input[aria-label="Search models"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "claude");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await frames();
    const searched = await read();
    await page.executeJavaScript(`(() => {
      const input = document.querySelector('input[aria-label="Search models"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await frames();
    const cleared = await read();
    // On its side: 800 by 360, the box at the foot.
    window.setContentSize(800, 360);
    await window.loadFile(file);
    const side = await open();
    // Shorter still, a phone on its side under its system's bars: the
    // picker under 222 px, too short for its five tabs.
    window.setContentSize(800, 230);
    await window.loadFile(file);
    const short = await open();
    process.stdout.write(
      `PICKER ${JSON.stringify({
        upright: { height: 780, opened, looking },
        keyboard: { height: 360, opened: keyboard, searched, cleared },
        side: { height: 360, opened: side },
        short: { height: 230, opened: short },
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
