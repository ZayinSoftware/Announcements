import type { ModuleSchemaMetadataDefinition } from "@ekklesia/module-database";
import { moduleDrizzleSchemaMetadata } from "@ekklesia/module-database/drizzle";
import { items, pictures, revisions, turns } from "./tables.js";

// The schema entrypoint Ekklesia loads: plain ownership and foreign-key metadata, and nothing else.
//
// The annotation is deliberate. Without it the declaration build has to name the inferred type
// through a package this module does not depend on directly, and fails (TS2883).
const metadata: ModuleSchemaMetadataDefinition = moduleDrizzleSchemaMetadata("announcements", {
  items,
  pictures,
  revisions,
  turns,
});

export default metadata;
