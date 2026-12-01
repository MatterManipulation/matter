import { useState } from "react";
import { createRoot } from "react-dom/client";
import { SettingsTabs } from "../../../src/renderer/SettingsTabs.tsx";
import { SettingsPane } from "../../../src/renderer/settings/Setting.tsx";
import { SettingsComputerButton } from "../../../src/renderer/settings/SettingsComputer.tsx";
import { SettingRow, SettingsCard } from "../../../src/ui/settings.tsx";
import "../../../src/renderer/index.css";

function Page() {
  const [current, setCurrent] = useState("Overview");
  return (
    <main className="proof-columns">
      <SettingsPane heading="Terminal">
        <SettingsTabs
          label="Terminal pages"
          tabs={["Overview", "Settings", "Allowed actions", "Tools", "Log"].map((label) => ({
            id: label,
            label,
          }))}
          current={current}
          onTab={setCurrent}
        />
        <SettingsCard title="Always available">
          <SettingRow name="List terminals" />
          <SettingRow name="Create a terminal" description="Can make changes" />
        </SettingsCard>
        {current === "Settings" && (
          <SettingsCard title="More tools">
            {Array.from({ length: 20 }, (_, at) => `Another tool ${at}`).map((name) => (
              <SettingRow key={name} name={name} />
            ))}
          </SettingsCard>
        )}
      </SettingsPane>
      <aside>
        <button type="button" onClick={() => setCurrent("Log")}>
          Open Log
        </button>
      </aside>
      <aside />
      {/* A page of another computer's, in a pane as narrow as a phone: its
          title and a long computer's name in one head. */}
      <div
        className="narrow-pane"
        style={{ position: "fixed", left: 0, top: 400, width: 360, display: "flex" }}
      >
        <SettingsPane
          heading="Agent"
          computer={<SettingsComputerButton name="studio in the back room by the window" />}
        >
          <p>Its engines.</p>
        </SettingsPane>
      </div>
    </main>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("No root");
createRoot(root).render(<Page />);
