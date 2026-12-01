// Fixture only: one stationary guest, sibling windows and their z bands.
// Real floating-window.css + glass.css are loaded by main.ts, without the SDK's placement engine.
const root = document.getElementById("root");
if (!root) throw new Error("No fixture root");
const style = document.createElement("style");
style.textContent = `
  :root {
    --matter-window: #202428; --matter-text: #eee; --matter-text-strong: #fff;
    --matter-shadow-color: #000; --matter-glass-density: 60%;
    --matter-glass-blur: 12px; --matter-glass-saturation: 1; --matter-glass-brightness: 1;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: #101820; }
  .matter-workspace { position: fixed; inset: 0; }
  .floating-window { transition: none; }
  #a { left: 40px; top: 60px; width: 500px; height: 400px; z-index: 100; }
  #b { left: 300px; top: 220px; width: 400px; height: 320px; z-index: 103; }
  .slot { position: absolute; left: 20px; top: 40px; right: 30px; bottom: 30px; }
  .window-over { position: absolute; pointer-events: none; }
  #over-a { left: 40px; top: 60px; width: 500px; height: 400px; z-index: 102; }
  #over-b { left: 300px; top: 220px; width: 400px; height: 320px; z-index: 105; }
  #over-button { position: absolute; left: 40px; top: 80px; width: 110px; height: 42px;
    border: 0; background: #ff00ff; color: #000; pointer-events: auto; }
  #page-frame { position: absolute; display: flex; overflow: hidden; border-radius: 8px; }
  #page-frame webview { flex: 1; width: 100%; height: 100%; }
`;
document.head.append(style);
root.innerHTML = `<div class="matter-workspace">
  <div id="a" class="floating-window" role="dialog" aria-label="A"><div class="slot"></div></div>
  <div id="b" class="floating-window" role="dialog" aria-label="B"><div class="slot"></div></div>
  <div id="pages"><div id="page-frame"><webview></webview></div></div>
  <div id="over-a" class="window-over"><button id="over-button" type="button">Over A</button></div>
  <div id="over-b" class="window-over"></div>
</div>`;
const frame = document.getElementById("page-frame");
const guest = document.querySelector("webview");
if (!frame || !guest) throw new Error("No fixture guest");
const place = (owner: "a" | "b") => {
  const window = document.getElementById(owner);
  const slot = window?.querySelector(".slot");
  if (!window || !slot) throw new Error(`No slot ${owner}`);
  const rect = slot.getBoundingClientRect();
  Object.assign(frame.style, {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    zIndex: String(Number(window.style.zIndex || getComputedStyle(window).zIndex) + 1),
  });
};
place("a");
guest.setAttribute("partition", `matter-web:${(window as unknown as { HANDLE: string }).HANDLE}`);
guest.setAttribute("src", "about:blank");
const presses: string[] = [];
document.addEventListener(
  "mousedown",
  (event) => {
    const target = event.target as Element;
    presses.push(target.closest("#b") ? "b" : target.closest("#over-button") ? "over" : "host");
  },
  true,
);
const ended: string[] = [];
for (const name of ["destroyed", "close", "render-process-gone"])
  guest.addEventListener(name, () => ended.push(name));
Object.assign(window, { fixture: { frame, guest, place, presses, ended } });
