import { EllipsisVertical } from "lucide-react";
import { type KeyboardEvent, type ReactElement, useEffect, useId, useRef, useState } from "react";

export interface MenuItem {
  readonly label: string;
  readonly onSelect: () => void;
}

/**
 * The less common actions behind ⋮, as a menu button in the WAI-ARIA pattern: opening it moves to the
 * first action, the arrows move between them, Escape closes it, and closing returns to the button.
 */
export function Menu(props: {
  readonly label: string;
  readonly items: readonly MenuItem[];
  readonly disabled: boolean;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) {
      return;
    }
    menuItems(list.current)[0]?.focus();
    // From inside the module's own root, a press anywhere else is not a press in the wrapper.
    const owner = wrapper.current?.ownerDocument;
    const dismiss = (event: Event) => {
      if (wrapper.current !== null && !event.composedPath().includes(wrapper.current)) {
        setOpen(false);
      }
    };
    owner?.addEventListener("pointerdown", dismiss);
    return () => owner?.removeEventListener("pointerdown", dismiss);
  }, [open]);

  const close = () => {
    setOpen(false);
    button.current?.focus();
  };

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = menuItems(list.current);
    const at = all.indexOf(event.target as HTMLButtonElement);
    const target = {
      ArrowDown: (at + 1) % all.length,
      ArrowUp: (at - 1 + all.length) % all.length,
      End: all.length - 1,
      Home: 0,
    }[event.key];
    if (target !== undefined) {
      event.preventDefault();
      all[target]?.focus();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div className="announcements-menu" ref={wrapper}>
      <button
        aria-controls={open ? id : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={props.label}
        className="ek-button ek-button--quiet ek-icon-button ek-focusable"
        disabled={props.disabled}
        onClick={() => setOpen(!open)}
        ref={button}
        type="button"
      >
        <EllipsisVertical aria-hidden size={20} />
      </button>
      {open ? (
        <div
          aria-label={props.label}
          className="announcements-menu__list"
          id={id}
          onKeyDown={move}
          ref={list}
          role="menu"
        >
          {props.items.map((item) => (
            <button
              className="ek-button ek-button--quiet ek-focusable announcements-menu__item"
              key={item.label}
              onClick={() => {
                close();
                item.onSelect();
              }}
              role="menuitem"
              tabIndex={-1}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : undefined}
    </div>
  );
}

function menuItems(list: HTMLElement | null): HTMLButtonElement[] {
  return [...(list?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
}
