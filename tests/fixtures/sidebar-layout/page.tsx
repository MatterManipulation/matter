import { useCallback, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { type WindowFrame, WindowFrameContext } from "../../../src/ui/frame.tsx";
import { SidebarLayout } from "../../../src/ui/sidebar.tsx";
import "../../../src/renderer/index.css";

/** A window's frame as Matter's gives a layout its sidebar: narrow, it is a
 * drawer that starts shut (`useFramePanel`, src/renderer/WindowFrame.tsx). */
function Framed({ children }: { children: React.ReactNode }) {
  const [narrowed, setNarrowed] = useState(0);
  const narrow = useCallback(() => {
    setNarrowed((holders) => holders + 1);
    return () => setNarrowed((holders) => holders - 1);
  }, []);
  const panel = useMemo(
    () => ({
      collapsed: false,
      width: undefined,
      resize: () => {},
      present: () => () => {},
      narrow,
      drawerOpen: false,
      close: () => {},
    }),
    [narrow],
  );
  const frame = useMemo(
    (): WindowFrame => ({
      active: true,
      inSight: true,
      command: () => () => {},
      sidebar: panel,
      endPanel: { ...panel, narrow: undefined },
      showActions: () => () => {},
      dialogs: null,
      showAsk: () => () => {},
    }),
    [panel],
  );
  void narrowed;
  return <WindowFrameContext.Provider value={frame}>{children}</WindowFrameContext.Provider>;
}

const root = createRoot(document.getElementById("root") as HTMLElement);
/** Opens a window with a sidebar, as Settings opens, at whatever width the page has. */
function open() {
  flushSync(() =>
    root.render(
      <Framed>
        <SidebarLayout sidebar={<nav>Sections</nav>}>
          <main>A page of settings</main>
        </SidebarLayout>
      </Framed>,
    ),
  );
}
Object.assign(window, { open });
