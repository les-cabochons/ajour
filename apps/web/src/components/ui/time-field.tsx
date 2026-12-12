import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { RiArrowDownSLine as ChevronDown } from "@remixicon/react";
import { useAnchoredLayout } from "@/components/ui/anchored-list";
import { timeOfDayIndex, timesOfDay } from "@/domain/time/time-of-day";
import { cn } from "@/lib/utils";

/** The list's width beside a field as narrow as "18:00". */
const LIST_MIN_WIDTH_PX = 112;

/**
 * A time of day typed in place, with a list of times every `stepMinutes` to
 * pick from (#1045). A click or an arrow opens the list on the value, or
 * the time just before it; focus alone doesn't, so a form that focuses the
 * field to show its error keeps the error in sight. Typing keeps any text
 * and moves the list along, so 07:45 stays 07:45. Arrows move through the
 * list, Enter picks, Escape closes the list without closing a dialog
 * around it. The input is styled
 * by its caller; `chevron` adds the list's mark after it.
 */
export function TimeField({
  value,
  onChange,
  stepMinutes = 30,
  chevron = false,
  wrapperClassName,
  ref,
  ...props
}: Omit<ComponentProps<"input">, "value" | "onChange" | "type" | "ref"> & {
  value: string;
  onChange: (value: string) => void;
  stepMinutes?: number;
  chevron?: boolean;
  wrapperClassName?: string;
  ref?: Ref<HTMLInputElement>;
}) {
  const times = useMemo(() => timesOfDay(stepMinutes), [stepMinutes]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLElement | null>>([]);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  // Whether the active time was reached with the arrows or a moving mouse.
  // Only then does Enter pick it: after typing, Enter keeps the typed time
  // and submits the form, so "7:45" never becomes 07:30.
  const [chosen, setChosen] = useState(false);
  // A request to bring the active time into view, served once: opening
  // and typing center it, the arrows keep it in sight. A mouse move or the
  // user's own scrolling asks for nothing, so the list stays where they
  // left it.
  const [reveal, setReveal] = useState<{
    block: "center" | "nearest";
  } | null>(null);
  const layout = useAnchoredLayout(open, inputRef, listRef, {
    minWidth: LIST_MIN_WIDTH_PX,
    remeasure: [times.length],
  });
  const placed = layout !== null;

  useEffect(() => {
    if (!open || !placed || !reveal) return;
    if (active >= 0) {
      optionRefs.current[active]?.scrollIntoView({ block: reveal.block });
    }
    setReveal(null);
  }, [active, open, placed, reveal]);

  function openList() {
    if (props.disabled || open) return;
    setReveal({ block: "center" });
    setActive(timeOfDayIndex(value, stepMinutes));
    setChosen(false);
    setOpen(true);
  }

  function pick(index: number) {
    const time = times[index];
    if (time !== undefined) onChange(time);
    setOpen(false);
  }

  function move(step: 1 | -1) {
    if (!open) {
      openList();
      setChosen(true);
      return;
    }
    setReveal({ block: "nearest" });
    setChosen(true);
    setActive((current) =>
      current < 0 ? 0 : Math.min(Math.max(current + step, 0), times.length - 1),
    );
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    props.onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" && open) {
      if (chosen && active >= 0) {
        event.preventDefault();
        pick(active);
      } else {
        // The typed time stays, and Enter goes on to the form.
        setOpen(false);
      }
    } else if (event.key === "Escape" && open) {
      // The list closes, not the dialog around it.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }
  }

  return (
    <span
      className={cn("time-field", wrapperClassName)}
      data-open={open ? "true" : "false"}
    >
      <input
        {...props}
        ref={(element) => {
          inputRef.current = element;
          if (typeof ref === "function") ref(element);
          else if (ref) ref.current = element;
        }}
        type="text"
        role="combobox"
        inputMode="numeric"
        autoComplete="off"
        aria-autocomplete="none"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={
          open && active >= 0 ? `${listId}-${active}` : undefined
        }
        value={value}
        onClick={(event) => {
          props.onClick?.(event);
          openList();
        }}
        onBlur={(event) => {
          props.onBlur?.(event);
          setOpen(false);
        }}
        onChange={(event) => {
          const text = event.target.value;
          onChange(text);
          setReveal({ block: "center" });
          setActive(timeOfDayIndex(text, stepMinutes));
          setChosen(false);
          setOpen(true);
        }}
        onKeyDown={handleKeyDown}
      />
      {chevron ? (
        <ChevronDown aria-hidden="true" className="time-field-chevron" />
      ) : null}
      {open
        ? createPortal(
            <div
              ref={listRef}
              id={listId}
              role="listbox"
              aria-label="Times"
              className="searchable-select-popover time-field-list"
              data-side={layout?.side ?? "bottom"}
              style={{
                ...layout?.style,
                visibility: layout ? "visible" : "hidden",
              }}
              // Keeps the focus, and so the list, in the field.
              onMouseDown={(event) => event.preventDefault()}
            >
              {times.map((time, index) => (
                <div
                  key={time}
                  ref={(element) => {
                    optionRefs.current[index] = element;
                  }}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={time === value}
                  data-checked={time === value ? "true" : undefined}
                  className={cn(
                    "searchable-select-option time-field-option",
                    index === active && "is-active",
                  )}
                  // A move, not an enter: a row that scrolls under a still
                  // pointer while the user types isn't chosen.
                  onMouseMove={() => {
                    if (index !== active) setActive(index);
                    if (!chosen) setChosen(true);
                  }}
                  onClick={() => pick(index)}
                >
                  {time}
                </div>
              ))}
            </div>,
            document.body,
          )
        : null}
    </span>
  );
}
