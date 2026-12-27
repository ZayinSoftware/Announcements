import { defineModuleRuntime } from "@ekklesia/module-sdk";
import { MODULE_VERSION } from "../version.js";
import { registerRoutes } from "./routes.js";
import { createScreens } from "./signage.js";

const screens = createScreens();

export default defineModuleRuntime({
  database: { abi: 1 },
  id: "announcements",
  version: MODULE_VERSION,
  register({ http }) {
    registerRoutes(http, screens, () => new Date());
  },
  start(context) {
    screens.connect(context);
  },
  stop() {
    screens.disconnect();
  },
});
