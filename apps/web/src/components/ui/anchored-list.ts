import {
  useLayoutEffect,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";

export type AnchoredListSide = "top" | "bottom";

export interface AnchoredListLayout {
  side: AnchoredListSide;
  style: CSSProperties;
}

const GAP_PX = 6;
const MARGIN_PX = 8;
const MAX_HEIGHT_PX = 224;

/**
 * Where a list portalled to the body sits next to its field while `open`:
 * below it, or above when there is more room there, as wide as the field
 * (at least `minWidth`) and never past the viewport. It follows resizes and
 * every scroll, and is measured again when `remeasure` changes, such as the
 * list's length. Null until measured, so the list can stay hidden meanwhile.
 */
export function useAnchoredLayout(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  listRef: RefObject<HTMLElement | null>,
  { minWidth, remeasure = [] }: { minWidth?: number; remeasure?: unknown[] },
): AnchoredListLayout | null {
  const [layout, setLayout] = useState<AnchoredListLayout | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setLayout(null);
      return;
    }

    function update() {
      const anchor = anchorRef.current;
      const list = listRef.current;
      if (!anchor || !list) return;

      const rect = anchor.getBoundingClientRect();
      const viewport = window.visualViewport;
      const viewportWidth = viewport?.width ?? window.innerWidth;
      const viewportHeight = viewport?.height ?? window.innerHeight;
      const offsetLeft = viewport?.offsetLeft ?? 0;
      const offsetTop = viewport?.offsetTop ?? 0;

      const width = Math.min(
        Math.max(rect.width, minWidth ?? 0),
        Math.max(0, viewportWidth - MARGIN_PX * 2),
      );
      const left = Math.min(
        Math.max(rect.left, offsetLeft + MARGIN_PX),
        offsetLeft + viewportWidth - width - MARGIN_PX,
      );

      const contentHeight = Math.min(list.scrollHeight, MAX_HEIGHT_PX);
      const spaceAbove = Math.max(0, rect.top - offsetTop - MARGIN_PX);
      const spaceBelow = Math.max(
        0,
        offsetTop + viewportHeight - rect.bottom - MARGIN_PX,
      );
      const side: AnchoredListSide =
        spaceBelow >= contentHeight || spaceBelow >= spaceAbove
          ? "bottom"
          : "top";
      const maxHeight = Math.min(
        MAX_HEIGHT_PX,
        side === "bottom" ? spaceBelow : spaceAbove,
      );
      const renderedHeight = Math.min(list.scrollHeight, maxHeight);
      const top =
        side === "bottom"
          ? Math.min(
              rect.bottom + GAP_PX,
              offsetTop + viewportHeight - renderedHeight - MARGIN_PX,
            )
          : Math.max(offsetTop + MARGIN_PX, rect.top - GAP_PX - renderedHeight);

      setLayout({ side, style: { top, left, width, maxHeight } });
    }

    update();

    // The list scrolling through its own rows doesn't move it.
    function updateOnScroll(event: Event) {
      const list = listRef.current;
      if (list && event.target instanceof Node && list.contains(event.target)) {
        return;
      }
      update();
    }

    const viewport = window.visualViewport;
    window.addEventListener("resize", update);
    window.addEventListener("scroll", updateOnScroll, true);
    viewport?.addEventListener("resize", update);
    viewport?.addEventListener("scroll", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", updateOnScroll, true);
      viewport?.removeEventListener("resize", update);
      viewport?.removeEventListener("scroll", update);
    };
    // The refs are stable; `remeasure` lists what changes the list's size.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, minWidth, ...remeasure]);

  return layout;
}
