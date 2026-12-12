import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type ReactNode,
} from "react";
import {
  RiArrowDownSLine,
  RiArrowLeftSLine,
  RiCalendarScheduleLine,
  RiCloseLine,
  RiEditBoxLine,
} from "@remixicon/react";
import type {
  AgentTaskStatus,
  AgentTurnAction,
} from "@ajour/shared/agent-runs";
import type { AgentsSnapshot } from "@ajour/shared/agent-tools";
import { SidePanel } from "@/components/side-panel";
import { TooltipButton } from "@/components/tooltip-button";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { closeUndoToast } from "@/components/ui/toast";
import { chatGoing, taskChatState } from "@/domain/agents/timesheet-chat";
import { getWeekOf } from "@/domain/time/local-date";
import { undoRefusalMessage } from "@/features/feedback/undo-refusal";
import { SettingsLink } from "@/features/settings/settings-link";
import { refreshAgentRunner, useAgentRunner } from "@/lib/agent-runner";
import { localStore } from "@/lib/local-store";
import {
  HOME_DRAFT,
  attachTimesheetImages,
  editTimesheetDraft,
  removeTimesheetImage,
  markTimesheetReceiptUndo,
  openTimesheetChat,
  sendTimesheetMessage,
  startTaskChat,
  stopTimesheetChat,
  useTimesheetChats,
} from "@/lib/timesheet-chats";
import { undoScheduledTaskReceipt } from "@/lib/scheduled-tasks";
import { useIsNarrowView } from "@/lib/use-narrow-view";
import { todayIsoDate } from "@/lib/utils";
import { AGENT_RUN_GOING_REASON, isAgentRunGoing } from "./agent-task-buttons";
import { AgentChatView } from "./agent-chat-view";
import { AgentComposer, type ComposerHandle } from "./agent-composer";
import { AgentPanelHome } from "./agent-panel-home";
import { TaskChatMark, type SessionActions } from "./agent-session-cards";

/*
 * The agent panel (see "Agent panel" in docs/agents/ux-spec.md): a chat
 * with the agent Settings › Agents picks, about the user's timesheet, and
 * everything agents do on their own. A home that knows the shown week
 * opens it; the header's title lists the recent chats; the composer sends
 * what the page selects. In a wide window it is a docked side panel and
 * the page stays usable; in a narrow window a full-height sheet.
 */

export interface AgentPanelProps {
  snapshot: AgentsSnapshot | null;
  open: boolean;
  onOpenChange(open: boolean): void;
  actions: SessionActions;
  /** Runs each time the panel opens, to mark past errors and failures seen. */
  onSeen(): void;
  /** The day the page shows; its week is the chat's. */
  shownDate: string;
}

const EXPIRED = "That change can't be undone any more.";

/**
 * Undo on a receipt: the write's one action, as its toast would undo it. A
 * scheduled task write's Undo is the local API's, which holds the task.
 */
function undoReceipt(
  chatId: string,
  actionId: string,
  token: string,
  kind: AgentTurnAction["kind"],
) {
  if (kind === "scheduled_task") {
    void undoScheduledTaskReceipt(chatId, actionId, token);
    return;
  }
  markTimesheetReceiptUndo(chatId, actionId, "undoing");
  const toastShows = localStore.isLatestOpenUndo(token);
  let result: ReturnType<typeof localStore.undo>;
  try {
    result = localStore.undo(token);
  } catch (error) {
    markTimesheetReceiptUndo(chatId, actionId, {
      refused: error instanceof Error ? error.message : EXPIRED,
    });
    return;
  }
  // The write's toast has nothing left to undo.
  if (toastShows && result !== "expired") closeUndoToast();
  markTimesheetReceiptUndo(
    chatId,
    actionId,
    result === "restored"
      ? "undone"
      : {
          refused:
            result === "expired"
              ? EXPIRED
              : undoRefusalMessage(result, "entry"),
        },
  );
}

/**
 * The panel's header: Back to the home while a chat is open (as New chat
 * does), the chat's title with the recent chats, New chat and Close.
 */
