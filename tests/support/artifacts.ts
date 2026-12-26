import { buildModuleUi } from "@ekklesia/module-ui-build";
import type { TestProject } from "vitest/node";

declare module "vitest" {
  interface ProvidedContext {
    /** The compiled Dashboard page and the compiled slide for screens, as files. */
    pageArtifact: string;
    slideArtifact: string;
  }
}

/** Compiles what browsers get from the source, once, before the tests that mount it. */
export default async function setup(project: TestProject): Promise<void> {
  const { artifacts } = await buildModuleUi({ moduleDirectory: `${import.meta.dirname}/../..` });
  const built = (kind: string) => {
    const found = artifacts.filter((artifact) => artifact.kind === kind);
    if (found[0] === undefined || found.length > 1) {
      throw new Error(`Expected one ${kind} artifact and found ${found.length}.`);
    }
    return found[0].outputFile;
  };
  project.provide("pageArtifact", built("ui"));
  project.provide("slideArtifact", built("contribution"));
}
