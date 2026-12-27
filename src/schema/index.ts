import { moduleDrizzleSchemaMetadata } from "@ekklesia/module-database/drizzle";
import { items, pictures, revisions, turns } from "./tables.js";

// The schema entrypoint Ekklesia loads: plain ownership and foreign-key metadata, and nothing else.
export default moduleDrizzleSchemaMetadata("announcements", { items, pictures, revisions, turns });
