import type { LoopbackHost } from "@matter/ui/host";
import { useState } from "react";
import type { DesktopBridge } from "../sdk/desktop.ts";
import type { Device } from "./bridges.ts";
import { webPages } from "./web-pages-engine.ts";

/**
 * What only the app's own window hosts, through its own computer's desktop:
 * the web pages agents show (`webPages`) and the views of another computer's
 * `localhost` (`LoopbackHost`). Neither changes for the page's life; a page
 * with no computer of its own, or outside the app, has neither.
 */
export function useDesktopHosts(device: Device, own: DesktopBridge | undefined) {
  // Web pages show only in the app's own window, drawn by its computer's desktop.
  const [pages] = useState(() => (device.inApp && own ? webPages(own.web) : null));
  // Views of another computer's `localhost` are drawn by this computer's
  // desktop alone, as web pages are, and its server carries them, and the
  // ports of other computers a window reaches from here.
  const [loopback] = useState<LoopbackHost | null>(() =>
    pages && own
      ? {
          show: (computer) => own.loopback.show(computer),
          check: (computer, url) => own.loopback.check(computer, url),
          hide: (computer) => void own.loopback.hide(computer).catch(() => undefined),
          forward: async (computer, installation, port, ended) => {
            const forward = await own.loopback.forward(computer, installation, port);
            // It rejects as it ends by itself, and as this page's connection does.
            own.loopback.forwardEnds(forward.id).catch(ended);
            return {
              port: forward.port,
              end: () => void own.loopback.unforward(forward.id).catch(() => undefined),
            };
          },
        }
      : null,
  );
  return { pages, loopback };
}
