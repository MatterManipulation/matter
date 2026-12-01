import { defineUi } from "@matter/sdk/window";
import { views } from "./views.js";

export default defineUi({ views, components: { runs: () => null, ran: () => null } });
