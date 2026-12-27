import { defineModuleContribution, type ModuleContributionInput } from "@ekklesia/module-ui-sdk";
import { type ReactElement, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { readSlideInput, SLIDE_CONTRIBUTION } from "../../shared/screen.js";
import { Slide } from "../../slide/Slide.js";
import slideStyles from "../../slide/slide.css";
import { loadFonts } from "./fonts.js";
import ownStyles from "./styles.css";

/**
 * An announcement on a screen, inside Signage's slide. It is the drawing the Dashboard shows, and all it
 * needs is in this file and in what Signage hands it: a screen may have no network.
 */
export default defineModuleContribution({
  ...SLIDE_CONTRIBUTION,
  styles: `${slideStyles}\n${ownStyles}`,
  async mount(container, context) {
    await loadFonts(container.ownerDocument);
    const root = createRoot(container);
    // Drawn before Signage hears that it can be shown, words fitted and picture unpacked. A picture that
    // cannot be unpacked is left out, which is no reason to wait or to fail.
    flushSync(() => root.render(<Screen input={context.input} />));
    await container
      .querySelector("img")
      ?.decode()
      .catch(() => undefined);
    return {
      unmount: () => root.unmount(),
      update: (input) => root.render(<Screen input={input} />),
    };
  },
});

function Screen({ input }: { readonly input: ModuleContributionInput }): ReactElement {
  const { payload, pictureUrl } = readSlideInput(input);
  const [unusable, setUnusable] = useState<string>();
  return (
    <div className="announcements-screen">
      <Slide
        content={payload}
        onPictureError={() => setUnusable(pictureUrl)}
        picture={pictureUrl === unusable ? undefined : pictureUrl}
      />
    </div>
  );
}
