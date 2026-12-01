import { defineUi } from "@matter/sdk/window";
import { views } from "./views.js";
export default defineUi({
  views,
  components: { documents: () => null, document: () => null },
  settingsPages: { connection: () => null },
});
