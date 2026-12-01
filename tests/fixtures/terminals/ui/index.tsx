import { defineUi, useLive } from "@matter/sdk/window";
import { terminalsService } from "../src/service.js";
import { views } from "./views.js";

function Terminal() {
  return <pre>{useLive(terminalsService.state).printed}</pre>;
}
export default defineUi({ views, components: { list: Terminal, terminal: Terminal } });
