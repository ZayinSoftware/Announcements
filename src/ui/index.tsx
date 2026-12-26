import { defineModuleUi } from "@ekklesia/module-ui-sdk";
import { EKKLESIA_UI_STYLESHEET } from "@ekklesia/ui";
import { createRoot } from "react-dom/client";
import slideStyles from "../slide/slide.css";
import { MODULE_VERSION } from "../version.js";
import { AnnouncementsApp } from "./AnnouncementsApp.js";
import ownStyles from "./styles.css";

export default defineModuleUi({
  id: "announcements",
  version: MODULE_VERSION,
  styles: `${EKKLESIA_UI_STYLESHEET}\n${slideStyles}\n${ownStyles}`,
  mount(container, context) {
    const root = createRoot(container);
    root.render(<AnnouncementsApp context={context} />);
    return () => root.unmount();
  },
});
