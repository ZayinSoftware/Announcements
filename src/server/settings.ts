import type { ModuleConfiguration } from "@ekklesia/module-sdk";
import { isTimeZone } from "../shared/dates.js";

/** The manifest's own default, used too when Settings names a time zone nobody knows. */
export const DEFAULT_TIME_ZONE = "America/Chicago";

export interface AnnouncementSettings {
  readonly timeZone: string;
  readonly timeZoneKnown: boolean;
}

/**
 * The module's one setting. A wrong time zone never stops the module: it uses the default and says so,
 * and the page tells whoever can change it.
 */
export function readSettings(config: ModuleConfiguration): AnnouncementSettings {
  const timeZone = config.getString("timezone")?.trim() ?? DEFAULT_TIME_ZONE;
  return isTimeZone(timeZone)
    ? { timeZone, timeZoneKnown: true }
    : { timeZone: DEFAULT_TIME_ZONE, timeZoneKnown: false };
}
