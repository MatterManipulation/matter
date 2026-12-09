const byId = (id) => document.getElementById(id);
const main = document.querySelector("main");
const form = byId("paste-form");
const input = form.querySelector("input");
const dialog = document.querySelector("dialog");
const bridge = window.matterPairingScreen;

const instructions =
  "On your computer, open Settings\u00a0→\u00a0Connections and press Pair\u00a0a\u00a0phone.";
const remoteAccess = "Settings\u00a0→\u00a0Connections on that\u00a0computer";
const failures = {
  COMPUTER_LINK_UNREADABLE: () =>
    `That isn't a pairing link. Copy the whole link from ${remoteAccess}.`,
  COMPUTER_LINK_REFUSED: () =>
    `That link no longer works, or the other computer refused this phone. Make a new link in ${remoteAccess}.`,
  COMPUTER_IS_THIS_ONE: () =>
    "That link is this phone's own. Make the link on the computer you want to add.",
  COMPUTER_LINK_OUTSIDE_NETWORK: () => "This link isn't for a computer in your Tailscale network.",
  COMPUTER_ALREADY_ADDED: (name = "The computer") => `${name} is already added.`,
  COMPUTER_UNREACHABLE: (name = "the computer") =>
    `Matter couldn't reach ${name}. Check that Matter is running there, with Remote access on, and both devices are on Tailscale.`,
  COMPUTER_ANSWERED_WRONG: (name = "The computer") =>
    `${name} didn't answer as Matter does. Look at Settings\u00a0→\u00a0Connections there, then try\u00a0again.`,
  COMPUTER_NOT_ADDED: () => "That computer isn't added here.",
  // Keep these with standingWords in src/contract/computers.ts.
  COMPUTER_UNPAIRED: (name = "The computer") =>
    `${name} no longer lets this phone in. Pair it again with a new code from its Settings → Connections.`,
  COMPUTER_NOT_THE_SAME: (name = "the computer") =>
    `Another computer answers where ${name} did. Remove it here, then pair it again with a new code from it.`,
  COMPUTERS_UNREADABLE: () => "This phone can't read the computers it reaches.",
  HOME_FILE_WRITE_FAILED: () =>
    "Matter couldn't save the change. Check this phone's storage and try again.",
  PHONE_PAGE_UNREADABLE: () =>
    "Matter couldn't load its page. Check for updates on the computer, then try\u00a0again.",
  PHONE_WEBVIEW_UNSUPPORTED: () => "Update the software on this phone, then open Matter again.",
  PHONE_CAMERA_PERMISSION_DENIED: () => "Allow camera access for Matter in your phone's Settings.",
  PHONE_CAMERA_UNAVAILABLE: () => "Matter couldn't open the camera.",
  PHONE_LINK_CANNOT_OPEN: () => "No app on this phone can open that link.",
  PHONE_DEBUG_REACH_UNREADABLE: () =>
    "Matter couldn't read the development address. Check the development address and reopen Matter.",
};

let current = { state: "pair" };
let beforePaste = null;

