import {
  forwardRef,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { RiArrowUpLine, RiCloseLine, RiStopFill } from "@remixicon/react";
import {
  AGENT_TURN_MESSAGE_MAX,
  TIMESHEET_CHAT_SELECTION_MAX,
  type AgentTaskStatus,
  type TimesheetChatContext,
} from "@ajour/shared/agent-runs";
import { TooltipButton } from "@/components/tooltip-button";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Popover, PopoverContent } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import {
  describeTaskEstimate,
  slashMenuItems,
  slashQuery,
  type SlashMenuItem,
} from "@/domain/agents/chat-slash-menu";
import { formatShortLocalDate } from "@/domain/time/local-date";
import { useShownEntrySelection } from "@/lib/shown-entry-selection";
import { cn, todayIsoDate } from "@/lib/utils";

/*
 * The agent panel's composer, quick and headerless: the page's context as
 * chips, the field, the agent's name and Send. The entries selected on the
 * page are an accent chip, "5 selected", and the week the page shows a
 * quiet one, "Week of Nov 24"; each goes with the next message unless its ×
 * removed it, until the selection or the week changes. "/" at the start
 * opens the slash menu of starters and plugin tasks.
 */

export interface ComposerHandle {
  focus(): void;
}

export interface AgentComposerProps {
  draft: string;
  onDraftChange(text: string): void;
  /** Sends the words with the context the chips still carry. */
  onSend(text: string, context: TimesheetChatContext): void;
  /** A reply is coming: Send is Stop and nothing else is sent. */
  going: boolean;
  onStop(): void;
  /** The Monday of the week the page shows. */
  weekOf: string;
  /** The plugins' agent tasks, which the slash menu starts. */
  tasks: readonly AgentTaskStatus[];
  /** Why no task can start now, such as a run already going. */
  tasksBlocked?: string;
  onStartTask(task: AgentTaskStatus): void;
  /** The agent Settings › Agents picks, as the composer names it. */
  agentLabel?: string;
  placeholder: string;
}

const currentYear = () => Number(todayIsoDate().slice(0, 4));

