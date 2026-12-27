import type { ModuleDatabaseExecutor } from "@ekklesia/module-database";
import type { ModuleRuntimeContext } from "@ekklesia/module-sdk";
import { isId } from "../shared/content.js";
import { type ScreenWords, SLIDE_CONTRIBUTION } from "../shared/screen.js";
import { MODULE_VERSION } from "../version.js";
import { createRotation, type ScreenSlide } from "./rotation.js";
import { readSettings } from "./settings.js";

/**
 * How announcements reach the screens: Signage asks, and this answers (docs/architecture/decisions/0004).
 *
 * The types are the part of Signage's published contract that this module uses, copied from its
 * `docs/provider-contract.md`, because no module imports another. Signage checks everything that crosses.
 */
const CONTENT_PROVIDERS = "signage.content-providers";
const CONTRACT_VERSION = "1.0.0";

/** Long enough to read the longest message, twice. */
const DEFAULT_DURATION_MS = 10_000;

/** The one thing a timeline can be given: every announcement that is current, in turn. */
const CURRENT = Object.freeze({ id: "current", label: "Current announcements" });

export interface SignageContentProviders {
  register(registration: SignageProviderRegistration): SignageProviderHandle;
}

export interface SignageProviderHandle {
  unregister(): void;
  /** Says that something may have changed. What to do about it is Signage's to decide. */
  invalidate(change: { readonly itemId: string }): void;
}

export interface SignageProviderRegistration {
  readonly providerId: string;
  readonly providerVersion: string;
  readonly contractVersion: string;
  readonly renderer: { readonly contributionId: string; readonly contributionVersion: string };
  readonly defaultDurationMs: number;
  listSources(): readonly { readonly id: string; readonly label: string }[];
  /** What is next in a rotation, or null when there is nothing now. */
  resolveNext(request: ResolveRequest): Promise<Resolution | null>;
  /** One announcement again, as it is now. */
  refresh(request: RefreshRequest): Promise<Resolution>;
}

export interface ResolveRequest {
  readonly selectionScopeId: string;
  readonly sourceId: string;
  readonly channelGroupId: string;
  readonly at: string;
}

export interface RefreshRequest {
  readonly itemId: string;
  readonly at: string;
}

export interface Resolution {
  readonly itemId: string;
  /** Changes when what the announcement says does. */
  readonly itemRevision: string;
  readonly availableUntil?: string | null;
  /** It is not to be shown any more. Signage takes it off at the next change of slide. */
  readonly withdrawn?: boolean;
  readonly variants: readonly {
    readonly audienceKey: null;
    readonly payload: ScreenWords | Record<string, never>;
  }[];
}

export interface Screens {
  /** Whether there is a Signage to show announcements. */
  readonly connected: boolean;
  /** Offers announcements to Signage, where it is installed and running. */
  connect(context: ModuleRuntimeContext<ModuleDatabaseExecutor>): void;
  /** Safe to ask at any time, also twice or before {@link connect}. */
  disconnect(): void;
  /** What people see of an announcement has changed: published, taken down, or put back. */
  changed(id: string): void;
}

export function createScreens(): Screens {
  let handle: SignageProviderHandle | undefined;

  return {
    changed(id) {
      handle?.invalidate({ itemId: id });
    },

    connect({ capabilities, config, services }) {
      const signage = capabilities.resolve(CONTENT_PROVIDERS);
      if (signage === undefined) {
        return;
      }
      const rotation = createRotation(services.database, readSettings(config).timeZone);
      handle = (signage.implementation as SignageContentProviders).register({
        contractVersion: CONTRACT_VERSION,
        defaultDurationMs: DEFAULT_DURATION_MS,
        listSources: () => [CURRENT],
        providerId: "announcements",
        providerVersion: MODULE_VERSION,
        async refresh({ at, itemId }) {
          const slide = isId(itemId) ? await rotation.find(itemId, new Date(at)) : null;
          return slide === null ? withdrawn(itemId) : resolution(slide);
        },
        renderer: {
          contributionId: SLIDE_CONTRIBUTION.id,
          contributionVersion: SLIDE_CONTRIBUTION.version,
        },
        async resolveNext({ at, channelGroupId, selectionScopeId, sourceId }) {
          if (sourceId !== CURRENT.id) {
            return null;
          }
          const slide = await rotation.next({ channelGroupId, selectionScopeId }, new Date(at));
          return slide === null ? null : resolution(slide);
        },
      });
    },

    get connected() {
      return handle !== undefined;
    },

    disconnect() {
      handle?.unregister();
      handle = undefined;
    },
  };
}

function resolution(slide: ScreenSlide): Resolution {
  return {
    availableUntil: slide.until?.toISOString() ?? null,
    itemId: slide.id,
    itemRevision: slide.revision,
    variants: [{ audienceKey: null, payload: slide.words }],
  };
}

function withdrawn(itemId: string): Resolution {
  return {
    itemId,
    itemRevision: "withdrawn",
    variants: [{ audienceKey: null, payload: {} }],
    withdrawn: true,
  };
}
