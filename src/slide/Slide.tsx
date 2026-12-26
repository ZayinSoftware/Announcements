import { type ReactElement, useLayoutEffect, useMemo, useRef } from "react";
import { type AnnouncementContent, parseLink } from "../shared/content.js";
import { qrCode } from "./qr.js";

/** The share of the slide's height the words may fill, and the smallest they shrink to. */
const ROOM = 0.86;
const SMALLEST = 0.3;
const STEP = 0.94;

/**
 * An announcement the way a screen shows it. The list, the editor and the screens all draw this one
 * component, so what a person sees while writing is what a room sees.
 *
 * Everything in it is sized by the slide's own width, so it is the same picture at any size. Words that
 * would not fit get smaller until they do. A picture covers its part of the slide, so its edges may be cut
 * off. The colours are the slide's, not the page's: light and dark
 * mode change nothing here.
 */
export function Slide(props: {
  readonly content: Pick<AnnouncementContent, "layout" | "link" | "message" | "title">;
  /** The address of its picture. Without one, whatever the reason, the words have the slide to
   * themselves. */
  readonly picture: string | undefined;
  readonly onPictureError?: () => void;
  /** Shown faintly in place of a title that is not written yet. */
  readonly placeholder?: string;
}): ReactElement {
  const { picture } = props;
  const layout = picture === undefined ? "words" : props.content.layout;
  const title = props.content.title.trim();
  const message = props.content.message.trim();
  const link = parseLink(props.content.link);
  const href = link?.href;
  const label = link?.label;
  const code = useMemo(() => (href === undefined ? undefined : qrCode(href)), [href]);

  const slide = useRef<HTMLDivElement>(null);
  const words = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the words are what has to fit again.
  useLayoutEffect(() => {
    const box = slide.current;
    const text = words.current;
    if (box === null || text === null) {
      return;
    }
    const shrinkToFit = () => {
      let scale = 1;
      text.style.setProperty("--fit", "1");
      while (scale > SMALLEST && text.offsetHeight > box.clientHeight * ROOM) {
        scale *= STEP;
        text.style.setProperty("--fit", String(scale));
      }
    };
    shrinkToFit();
    // Also once the font has arrived, and when a slide that was hidden gets its size.
    let mounted = true;
    void box.ownerDocument.fonts?.ready.then(() => mounted && shrinkToFit());
    const Observer = box.ownerDocument.defaultView?.ResizeObserver;
    const observer = Observer === undefined ? undefined : new Observer(shrinkToFit);
    observer?.observe(box);
    return () => {
      mounted = false;
      observer?.disconnect();
    };
  }, [title, message, label, layout]);

  if (layout === "fill") {
    return (
      <div className="announcements-slide" data-layout="fill">
        <img
          alt={title}
          className="announcements-slide__picture"
          onError={props.onPictureError}
          src={picture}
        />
      </div>
    );
  }
  return (
    <div className="announcements-slide" data-layout={layout} ref={slide}>
      {picture === undefined ? undefined : (
        <img
          alt=""
          className="announcements-slide__picture"
          onError={props.onPictureError}
          src={picture}
        />
      )}
      <div className="announcements-slide__words" ref={words}>
        {title !== "" ? (
          <div className="announcements-slide__title">{title}</div>
        ) : props.placeholder !== undefined ? (
          <div className="announcements-slide__title" data-placeholder="">
            {props.placeholder}
          </div>
        ) : undefined}
        {message === "" ? undefined : <div className="announcements-slide__message">{message}</div>}
        {code === undefined ? undefined : (
          <div className="announcements-slide__link">
            <svg aria-hidden="true" shapeRendering="crispEdges" viewBox={code.viewBox}>
              <path d={code.path} />
            </svg>
            <span>{label}</span>
          </div>
        )}
      </div>
    </div>
  );
}
