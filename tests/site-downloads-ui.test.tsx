// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PIXEL = "Mozilla/5.0 (Linux; Android 15; Pixel 9) Mobile Safari/537.36";

/** The page's download parts on a phone, the bucket holding `uploaded`. The
 * module is fresh each time: it asks the bucket once per page. */
async function page(uploaded: string[]) {
  vi.resetModules();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(PIXEL);
  vi.stubGlobal("fetch", async () => Response.json(uploaded));
  const { Builds, HeroDownload } = await import("../site/src/components/Downloads.tsx");
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <>
        <HeroDownload />
        <Builds />
      </>,
    );
  });
  return { host, unmount: () => act(() => root.unmount()) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const links = (host: HTMLElement) =>
  [...host.querySelectorAll("a")].map(
    (link) => `${link.textContent} → ${link.getAttribute("href")}`,
  );

test("a phone gets no Android download while the bucket holds no APK, and both phone apps are coming", async () => {
  const { host, unmount } = await page(["darwin-arm64"]);
  expect(host.textContent).toContain("Android and iPhone apps are coming soon.");
  expect(links(host)).toContain("Download Matter → #get");
  expect(links(host).some((link) => link.includes("/download/android"))).toBe(false);
  await unmount();
});

test("where the APK is offered, the page says the app opens the Matter on a computer and needs it and Tailscale", async () => {
  const { host, unmount } = await page(["darwin-arm64", "android"]);
  expect(links(host)).toContain("Download for Android → /download/android");
  expect(links(host)).toContain("Download APK → /download/android");
  expect(host.querySelector(".hero-builds")?.textContent).toBe(
    "Opens the Matter on your computer · Needs Tailscale · Other systems and chips",
  );
  const card = [...host.querySelectorAll("li")].find(
    (item) => item.querySelector("h3")?.textContent === "Android",
  );
  expect(card?.textContent).toContain(
    "Opens the Matter on your computer. It needs that Matter, and Tailscale on the computer and the phone.",
  );
  expect(host.textContent).toContain("The iPhone app is coming soon.");
  expect(host.textContent).not.toContain("Android and iPhone apps are coming soon.");
  await unmount();
});
