import { useEffect, useState, type RefObject } from "react";
import { Tooltip, TooltipContent } from "@/components/ui/tooltip";

/** How long the pointer rests on an icon before its tooltip opens, in milliseconds. */
export const LIST_TOOLTIP_DELAY = 400;

/**
 * One tooltip for every icon of a long list: an element inside `scope` with
 * `data-tooltip` shows that text while the pointer rests on it. Rows mount
 * nothing for it, so a list of 200 rows with six icons each costs one
 * tooltip (ui-rules: rows mount no tooltip of their own). It opens after a
 * short rest, so moving down the list doesn't flash one per row, then follows
 * the pointer from icon to icon at once, and closes as the pointer leaves the
 * icons or presses. The icons are not focusable: each row's description
 * reads what they say to the keyboard and to assistive technology.
 */
export function ListTooltip({
  scope,
}: {
  scope: RefObject<HTMLElement | null>;
}) {
  const [shown, setShown] = useState<{ anchor: HTMLElement; open: boolean }>();

  useEffect(() => {
    const element = scope.current;
    if (!element) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current: HTMLElement | undefined;
    const show = (anchor: HTMLElement) => {
      current = anchor;
      setShown({ anchor, open: true });
    };
    const hide = () => {
      clearTimeout(timer);
      if (!current) return;
      current = undefined;
      setShown((last) => last && { ...last, open: false });
    };
    const onOver = (event: PointerEvent) => {
      const anchor =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-tooltip]")
          : null;
      if (anchor && anchor === current) return clearTimeout(timer);
      clearTimeout(timer);
      if (!anchor) {
        // Gaps between icons close it, but not at once.
        if (current) timer = setTimeout(hide, 100);
        return;
      }
      if (current) show(anchor);
      else timer = setTimeout(() => show(anchor), LIST_TOOLTIP_DELAY);
    };
    element.addEventListener("pointerover", onOver);
    element.addEventListener("pointerleave", hide);
    element.addEventListener("pointerdown", hide);
    element.addEventListener("scroll", hide, { passive: true });
    return () => {
      clearTimeout(timer);
      element.removeEventListener("pointerover", onOver);
      element.removeEventListener("pointerleave", hide);
      element.removeEventListener("pointerdown", hide);
      element.removeEventListener("scroll", hide);
    };
  }, [scope]);

  if (!shown) return null;
  return (
    <Tooltip
      open={shown.open}
      onOpenChange={(open) => {
        if (!open) setShown((last) => last && { ...last, open: false });
      }}
    >
      <TooltipContent anchor={shown.anchor} role="tooltip">
        {shown.anchor.dataset.tooltip}
      </TooltipContent>
    </Tooltip>
  );
}
