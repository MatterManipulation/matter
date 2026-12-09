((origin, files, apps, pairingPath, initialOnline) => {
  if (window !== window.top || location.origin !== origin) return;
  const pairing = location.pathname === pairingPath;
  if (!pairing && location.pathname !== "/") return;
  const channel = window.webkit.messageHandlers.matterPhone;

  async function call(op, fields) {
    const reply = await channel.postMessage({ op, ...fields });
    if (reply.failure) throw reply.failure;
    return reply.value;
  }

  async function opened(op, fields) {
    try { return (await call(op, fields)) === true; }
    catch { return false; }
  }

  function revealAfterPaint() {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      void call("firstPaint").catch(() => {});
    }));
  }

  const listeners = new Set();
  Object.defineProperty(window, "__matterPhoneUpdate", {
    value: (view) => { for (const listener of listeners) listener(view); },
  });

  if (pairing) {
    Object.defineProperty(window, "matterPairingScreen", {
      value: Object.freeze({
        async start(listener) {
          listeners.add(listener);
          const state = await call("welcome");
          if (state.keyboardPreview) setTimeout(() => call("previewReady"), 0);
          revealAfterPaint();
          return state;
        },
        scan: () => call("scan"),
        cancel: () => call("cancel"),
        close: () => call("close"),
        torch: () => call("torch"),
        pair: (link) => call("pair", { link }),
        refresh: () => call("refresh"),
        reset: () => call("reset"),
        forget: (computer) => call("forget", { computer }),
      }),
    });
    return;
  }

  let online = initialOnline;
  let receivedNetworkUpdate = false;
  const networkListeners = new Set();
  function updateNetwork(next, moved = false) {
    if (online === next && !moved) return;
    online = next;
    for (const listener of networkListeners) listener(online);
  }
  Object.defineProperty(window, "__matterPhoneNetwork", {
    value(next, moved) {
      receivedNetworkUpdate = true;
      updateNetwork(next, moved);
    },
  });
  // A path change during navigation can arrive before the new document exists.
  call("network").then((next) => {
    if (!receivedNetworkUpdate) updateNetwork(next);
  }, () => {});

  // The entry can fail to load, or its module evaluation can fail after loading.
  let startupFailed = false;
  function failStartup() {
    if (startupFailed || !document.querySelector("#root > .matter-startup")) return;
    startupFailed = true;
    void call("pageStartFailed").catch(() => {});
  }
  function watchEntry() {
    const entry = document.querySelector('script[type="module"][src]');
    if (!entry) return false;
    entry.addEventListener("error", failStartup, { once: true });
    // The module map gives import() the entry's evaluation result without running it again.
    entry.addEventListener("load", () => {
      if (document.querySelector("#root > .matter-startup")) void import(entry.src).catch(failStartup);
    }, { once: true });
    return true;
  }
  if (!watchEntry()) new MutationObserver((_, observer) => {
    if (watchEntry()) observer.disconnect();
  }).observe(document, { childList: true, subtree: true });

  let refreshing;
  function refreshPage() {
    refreshing ??= call("refreshPage").then(() => undefined).finally(() => { refreshing = undefined; });
    return refreshing;
  }

  const computers = Object.freeze({
    snapshot: () => call("snapshot"),
    refresh: refreshPage,
    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    pair: async () => { await call("pair"); },
    remove: async (computer) => { await call("remove", { computer }); },
    ticket: (computer) => call("ticket", { computer }),
  });
  Object.defineProperty(window, "matterDevice", {
    value: Object.freeze({
      kind: "phone", platform: "ios",
      served: Object.freeze({ files, apps }),
      computers,
      openExternal: (url) => opened("openExternal", { url }),
      network: Object.freeze({
        online: () => online,
        onChange(listener) {
          networkListeners.add(listener);
          return () => { networkListeners.delete(listener); };
        },
      }),
      haptic(kind) { void call("haptic", { kind }).catch(() => {}); },
      share: (what) => opened("share", { what }),
    }),
  });

  let previous;
  function paint() {
    const root = document.documentElement;
    if (!root) return;
    const mode = root.dataset.mode;
    if (mode !== "light" && mode !== "dark") return;
    const windowColor = getComputedStyle(root).getPropertyValue("--matter-window");
    if (!windowColor || previous === `${mode}|${windowColor}`) return;
    previous = `${mode}|${windowColor}`;
    // Resolve the theme's CSS color syntax into sRGB for UIKit.
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return;
    context.fillStyle = windowColor;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    if (a) void call("paint", { mode, rgb: (r << 16) | (g << 8) | b }).catch(() => {});
  }

  // Keep the served HTML bytes and policy intact. WebKit needs viewport-fit
  // on the viewport element for the page to receive the native safe area.
  function fitViewport() {
    const viewport = document.querySelector('meta[name="viewport"]');
    if (viewport && !viewport.content.includes("viewport-fit")) viewport.content += ", viewport-fit=cover";
  }
  const viewportObserver = new MutationObserver(() => {
    fitViewport();
    if (document.querySelector('meta[name="viewport"]')) viewportObserver.disconnect();
  });
  viewportObserver.observe(document, { childList: true, subtree: true });
  document.addEventListener("DOMContentLoaded", () => {
    fitViewport();
    viewportObserver.disconnect();
    new MutationObserver(paint).observe(document.documentElement, { attributeFilter: ["data-mode", "style"] });
    paint();
    revealAfterPaint();
  }, { once: true });
})
