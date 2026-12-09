import { dirname, join } from "node:path";
import { app, BrowserWindow } from "electron";

interface Measure {
  width: number;
  scenario: string;
  docOverflow: number;
  contentOverflow: number;
  contentHeight: number;
  clippedButtons: string[];
  clippedCards: number;
}

async function main() {
  const file = process.argv.at(-1) ?? "";
  app.setPath("userData", join(dirname(file), "profile"));
  await app.whenReady();
  const win = new BrowserWindow({
    width: 390,
    height: 844,
    useContentSize: true,
    show: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  const page = win.webContents;
  const wait = () =>
    page.executeJavaScript(
      "new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 60))))",
    );

  const measure = async (width: number, scenario: string): Promise<Measure> =>
    page.executeJavaScript(`(() => {
      const vw = document.documentElement.clientWidth;
      const content = document.querySelector('.settings-content');
      const docOverflow = Math.max(0, document.documentElement.scrollWidth - vw);
      const contentOverflow = content ? Math.max(0, content.scrollWidth - content.clientWidth) : 0;
      const contentHeight = content ? Math.round(content.scrollHeight) : 0;
      const clippedButtons = [...document.querySelectorAll('button, input')].filter((el) => {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return false;
        return rect.right > vw + 1 || rect.left < -1;
      }).map((el) => el.textContent?.trim() || el.getAttribute('aria-label') || el.tagName);
      const clippedCards = [...document.querySelectorAll('.matter-settings-card')].filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.right > vw + 1 || rect.left < -1;
      }).length;
      return { width: ${width}, scenario: ${JSON.stringify(scenario)}, docOverflow, contentOverflow, contentHeight, clippedButtons, clippedCards };
    })()`);

  try {
    await win.loadFile(file);
    await wait();
    const results: Measure[] = [];

    for (const [width, height] of [
      [390, 844],
      [320, 640],
    ] as const) {
      win.setContentSize(width, height);
      await wait();

      // Default scenario (up to date + commands on PATH)
      await page.executeJavaScript(`window.setScenario("default")`);
      await wait();
      results.push(await measure(width, "default"));

      // Failed check + not on PATH + shadowed + privacy disclosure expanded
      await page.executeJavaScript(`window.setScenario("failed")`);
      await wait();
      await page.executeJavaScript(`document.querySelector('.about-disclosure-toggle')?.click()`);
      await wait();
      results.push(await measure(width, "failed-expanded"));

      // Licence viewer searching and open on a long package name
      await page.executeJavaScript(`window.setScenario("licences")`);
      await wait();
      await page.executeJavaScript(
        `[...document.querySelectorAll('button')].find((b) => b.textContent?.includes('Open-source licences'))?.click()`,
      );
      await wait();
      await page.executeJavaScript(`(() => {
        const input = document.querySelector('input[type="search"]');
        if (input instanceof HTMLInputElement) {
          const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
          setter?.call(input, 'long');
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      })()`);
      await wait();
      await page.executeJavaScript(
        `[...document.querySelectorAll('button.about-licence-trigger')].find((b) => b.textContent?.includes('very-long-package-name'))?.click()`,
      );
      await wait();
      results.push(await measure(width, "licences"));
    }

    process.stdout.write(`ABOUT_LAYOUT ${JSON.stringify(results)}\n`);
  } catch (error) {
    process.stderr.write(String(error));
    process.exitCode = 1;
  } finally {
    win.destroy();
    app.exit(typeof process.exitCode === "number" ? process.exitCode : 0);
  }
}

void main();
