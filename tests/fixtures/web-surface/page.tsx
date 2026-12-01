// Matter's page as the Electron test draws it with the real WebSurface: the
// person's own field beside a covered surface, as a quark's window shows one
// an agent drives. Bundled by web-surface-electron.test.ts.
import { createRoot } from "react-dom/client";
import { WebSurface } from "../../../src/sdk/web-surface.tsx";
import { HANDLE, Pages } from "./pages.tsx";

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <Pages windows={[]}>
      <input id="matter-field" aria-label="Matter's own field" />
      <div style={{ position: "absolute", left: 50, top: 40, width: 800, height: 600 }}>
        <WebSurface handle={HANDLE} label="Page" cover={{ label: "An agent is working here" }} />
      </div>
    </Pages>,
  );
