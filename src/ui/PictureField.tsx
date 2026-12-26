import { Button, Field } from "@ekklesia/ui";
import { Check, Trash2, Upload as UploadIcon } from "lucide-react";
import { type ReactElement, useRef } from "react";
import type { Picture } from "../shared/announcement.js";
import { type AnnouncementContent, PICTURE_LIMITS, type PictureLayout } from "../shared/content.js";
import type { Upload } from "./draft.js";

const PROBLEM_TEXT: Readonly<Partial<Record<Upload, string>>> = {
  failed: "That didn't upload. Try again.",
  "too-large": "This picture is too large",
  unusable: "Use a JPEG, PNG or WebP picture",
};

const LAYOUTS: readonly { readonly layout: PictureLayout; readonly label: string }[] = [
  { label: "Beside the words", layout: "beside" },
  { label: "Fill the screen", layout: "fill" },
];

/** The picture, and where it goes. */
export function PictureField(props: {
  readonly content: Pick<AnnouncementContent, "layout" | "pictureId">;
  readonly onEdit: (change: Partial<AnnouncementContent>) => void;
  readonly onUpload: (file: File) => void;
  readonly picture: Picture | undefined;
  readonly upload: Upload;
}): ReactElement {
  const { content, onEdit, picture, upload } = props;
  const file = useRef<HTMLInputElement>(null);
  const uploadButton = useRef<HTMLButtonElement>(null);
  const has = content.pictureId !== null;
  const uploading = upload === "running";
  const problem = PROBLEM_TEXT[upload];

  return (
    <Field label="Picture" {...(problem === undefined ? {} : { error: problem })}>
      {(control) => (
        <div className="announcements-picture" data-has={has ? "" : undefined}>
          <div className="announcements-picture__tile" data-uploading={uploading ? "" : undefined}>
            {picture === undefined ? undefined : <img alt="" src={picture.thumbnailUrl} />}
            {has && uploading ? <span role="status">Uploading</span> : undefined}
            <div className="announcements-picture__actions">
              {/* One button whether there is a picture or not, so it keeps the focus. */}
              <Button
                {...control}
                aria-label="Upload picture"
                onClick={() => file.current?.click()}
                ref={uploadButton}
              >
                <UploadIcon aria-hidden size={16} />
                {has ? undefined : uploading ? "Uploading" : "Upload"}
              </Button>
              {has ? (
                <Button
                  aria-label="Remove picture"
                  className="announcements-picture__remove"
                  onClick={() => {
                    uploadButton.current?.focus();
                    onEdit({ layout: "beside", pictureId: null });
                  }}
                >
                  <Trash2 aria-hidden size={16} />
                </Button>
              ) : undefined}
            </div>
            <input
              accept={PICTURE_LIMITS.types.join(",")}
              hidden
              name="picture"
              onChange={(event) => {
                const [chosen] = event.target.files ?? [];
                // Choosing the same file again is a choice too.
                event.target.value = "";
                if (chosen !== undefined) {
                  props.onUpload(chosen);
                }
              }}
              ref={file}
              type="file"
            />
          </div>
          {has ? (
            <fieldset className="announcements-layouts">
              <legend>Where the picture goes</legend>
              {LAYOUTS.map(({ label, layout }) => (
                <label className="announcements-layout" key={layout}>
                  <input
                    checked={content.layout === layout}
                    name="layout"
                    onChange={() => onEdit({ layout })}
                    type="radio"
                    value={layout}
                  />
                  <Check aria-hidden size={16} />
                  {label}
                </label>
              ))}
            </fieldset>
          ) : undefined}
        </div>
      )}
    </Field>
  );
}
