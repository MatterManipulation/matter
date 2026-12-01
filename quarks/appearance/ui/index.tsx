import { defineUi } from "@matter/sdk/window";
import { Sky } from "./Sky.tsx";
import { SolarSystem } from "./SolarSystem.tsx";
import { Space } from "./Space.tsx";
import "./styles.css";

export default defineUi({ backgrounds: { space: Space, sky: Sky, "solar-system": SolarSystem } });
