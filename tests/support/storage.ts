import {
  type ModuleStorage,
  type ModuleStorageBucket,
  ModuleStorageError,
} from "@ekklesia/module-sdk";

/**
 * The storage a module is handed, kept in memory: the parts of it this module uses, for the buckets its
 * manifest declares.
 */
export interface TestStorage extends ModuleStorage {
  /** What is stored, by bucket and key. */
  readonly objects: Map<string, { readonly bytes: Uint8Array; readonly contentType: string }>;
  /** Makes everything that matches fail (`put <key>`, `delete <key>`), as when the storage service does
   * not answer. */
  failing: RegExp | undefined;
}

export function createTestStorage(declared: readonly string[]): TestStorage {
  const objects: TestStorage["objects"] = new Map();
  const reach = (what: string) => {
    if (storage.failing?.test(what)) {
      throw new ModuleStorageError("STORAGE_PROVIDER_UNAVAILABLE");
    }
  };
  const unused = () => Promise.reject(new Error("Announcements does not use this."));
  const bucket = (id: string): ModuleStorageBucket => ({
    createReadUrl: async (key) => {
      // Signing an address asks nobody, so it works while storage is down and for what is not there.
      const expiresAt = new Date(Date.now() + 15 * 60_000);
      return {
        expiresAt,
        url: `https://storage.invalid/${id}/${key}?until=${expiresAt.getTime()}`,
      };
    },
    delete: async (key) => {
      reach(`delete ${key}`);
      objects.delete(`${id}/${key}`);
    },
    get: unused,
    head: unused,
    id,
    list: unused,
    put: async (key, body, options) => {
      reach(`put ${key}`);
      if (!(body instanceof Uint8Array)) {
        throw new TypeError("Announcements stores whole files.");
      }
      objects.set(`${id}/${key}`, {
        bytes: new Uint8Array(body),
        contentType: options?.contentType ?? "",
      });
      return { key };
    },
  });
  const storage: TestStorage = {
    bucket: (id) => {
      if (!declared.includes(id)) {
        throw new ModuleStorageError("STORAGE_BUCKET_UNDECLARED");
      }
      return bucket(id);
    },
    buckets: () => declared,
    failing: undefined,
    objects,
  };
  return storage;
}
