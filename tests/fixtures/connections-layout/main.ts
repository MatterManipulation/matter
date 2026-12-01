import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

/** Settings → Connections in each pane, the refused ones' switches pressed:
 * where This computer's switch sits, whether its address or command shows
 * whole, its card's height; each computer's name, Connect and "…"; each
 * phone's row and line; then a phone's Remove at rest, under the pointer and with the
 * keyboard on it. */
async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 980,
    height: 720,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = window.webContents;
  try {
    await window.loadFile(file);
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    // Each pane's reach and lists are answered as it mounts: wait for every
    // reach switch to take a press (a step's shows its actions instead) and
    // every computer and phone, press the refused panes', then wait for
    // their refusals.
    await page.executeJavaScript(`new Promise((done) => {
      const panes = [...document.querySelectorAll('[data-pane]')];
      const ready = (pane) =>
        (pane.dataset.pane.startsWith('https')
          ? pane.querySelector('.devices-set-up')
          : pane.querySelector('.connections-this [role="switch"]:not(:disabled)')) &&
        pane.querySelectorAll('.connections-computers [role="group"]').length === 5 &&
        pane.querySelectorAll('.connections-phones fieldset').length === 5;
      const at = () => panes.every(ready) ? done() : requestAnimationFrame(at);
      at();
    })`);
    await page.executeJavaScript(
      `document.querySelectorAll('[data-press] .connections-this [role="switch"]').forEach((each) => each.click())`,
    );
    await page.executeJavaScript(`new Promise((done) => {
      const pressed = document.querySelectorAll('[data-press]').length;
      const at = () => document.querySelectorAll('[data-press] .connections-this .matter-problem').length === pressed ? done() : requestAnimationFrame(at);
      at();
    })`);
    await frame();
    const panes =
      await page.executeJavaScript(`[...document.querySelectorAll('[data-pane]')].map((pane) => {
      // At the row's end, beside its words: past them, across their lines,
      // its right edge near the row's.
      const atEnd = (row, control, words) => {
        const box = row.getBoundingClientRect();
        return control.left >= words.right - 0.5 && control.top < words.bottom && control.bottom > words.top && box.right - control.right < 16;
      };
      const reach = [...pane.querySelectorAll('.connections-this .matter-setting')].at(-1);
      const card = pane.querySelector('.connections-this .matter-settings-rows').getBoundingClientRect();
      const label = reach.querySelector('.matter-setting-label').getBoundingClientRect();
      const toggle = reach.querySelector('[role="switch"]')?.getBoundingClientRect();
      const line = reach.querySelector('.matter-setting-description');
      const texts = [...pane.querySelectorAll('.devices-copyable')];
      // What can be pressed under a step: inside the card, under the row's
      // words, each action whole on its line.
      const setUp = pane.querySelector('.devices-set-up');
      const actions = setUp && [...setUp.querySelectorAll('button')].map((button) => button.getBoundingClientRect());
      // Each computer: one row, its name on one line, cut with an ellipsis
      // where it doesn't fit, never under its Connect; its Connect and "…"
      // side by side at the row's end beside its words, every card's "…" in
      // one line.
      const computers = [...pane.querySelectorAll('.connections-computers [role="group"]')].map((group) => {
        const [first, ...rest] = [...group.querySelectorAll('fieldset')];
        const name = first.querySelector('.connections-name');
        const range = document.createRange();
        range.selectNodeContents(name);
        const tops = new Set([...range.getClientRects()].map((box) => Math.round(box.top)));
        const words = first.querySelector('.matter-setting-label').getBoundingClientRect();
        const more = first.querySelector('[aria-label^="More for"]').getBoundingClientRect();
        const note = first.querySelector('.matter-setting-note');
        const startOf = (line) => line.getBoundingClientRect().left + parseFloat(getComputedStyle(line).paddingInlineStart);
        const connect = first.querySelector('[aria-label^="Connect "], [aria-label^="Disconnect "]').getBoundingClientRect();
        return {
          name: group.getAttribute('aria-label'),
          rows: 1 + rest.length,
          oneLine: tops.size === 1,
          cut: name.scrollWidth > name.clientWidth,
          nameBeforeConnect: name.getBoundingClientRect().right <= connect.left,
          moreAtEnd: atEnd(first, more, words),
          connectBesideMore: connect.right <= more.left && connect.top < more.bottom && connect.bottom > more.top,
          more: more.right,
          // That it can open this computer: one line, under its own, at its start.
          opens: note && {
            lines: Math.round(note.getBoundingClientRect().height / parseFloat(getComputedStyle(note).lineHeight)),
            under: note.getBoundingClientRect().top >= words.bottom,
            aligned: Math.abs(startOf(note) - startOf(first.querySelector('.matter-setting-description'))) < 1,
          },
        };
      });
      const computersCard = pane.querySelector('.connections-computers .matter-settings-rows');
      const lead = pane.querySelector('.connections-lead');
      const leadGap = computersCard && lead
        ? Math.round(
            lead.getBoundingClientRect().top +
              parseFloat(getComputedStyle(lead).paddingTop) -
              computersCard.getBoundingClientRect().top,
          )
        : 0;
      const rows = [...pane.querySelectorAll('.connections-phones fieldset')].map((row) => {
        const name = row.querySelector('.matter-setting-label').getBoundingClientRect();
        const revoke = row.querySelector('button[aria-label^="Remove"]').getBoundingClientRect();
        return atEnd(row, revoke, name);
      });
      // Each phone's quiet line: one line, its state whole, and its address
      // shown beside it or not at all, never cut.
      const devices = [...pane.querySelectorAll('.connections-phones .devices-line')].map((line) => {
        const box = line.getBoundingClientRect();
        const state = line.querySelector('.devices-line-state');
        const from = line.querySelector('.devices-line-from');
        const at = from?.getBoundingClientRect();
        return {
          one: box.height < 1.5 * parseFloat(getComputedStyle(line).lineHeight || '17'),
          stateWhole: state.scrollWidth <= state.clientWidth,
          from: from ? (at.width === 0 || at.top >= box.bottom ? 'hidden' : at.right <= box.right + 0.5 ? 'shown' : 'cut') : 'none',
        };
      });
      return {
        name: pane.dataset.pane,
        width: pane.getBoundingClientRect().width,
        switchAtEnd: toggle !== undefined && toggle.left >= label.right && reach.getBoundingClientRect().right - toggle.right < 16 && toggle.top >= label.top && toggle.bottom <= label.bottom,
        whole: texts.map((text) => text.textContent).join('') === pane.dataset.text,
        overflows: [...pane.querySelectorAll('.matter-settings-rows')].some((rows) => rows.scrollWidth > rows.clientWidth),
        copyInside: [...pane.querySelectorAll('.devices-copy-button')].every((button) => button.getBoundingClientRect().right <= card.right),
        height: Math.round(pane.querySelector('.connections-this .matter-settings-card').getBoundingClientRect().height),
        // A command's words each on one line, none broken at a hyphen or a
        // dot, but one wider than the line, which fills it.
        wordsWhole: [...pane.querySelectorAll('.devices-command .devices-copyable-word')].every((word) => {
          const box = word.getBoundingClientRect();
          const line = word.closest('.devices-command').getBoundingClientRect();
          return box.height < 1.5 * parseFloat(getComputedStyle(word).lineHeight) || box.width >= line.width - 1;
        }),
        lines: Math.round(line.getBoundingClientRect().height / parseFloat(getComputedStyle(line).lineHeight)),
        computers,
        leadGap,
        rows,
        devices,
        setUp: setUp && {
          under: actions.every((box) => box.top >= label.bottom),
          inside: actions.every((box) => box.left >= card.left && box.right <= card.right),
          // A label broken over two lines would stand taller than the other.
          whole: actions.length === 2 && Math.abs(actions[0].height - actions[1].height) < 1,
        },
      };
    })`);
    const revoke = `document.querySelector('.connections-revoke')`;
    const look = `{ const style = getComputedStyle(${revoke}); ({ border: style.borderTopColor, color: style.color }) }`;
    const rest = await page.executeJavaScript(look);
    const danger = await page.executeJavaScript(`{
      const probe = document.createElement('span');
      probe.style.color = 'var(--matter-danger)';
      document.body.append(probe);
      const color = getComputedStyle(probe).color;
      probe.remove();
      color;
    }`);
    // Brought into the window, so the pointer can reach it.
    const point = await page.executeJavaScript(`{
      ${revoke}.scrollIntoView({ block: 'center' });
      const rect = ${revoke}.getBoundingClientRect();
      ({ x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) });
    }`);
    await frame();
    page.sendInputEvent({ type: "mouseMove", ...point });
    await frame();
    await frame();
    const pointed = await page.executeJavaScript(look);
    page.sendInputEvent({ type: "mouseMove", x: 1, y: 1 });
    await page.executeJavaScript(`${revoke}.focus({ focusVisible: true })`);
    await frame();
    const focused = await page.executeJavaScript(look);
    process.stdout.write(
      `CONNECTIONS ${JSON.stringify({ panes, rest, pointed, focused, danger })}\n`,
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
