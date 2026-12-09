((served, pairingScreen, initiallyOnline, initialInsets) => {
  if (window !== window.top || (!pairingScreen && location.pathname !== "/")) return;

  let next = 0;
  const pending = new Map();
  const listeners = new Set();
  const welcomeListeners = new Set();
  const networkListeners = new Set();
  let online = initiallyOnline;
  let receivedNetworkUpdate = false;
  let insets = initialInsets;
  let receivedInsetsUpdate = false;
  function applyInsets(value) {
    insets = value;
    const root = document.documentElement;
    if (!root) return;
    if (!value) {
      root.style.removeProperty("--matter-inset-top");
      root.style.removeProperty("--matter-inset-right");
      root.style.removeProperty("--matter-inset-bottom");
      root.style.removeProperty("--matter-inset-left");
      return;
    }
    root.style.setProperty("--matter-inset-top", `${value.top}px`);
    root.style.setProperty("--matter-inset-right", `${value.right}px`);
    root.style.setProperty("--matter-inset-bottom", `${value.bottom}px`);
    root.style.setProperty("--matter-inset-left", `${value.left}px`);
  }
  if (document.documentElement) applyInsets(insets);
  else new MutationObserver((_, observer) => {
    if (!document.documentElement) return;
    observer.disconnect();
    applyInsets(insets);
  }).observe(document, { childList: true });
  function networkChanged(value, moved = false) {
    if (online === value && !moved) return;
    online = value;
    for (const listen of networkListeners) listen(online);
  }
  MatterPort.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if ("change" in message) {
      for (const listen of listeners) listen(message.change);
    } else if ("welcome" in message) {
      for (const listen of welcomeListeners) listen(message.welcome);
    } else if ("insets" in message) {
      receivedInsetsUpdate = true;
      applyInsets(message.insets);
    } else if ("online" in message) {
      receivedNetworkUpdate = true;
      networkChanged(message.online, message.moved === true);
    } else {
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if ("failure" in message) request.reject(message.failure);
      else request.resolve(message.value);
    }
  };

  function call(op, fields) {
    const id = ++next;
    return new Promise((resolve, reject) => {
      const message = JSON.stringify({ id, op, ...fields });
      pending.set(id, { resolve, reject });
      try {
        MatterPort.postMessage(message);
      } catch (error) {
        pending.delete(id);
        reject(error);
      }
    });
  }

  if (pairingScreen) {
    Object.defineProperty(window, "matterPairingScreen", {
      value: Object.freeze({
        start(listener) {
          welcomeListeners.add(listener);
          return call("welcome");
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

  window.addEventListener("pagehide", () => {
    for (const request of pending.values()) request.reject({ code: "PHONE_REQUEST_CANCELLED" });
    pending.clear();
  }, { once: true });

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
      if (listeners.size === 1) call("observe");
      return () => { listeners.delete(listener); };
    },
    pair: () => call("pair").then(() => undefined),
    remove: (computer) => call("remove", { computer }).then(() => undefined),
    ticket: (computer) => call("ticket", { computer }),
  });
  const network = Object.freeze({
    online: () => online,
    onChange(listener) {
      networkListeners.add(listener);
      return () => { networkListeners.delete(listener); };
    },
  });
  document.addEventListener("DOMContentLoaded", () => {
    call("insets").then((value) => {
      if (!receivedInsetsUpdate) applyInsets(value);
    }, () => {});
    call("network").then((value) => {
      if (!receivedNetworkUpdate) networkChanged(value);
    }, () => {});
  }, { once: true });
  Object.defineProperty(window, "matterDevice", {
    value: Object.freeze({
      kind: "phone", platform: "android", served: Object.freeze(served), computers, network,
      haptic: (kind) => { call("haptic", { kind }).catch(() => {}); },
      share: (what) => call("share", { what }).catch(() => false),
      openExternal: (url) => call("openExternal", { url }).catch(() => false),
    }),
  });

  function followAppearance() {
    const root = document.documentElement;
    let lastBackground;
    let lastMode;
    new MutationObserver(() => {
      const mode = root.dataset.mode;
      if (mode !== "light" && mode !== "dark") return;
      const background = root.style.getPropertyValue("--matter-window");
      if (!background || (background === lastBackground && mode === lastMode)) return;
      lastBackground = background;
      lastMode = mode;
      call("paint", { background, light: mode === "light" });
    }).observe(root, { attributeFilter: ["data-mode", "style"] });
  }
  if (document.documentElement) followAppearance();
  else new MutationObserver((_, observer) => {
    if (!document.documentElement) return;
    observer.disconnect();
    followAppearance();
  }).observe(document, { childList: true });
})