export const AgentComposer = forwardRef<ComposerHandle, AgentComposerProps>(
  function AgentComposer(
    {
      draft,
      onDraftChange,
      onSend,
      going,
      onStop,
      weekOf,
      tasks,
      tasksBlocked,
      onStartTask,
      agentLabel,
      placeholder,
    },
    ref,
  ) {
    const field = useRef<HTMLTextAreaElement>(null);
    const box = useRef<HTMLDivElement>(null);
    useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }));

    const selection = useShownEntrySelection();
    const selectionKey = selection.join(",");
    const [removedSelection, setRemovedSelection] = useState<string | null>(
      null,
    );
    const [removedWeek, setRemovedWeek] = useState<string | null>(null);
    const showsSelection =
      selection.length > 0 && removedSelection !== selectionKey;
    const showsWeek = removedWeek !== weekOf;

    // The slash menu, while the field holds a slash and its word.
    const query = slashQuery(draft);
    const [dismissedFor, setDismissedFor] = useState<string | null>(null);
    const menu = useMemo(
      () => (query === undefined ? undefined : slashMenuItems(query, tasks)),
      [query, tasks],
    );
    const items: SlashMenuItem[] = menu
      ? [...menu.starters, ...menu.tasks]
      : [];
    const menuOpen =
      query !== undefined && dismissedFor !== draft && items.length > 0;
    const [active, setActive] = useState(0);
    useEffect(() => setActive(0), [query]);
    const listboxId = useId();
    const optionId = (index: number) => `${listboxId}-${index}`;

    const blockerOf = (item: SlashMenuItem) =>
      item.kind === "task"
        ? (tasksBlocked ?? item.task.blockers[0])
        : undefined;

    const choose = (item: SlashMenuItem) => {
      if (blockerOf(item)) return;
      if (item.kind === "starter") {
        onDraftChange(item.prompt);
        // The caret goes after the request, for the user to finish it.
        requestAnimationFrame(() => {
          const element = field.current;
          if (!element) return;
          element.focus();
          element.setSelectionRange(item.prompt.length, item.prompt.length);
        });
        return;
      }
      onDraftChange("");
      onStartTask(item.task);
    };

    const send = () => {
      const text = draft.trim();
      if (!text || going) return;
      const context: TimesheetChatContext = {
        today: todayIsoDate(),
        ...(showsWeek ? { weekOf } : {}),
        ...(showsSelection
          ? {
              selectedEntryIds: selection.slice(
                0,
                TIMESHEET_CHAT_SELECTION_MAX,
              ),
            }
          : {}),
      };
      onSend(text, context);
    };

    return (
      <form
        className="agent-composer"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        <div ref={box} className="agent-composer-box">
          {showsSelection || showsWeek ? (
            <div className="agent-composer-chips">
              {showsSelection ? (
                <Chip tone="accent" className="agent-composer-chip">
                  {selection.length} selected
                  <button
                    type="button"
                    className="agent-composer-chip-remove"
                    aria-label={`Don't send the ${selection.length} selected entries`}
                    onClick={() => {
                      setRemovedSelection(selectionKey);
                      field.current?.focus();
                    }}
                  >
                    <RiCloseLine aria-hidden="true" />
                  </button>
                </Chip>
              ) : null}
              {showsWeek ? (
                <Chip className="agent-composer-chip">
                  Week of {formatShortLocalDate(weekOf, currentYear())}
                  <button
                    type="button"
                    className="agent-composer-chip-remove"
                    aria-label="Don't send the week"
                    onClick={() => {
                      setRemovedWeek(weekOf);
                      field.current?.focus();
                    }}
                  >
                    <RiCloseLine aria-hidden="true" />
                  </button>
                </Chip>
              ) : null}
            </div>
          ) : null}
          <Textarea
            ref={field}
            role="combobox"
            aria-label="Message"
            aria-autocomplete="list"
            aria-expanded={menuOpen}
            aria-controls={menuOpen ? listboxId : undefined}
            aria-activedescendant={
              menuOpen && items[active] ? optionId(active) : undefined
            }
            rows={1}
            className="agent-composer-field min-h-5 rounded-none border-0 bg-transparent p-0 shadow-none focus-visible:ring-0 dark:bg-transparent"
            placeholder={placeholder}
            value={draft}
            maxLength={AGENT_TURN_MESSAGE_MAX}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (menuOpen) {
                if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                  event.preventDefault();
                  const step = event.key === "ArrowDown" ? 1 : -1;
                  setActive(
                    (index) => (index + step + items.length) % items.length,
                  );
                  return;
                }
                if (event.key === "Enter" || event.key === "Tab") {
                  event.preventDefault();
                  const item = items[active];
                  if (item) choose(item);
                  return;
                }
                if (event.key === "Escape") {
                  // The menu closes; the panel stays.
                  event.preventDefault();
                  event.stopPropagation();
                  setDismissedFor(draft);
                  return;
                }
              }
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                send();
              }
            }}
          />
          <div className="agent-composer-row">
            {agentLabel ? (
              <span className="agent-composer-agent">{agentLabel}</span>
            ) : null}
            <span className="flex-1" />
            {going ? (
              <TooltipButton
                label="Stop"
                render={
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="agent-composer-send rounded-[var(--radius-lg)]"
                    onClick={onStop}
                  />
                }
              >
                <RiStopFill />
              </TooltipButton>
            ) : (
              <TooltipButton
                label="Send"
                render={
                  <Button
                    type="submit"
                    size="icon"
                    className="agent-composer-send rounded-[var(--radius-lg)]"
                    disabled={!draft.trim()}
                  />
                }
              >
                <RiArrowUpLine />
              </TooltipButton>
            )}
          </div>
        </div>
        <Popover
          open={menuOpen}
          onOpenChange={(open) => {
            if (!open) setDismissedFor(draft);
          }}
        >
          <PopoverContent
            anchor={box}
            side="top"
            align="start"
            sideOffset={6}
            initialFocus={false}
            finalFocus={false}
            className="agent-slash-menu w-(--anchor-width) gap-0 p-1"
          >
            <div
              id={listboxId}
              role="listbox"
              aria-label="Starters and plugin tasks"
              className="agent-slash-list"
            >
              {menu && menu.starters.length > 0 ? (
                <div role="group" aria-labelledby={`${listboxId}-starters`}>
                  <p id={`${listboxId}-starters`} className="agent-slash-group">
                    Starters
                  </p>
                  {menu.starters.map((item, index) => (
                    <SlashOption
                      key={item.command}
                      id={optionId(index)}
                      item={item}
                      active={index === active}
                      onHover={() => setActive(index)}
                      onChoose={() => choose(item)}
                    />
                  ))}
                </div>
              ) : null}
              {menu && menu.tasks.length > 0 ? (
                <div role="group" aria-labelledby={`${listboxId}-tasks`}>
                  <p id={`${listboxId}-tasks`} className="agent-slash-group">
                    Plugin tasks
                  </p>
                  {menu.tasks.map((item, offset) => {
                    const index = menu.starters.length + offset;
                    return (
                      <SlashOption
                        key={item.command}
                        id={optionId(index)}
                        item={item}
                        active={index === active}
                        disabledReason={blockerOf(item)}
                        onHover={() => setActive(index)}
                        onChoose={() => choose(item)}
                      />
                    );
                  })}
                </div>
              ) : null}
            </div>
          </PopoverContent>
        </Popover>
      </form>
    );
  },
);

function SlashOption({
  id,
  item,
  active,
  disabledReason,
  onHover,
  onChoose,
}: {
  id: string;
  item: SlashMenuItem;
  active: boolean;
  disabledReason?: string;
  onHover(): void;
  onChoose(): void;
}) {
  const hint =
    item.kind === "task"
      ? (disabledReason ?? describeTaskEstimate(item.task.estimateMinutes))
      : "";
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      aria-disabled={disabledReason ? true : undefined}
      className={cn(
        "agent-slash-option",
        active && "agent-slash-option-active",
      )}
      // The field keeps the focus.
      onMouseDown={(event) => event.preventDefault()}
      onMouseMove={onHover}
      onClick={onChoose}
    >
      <span className="agent-slash-command">{item.command}</span>
      <span className="agent-slash-label">{item.label}</span>
      {hint ? <span className="agent-slash-hint">{hint}</span> : null}
    </div>
  );
}
