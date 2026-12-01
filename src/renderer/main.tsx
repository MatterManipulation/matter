// First, before any other module of the page or a quark runs: the standard
// function a web view at Matter's floor may lack.
import "./standard-gaps.ts";
import { belowFloor } from "./floor.ts";
import { endWith, startRenderer } from "./startup.ts";

const root = document.getElementById("root");
if (!root) throw new Error("Matter root element is missing");
/** What reads the bridges and draws Matter: one chunk, however the page starts. */
const app = () => import("./app-start.tsx");
// Below the floor, one plain screen says what to update, in place of a broken page.
const tooOld = belowFloor(navigator.userAgent);
// In a phone app's web view the page has no computer of its own: it opens no
// socket and waits for no first frame, and draws at once from the phone's
// device (`drawOnPhone`), each computer joining as it answers. This first
// chunk only asks whether the bridge is there, and stays free of Effect.
const phone = window.matterDevice;
if (tooOld) endWith(root, tooOld);
else if (phone) void app().then(({ drawOnPhone }) => drawOnPhone(root, phone));
else
  void startRenderer(root, window.matterStart, __MATTER_BUILD__, async (opened, start) => {
    // The app loads while the page connects; it reads the bridge only as it draws.
    const loading = app();
    const { connect } = await import("./connect.ts");
    await connect(opened, start);
    await (await loading).drawMatter(root);
  });