function PanelHeader({
  title,
  renderTitle,
  chats,
  snapshot,
  openId,
  onClose,
  onNewChat,
}: {
  title: string;
  renderTitle(children: ReactNode): ReactNode;
  chats: ReturnType<typeof useTimesheetChats>["chats"];
  snapshot: AgentsSnapshot | null;
  openId: string | null;
  onClose(): void;
  onNewChat(): void;
}) {
  const recent = chats.filter((chat) => chat.entries.length > 0).slice(0, 10);
  return (
    <header
      className="agent-panel-header"
      data-back={openId !== null || undefined}
    >
      {openId !== null ? (
        <TooltipButton
          label="Back to the week"
          render={<Button variant="ghost" size="icon-sm" onClick={onNewChat} />}
        >
          <RiArrowLeftSLine />
        </TooltipButton>
      ) : null}
      {recent.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            className="agent-panel-title-button"
            aria-label={`${title}, recent chats`}
          >
            {renderTitle(title)}
            <RiArrowDownSLine aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-72">
            <DropdownMenuItem onClick={onNewChat}>New chat</DropdownMenuItem>
            <DropdownMenuSeparator />
            {/* Base UI throws for a group label outside its group. */}
            <DropdownMenuGroup>
              <DropdownMenuLabel>Recent</DropdownMenuLabel>
              {recent.map((chat) => (
                <DropdownMenuItem
                  key={chat.id}
                  aria-current={chat.id === openId ? "true" : undefined}
                  onClick={() => openTimesheetChat(chat.id)}
                >
                  {chat.task ? (
                    <TaskChatMark state={taskChatState(chat, snapshot)} dot />
                  ) : null}
                  <span className="truncate">
                    {chat.title || "Untitled chat"}
                  </span>
                  {chat.origin ? (
                    <>
                      <RiCalendarScheduleLine
                        aria-hidden="true"
                        className="ml-auto text-muted-foreground"
                      />
                      <span className="sr-only">Started by Ajour</span>
                    </>
                  ) : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <div className="agent-panel-title-button">{renderTitle(title)}</div>
      )}
      <span className="flex-1" />
      <TooltipButton
        label="New chat"
        render={<Button variant="ghost" size="icon-sm" onClick={onNewChat} />}
      >
        <RiEditBoxLine />
      </TooltipButton>
      <TooltipButton
        label="Close agent panel"
        shortcut="app.agent-panel"
        render={<Button variant="ghost" size="icon-sm" onClick={onClose} />}
      >
        <RiCloseLine />
      </TooltipButton>
    </header>
  );
}

function PanelContent({
  snapshot,
  actions,
  shownDate,
  onClose,
  renderTitle,
}: Pick<AgentPanelProps, "snapshot" | "actions" | "shownDate"> & {
  onClose(): void;
  renderTitle(children: ReactNode): ReactNode;
}) {
  const { chats, openId, drafts, attachments, sentImages } =
    useTimesheetChats();
  const [notice, setNotice] = useState<string>();
  const [dropping, setDropping] = useState(false);
  const dragDepth = useRef(0);
  const runner = useAgentRunner();
  const composer = useRef<ComposerHandle>(null);
  const [taskError, setTaskError] = useState<string | null>(null);
  const [startingTask, setStartingTask] = useState(false);
  const chat = chats.find((candidate) => candidate.id === openId);
  const weekOf = getWeekOf(shownDate);
  // A task chat's run shows in its chat, not on the home or in another chat.
  const shownInChats = useMemo(
    () =>
      new Set(chats.flatMap((candidate) => candidate.task?.sessionId ?? [])),
    [chats],
  );
  const draftKey = chat?.id ?? HOME_DRAFT;
  const going = chat ? chatGoing(chat) : false;

  const overview = runner.kind === "ready" ? runner.overview : undefined;
  const tasks = overview?.tasks ?? [];
  const runGoing = isAgentRunGoing(runner, snapshot?.sessions ?? []);
  const tasksBlocked =
    runGoing || startingTask ? AGENT_RUN_GOING_REASON : undefined;
  const cli = overview?.clis.find(
    (candidate) => candidate.id === overview.settings.cli,
  );
  const noAgent = overview !== undefined && (!cli || !cli.installed);
  // An older API doesn't say; its refusal then says it as the reply's failure.
  const imagesBlocked =
    cli?.installed && cli.images === false
      ? `${cli.label} can't read images. Pick another agent in Settings › Agents.`
      : undefined;
  const held = attachments[draftKey] ?? [];

  const attach = (files: File[]) => {
    if (imagesBlocked) {
      setNotice(imagesBlocked);
      return;
    }
    setNotice(attachTimesheetImages(draftKey, files));
    composer.current?.focus();
  };
  const hasFiles = (event: DragEvent) =>
    event.dataTransfer.types.includes("Files");

  // The composer takes the focus as the panel opens and on each new chat.
  useEffect(() => {
    composer.current?.focus();
  }, [openId]);

  const startTask = async (task: AgentTaskStatus) => {
    if (startingTask) return;
    setTaskError(null);
    setStartingTask(true);
    try {
      // The run is a chat, which opens.
      await startTaskChat(task, weekOf);
      await refreshAgentRunner();
    } catch (cause) {
      setTaskError(cause instanceof Error ? cause.message : "Unknown error");
    } finally {
      setStartingTask(false);
    }
  };

  const fill = (prompt: string) => {
    editTimesheetDraft(draftKey, prompt);
    requestAnimationFrame(() => composer.current?.focus());
  };

  const newChat = () => {
    openTimesheetChat(null);
    requestAnimationFrame(() => composer.current?.focus());
  };

  return (
    // Images dropped anywhere on the panel join the message.
    <div
      className="agent-panel"
      data-dropping={dropping || undefined}
      onDragEnter={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        dragDepth.current += 1;
        setDropping(true);
      }}
      onDragOver={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }}
      onDragLeave={(event) => {
        if (!hasFiles(event)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDropping(false);
      }}
      onDrop={(event) => {
        if (!hasFiles(event)) return;
        event.preventDefault();
        dragDepth.current = 0;
        setDropping(false);
        attach([...event.dataTransfer.files]);
      }}
    >
      {dropping ? (
        <div className="agent-panel-drop" aria-hidden="true">
          Drop images to send them with your message
        </div>
      ) : null}
      <PanelHeader
        title={chat?.title || "Agent"}
        renderTitle={renderTitle}
        chats={chats}
        snapshot={snapshot}
        openId={openId}
        onClose={onClose}
        onNewChat={newChat}
      />
      <div className="agent-panel-body">
        {chat ? (
          <AgentChatView
            chat={chat}
            snapshot={snapshot}
            actions={actions}
            shownInChats={shownInChats}
            going={going}
            sentImages={sentImages}
            onFollowUp={(text) =>
              void sendTimesheetMessage({
                text,
                context: { weekOf, today: todayIsoDate() },
              })
            }
            onUndo={(actionId, token, kind) =>
              undoReceipt(chat.id, actionId, token, kind)
            }
          />
        ) : (
          <AgentPanelHome
            weekOf={weekOf}
            snapshot={snapshot}
            actions={actions}
            shownInChats={shownInChats}
            chats={chats}
            tasks={tasks}
            {...(tasksBlocked ? { tasksBlocked } : {})}
            onPrompt={fill}
            onStartTask={(task) => void startTask(task)}
            onOpenChat={openTimesheetChat}
          />
        )}
      </div>
      {taskError ? (
        <p role="alert" className="agent-panel-alert">
          {taskError}
        </p>
      ) : null}
      {noAgent ? (
        <p className="agent-panel-alert agent-panel-hint">
          Pick an installed agent in{" "}
          <SettingsLink page="agents" className="agent-link">
            Settings › Agents
          </SettingsLink>{" "}
          to chat.
        </p>
      ) : null}
      <AgentComposer
        ref={composer}
        draft={drafts[draftKey] ?? ""}
        onDraftChange={(text) => editTimesheetDraft(draftKey, text)}
        onSend={(text, context) => {
          setNotice(undefined);
          void sendTimesheetMessage({ text, context });
        }}
        going={going}
        onStop={() => chat && stopTimesheetChat(chat.id)}
        weekOf={weekOf}
        tasks={tasks}
        {...(tasksBlocked ? { tasksBlocked } : {})}
        onStartTask={(task) => void startTask(task)}
        {...(cli?.installed ? { agentLabel: cli.label } : {})}
        placeholder={
          chat ? "Reply, or say what to change…" : "Ask, or say what to change…"
        }
        attachments={held}
        onAttach={attach}
        onRemoveImage={(id) => {
          removeTimesheetImage(draftKey, id);
          setNotice(undefined);
        }}
        {...(imagesBlocked ? { imagesBlocked } : {})}
        {...(notice ? { notice } : {})}
        onNotice={setNotice}
      />
    </div>
  );
}

export function AgentPanel({
  snapshot,
  open,
  onOpenChange,
  actions,
  onSeen,
  shownDate,
}: AgentPanelProps) {
  const narrow = useIsNarrowView();

  useEffect(() => {
    if (open) onSeen();
  }, [open, onSeen]);

  const close = () => onOpenChange(false);

  // Toasts sit left of the docked panel, clear of its composer.
  useEffect(() => {
    if (narrow || !open) return;
    const root = document.documentElement;
    const panel = document.querySelector<HTMLElement>(".agent-side-panel");
    if (!panel) return;
    const place = () =>
      root.style.setProperty(
        "--agent-panel-clearance",
        `${panel.getBoundingClientRect().width}px`,
      );
    place();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(place);
    observer?.observe(panel);
    return () => {
      observer?.disconnect();
      root.style.removeProperty("--agent-panel-clearance");
    };
  }, [narrow, open]);

  if (narrow) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="right"
          // Full width and full height, over the Sheet's 3/4 default.
          className="agent-panel-sheet data-[side=right]:w-full data-[side=right]:sm:max-w-none"
          showCloseButton={false}
          aria-label="Agent"
        >
          <PanelContent
            snapshot={snapshot}
            actions={actions}
            shownDate={shownDate}
            onClose={close}
            renderTitle={(children) => (
              <SheetTitle className="agent-panel-title">{children}</SheetTitle>
            )}
          />
        </SheetContent>
      </Sheet>
    );
  }

  if (!open) return null;
  return (
    <SidePanel
      contentKey="agents"
      widthKey="agents"
      aria-label="Agent"
      className="agent-side-panel"
      contentClassName="agent-side-panel-scroll"
      onKeyDown={(event) => {
        // A menu or popover opened from the panel closes on its own Escape.
        if (
          event.key === "Escape" &&
          !event.defaultPrevented &&
          event.currentTarget.contains(event.target as Node)
        ) {
          close();
        }
      }}
    >
      <PanelContent
        snapshot={snapshot}
        actions={actions}
        shownDate={shownDate}
        onClose={close}
        renderTitle={(children) => (
          <h2 className="agent-panel-title">{children}</h2>
        )}
      />
    </SidePanel>
  );
}