function render(view) {
  const previous = current;
  current = view;
  if (view.state === "pair" || view.state === "scanner") beforePaste = null;
  const { state, failure, mode } = view;
  const code = failure?.code;
  const scanning = state === "scanner";
  const reset = code === "COMPUTERS_UNREADABLE" || state === "resetFailed";
  const terminal = code === "PHONE_WEBVIEW_UNSUPPORTED" || code === "PHONE_DEBUG_REACH_UNREADABLE";
  const waiting = state === "waiting";
  const getting = state === "getting";
  const checking = state === "checking";
  const reaching = state === "reaching";
  const busy = state === "probing";
  const name = view.computer ?? failure?.computer ?? undefined;
  const root = document.documentElement;
  if (mode) root.dataset.mode = mode;
  else delete root.dataset.mode;
  root.toggleAttribute("data-scanner", scanning);
  main.hidden = scanning;
  main.querySelector("h1").hidden = waiting || getting || checking || reaching;
  byId("scanner").hidden = !scanning;
  byId("pair").hidden =
    state !== "pair" || reset || terminal || (Boolean(view.forget) && !view.pairAgain);
  form.hidden = state !== "paste";
  byId("waiting").hidden = !waiting && !reaching;
  byId("digits").hidden = !waiting;
  byId("getting").hidden = !getting;
  byId("scan").hidden = Boolean(view.retry);
  byId("retry").hidden = !view.retry;
  byId("forget").hidden = !view.forget;
  byId("reset").hidden = !reset;
  const pasteBack = state === "paste" && view.pasteBack;
  byId("close").textContent = pasteBack ? "Back" : "Back to Matter";
  byId("close").hidden =
    !pasteBack && (!view.returnToPage || (state !== "pair" && state !== "paste"));
  byId("torch").hidden = !view.torch;
  byId("torch").setAttribute("aria-pressed", String(Boolean(view.torchOn)));
  byId("digits").textContent = view.code ?? "";
  if (getting) {
    const progress = byId("getting");
    if (view.progress == null) progress.removeAttribute("value");
    else progress.value = view.progress;
  }
  if (view.link != null && view.link !== previous.link) input.value = view.link;
  input.toggleAttribute(
    "data-invalid",
    code === "COMPUTER_LINK_UNREADABLE" || code === "COMPUTER_LINK_OUTSIDE_NETWORK",
  );
  input.setAttribute("aria-invalid", String(input.hasAttribute("data-invalid")));

  // As in WaitingLine, Matter's dots take the place of an ellipsis.
  byId("working").hidden = !(waiting || busy || checking || reaching);
  byId("said").textContent = waiting
    ? "Check that the computer shows this code, then allow this phone there."
    : getting
      ? view.computer
        ? `Getting Matter from ${view.computer}…`
        : "Getting Matter…"
      : checking
        ? "Starting Matter"
        : reaching
          ? "Reaching the computer"
          : busy
            ? "Looking for your computers"
            : failure
              ? (failures[code] ?? (() => "Something went wrong. Try again."))(name)
              : instructions;
}

function paste() {
  beforePaste = current.state === "pair" ? current : null;
  render({
    state: "paste",
    mode: current.mode,
    returnToPage: current.returnToPage,
    pasteBack: current.pasteBack,
  });
  input.focus();
}

byId("scan").onclick = () => bridge.scan();
byId("paste").onclick = paste;
byId("close").onclick = () => {
  if (current.state === "paste" && current.pasteBack) window.matterPairingBack();
  else bridge.close();
};
byId("cancel-scan").onclick = () => bridge.cancel();
byId("cancel-wait").onclick = () => bridge.cancel();
byId("torch").onclick = () => bridge.torch();
byId("retry").onclick = () => bridge.refresh();
byId("forget").onclick = () => bridge.forget(current.forget);
byId("reset").onclick = () => dialog.showModal();
byId("keep").onclick = () => dialog.close();
byId("confirm").onclick = () => {
  dialog.close();
  bridge.reset();
};

form.addEventListener("submit", (event) => {
  event.preventDefault();
  bridge.pair(input.value);
});

window.matterPairingBack = () => {
  if (dialog.open) {
    dialog.close();
    return true;
  }
  if (current.state !== "paste") return false;
  const restored = beforePaste;
  beforePaste = null;
  render(
    restored
      ? {
          ...restored,
          mode: current.mode,
          returnToPage: current.returnToPage,
          pasteBack: current.pasteBack,
        }
      : {
          state: "pair",
          mode: current.mode,
          returnToPage: current.returnToPage,
          pasteBack: current.pasteBack,
        },
  );
  byId("paste").focus();
  return true;
};

if (bridge) bridge.start(render).then(render);
else render({ state: "pair", failure: { code: "PHONE_WEBVIEW_UNSUPPORTED" } });
