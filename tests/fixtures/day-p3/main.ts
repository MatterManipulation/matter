import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

async function main() {
  app.setPath("userData", join(dirname(process.argv.at(-1) ?? ""), "profile"));
  await app.whenReady();
  const window = new BrowserWindow({
    width: 1200,
    height: 900,
    show: true,
    webPreferences: { sandbox: true },
  });
  try {
    await window.loadFile(process.argv.at(-1) ?? "");
    const page = window.webContents;
    page.on("console-message", (event) => process.stderr.write(`${event.message}\n`));
    const frame = () => page.executeJavaScript("new Promise(requestAnimationFrame)");
    await page.insertCSS("* { animation: none !important; transition: none !important; }");
    const shot = async (name: string) => {
      if (process.env.DAY_P3_SHOTS)
        await writeFile(
          join(process.env.DAY_P3_SHOTS, `${name}.png`),
          (await page.capturePage()).toPNG(),
        );
    };
    const press = (point: { x: number; y: number }) => {
      page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
      page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
    };
    const results: unknown[] = [];
    for (const [theme, mode] of [
      ["tokyo-night", "dark"],
      ["catppuccin-latte", "light"],
    ]) {
      await page.executeJavaScript(`window.dayP3.agent(${JSON.stringify(theme)})`);
      await page.executeJavaScript("document.fonts.ready.then(() => true)");
      await frame();
      await frame();
      const positions = [];
      for (const phase of ["installing", "connecting", "ready"]) {
        await page.executeJavaScript(`window.dayP3.report(${JSON.stringify(phase)})`);
        await frame();
        await frame();
        positions.push(
          await page.executeJavaScript(`{
        const button = [...document.querySelectorAll('button')].find(b => b.textContent === 'Next');
        if (!button) throw new Error('No Next'); const r = button.getBoundingClientRect();
        ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), height: document.querySelector('.onboarding-card').getBoundingClientRect().height });
      }`),
        );
        if (phase === "installing" || phase === "ready")
          await shot(`${process.env.DAY_P3_PHASE}-${mode}-agent-${phase}`);
      }
      const point = positions[0];
      const stillNext = await page.executeJavaScript(
        `document.elementFromPoint(${point.x},${point.y})?.closest('button')?.textContent === 'Next'`,
      );
      press(point);
      await frame();
      await frame();
      const advanced = await page.executeJavaScript(
        "document.querySelector('.onboarding-title')?.textContent === 'About you'",
      );
      await page.executeJavaScript(`window.dayP3.approval(${JSON.stringify(theme)})`);
      await frame();
      await frame();
      await shot(`${process.env.DAY_P3_PHASE}-${mode}-command`);
      const heading = await page.executeJavaScript(
        "document.querySelector('.waiting-card .conversation-pending-title')?.textContent",
      );
      const later = await page.executeJavaScript(`{
      const b = [...document.querySelectorAll('button')].find(b => b.textContent === 'Later'), r = b.getBoundingClientRect();
      ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) });
    }`);
      const putAway = page.executeJavaScript(`new Promise(resolve => {
      const done = () => { if (document.querySelector('output')?.textContent === 'Card put away') { observer.disconnect(); resolve(true); } };
      const observer = new MutationObserver(done); observer.observe(document.body, {childList:true,subtree:true}); done();
    })`);
      press(later);
      results.push({
        mode,
        positions,
        stillNext,
        advanced,
        heading,
        putAway: await putAway,
      });
    }
    if (process.env.DAY_P3_SHOTS)
      await writeFile(
        join(process.env.DAY_P3_SHOTS, `${process.env.DAY_P3_PHASE}-geometry.json`),
        JSON.stringify(results),
      );
    await new Promise<void>((resolve, reject) =>
      process.stdout.write(`DAY ${JSON.stringify(results)}\n`, (error) =>
        error ? reject(error) : resolve(),
      ),
    );
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    window.destroy();
    app.exit(process.exitCode ? 1 : 0);
  }
}
void main();
