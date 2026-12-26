import type {
  Resolution,
  SignageContentProviders,
  SignageProviderRegistration,
} from "../../src/server/signage.js";

/**
 * A Signage for the tests: it takes the registration this module offers, asks what Signage would ask, and
 * writes down what it is told. It holds every answer to the bounds in Signage's published contract
 * (`docs/provider-contract.md`), as Signage itself does.
 */
export interface TestSignage {
  /** What this Signage provides to other modules, by capability. */
  readonly provided: Readonly<Record<string, SignageContentProviders>>;
  /** What the module registered, while it is registered. */
  readonly registration: SignageProviderRegistration | undefined;
  /** The announcements it was told may have changed. */
  readonly told: string[];
  /** Takes the next turn: which announcement, if any. */
  next(where?: { readonly scope?: string; readonly group?: string }): Promise<Resolution | null>;
  /** Asks about one announcement again, as for the slide that is on now. */
  refresh(id: string): Promise<Resolution>;
}

const ID = /^[\w][\w.:-]{0,199}$/u;

export function createTestSignage(): TestSignage {
  const told: string[] = [];
  let registration: SignageProviderRegistration | undefined;
  const registered = () => {
    if (registration === undefined) {
      throw new Error("Announcements is not registered with Signage.");
    }
    return registration;
  };
  const checked = <Answer extends Resolution | null>(answer: Answer): Answer => {
    if (answer !== null) {
      const { availableUntil, itemId, itemRevision, label, pictures = [], variants } = answer;
      const { readPicture } = registered();
      const problems = [
        ID.test(itemId) || "itemId",
        (itemRevision.length > 0 && itemRevision.length <= 128) || "itemRevision",
        availableUntil == null ||
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u.test(availableUntil) ||
          "availableUntil",
        variants.filter((variant) => variant.audienceKey === null).length === 1 || "variants",
        JSON.stringify(variants).length <= 32 * 1024 || "payload",
        label === undefined || (label.length > 0 && label.length <= 200) || "label",
        (pictures.length <= 4 &&
          pictures.every(
            ({ height, key, revision, width }) =>
              ID.test(key) &&
              revision.length > 0 &&
              revision.length <= 128 &&
              [height, width].every((side) => Number.isInteger(side) && side > 0 && side <= 20_000),
          ) &&
          (pictures.length === 0 || typeof readPicture === "function")) ||
          "pictures",
      ].filter((problem) => problem !== true);
      if (problems.length > 0) {
        throw new Error(`Signage would refuse this answer: ${problems.join(", ")}`);
      }
    }
    return answer;
  };
  return {
    async next({ group = "lobby", scope = "loop" } = {}) {
      return checked(
        await registered().resolveNext({
          at: new Date().toISOString(),
          channelGroupId: group,
          selectionScopeId: scope,
          sourceId: registered().listSources()[0]?.id ?? "",
        }),
      );
    },
    provided: {
      "signage.content-providers": {
        register(offered) {
          if (registration !== undefined) {
            throw new Error("Announcements registered twice.");
          }
          registration = offered;
          return {
            invalidate: ({ itemId }) => told.push(itemId),
            unregister: () => {
              registration = undefined;
            },
          };
        },
      },
    },
    async refresh(itemId) {
      return checked(await registered().refresh({ at: new Date().toISOString(), itemId }));
    },
    get registration() {
      return registration;
    },
    told,
  };
}
