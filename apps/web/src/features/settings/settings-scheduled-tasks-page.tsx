import { useEffect, useState } from "react";
import {
  RiAddLine as Plus,
  RiDeleteBinLine as Trash,
  RiPencilLine as Pencil,
} from "@remixicon/react";
import {
  scheduledTaskAddedBy,
  type ScheduledTask,
  type ScheduledTaskInput,
} from "@ajour/shared/scheduled-tasks";
import { AppPanel, MessagePanel, SettingRow } from "@/components/app-surface";
import { TooltipButton } from "@/components/tooltip-button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { Switch } from "@/components/ui/switch";
import { showErrorToast } from "@/components/ui/toast";
import {
  SCHEDULED_TASK_STARTERS,
  type ScheduledTaskDraft,
} from "@/domain/agents/scheduled-task-starters";
import {
  describeLastRun,
  describeNextRun,
  describeSchedule,
  nextOccurrence,
} from "@/domain/agents/scheduled-tasks";
import { openAgentPanel } from "@/features/agents/agent-bridge-state";
import { useCloseSettings } from "@/features/settings/settings-link";
import {
  addScheduledTask,
  removeScheduledTask,
  updateScheduledTask,
} from "@/lib/app-api";
import {
  holdsScheduledRun,
  putScheduledTask,
  refreshScheduledTasks,
  runScheduledTask,
  setScheduledTasks,
  useScheduledTasks,
} from "@/lib/scheduled-tasks";
import { openTimesheetChat, useTimesheetChats } from "@/lib/timesheet-chats";
import { useNow } from "@/lib/use-now";
import { hasWindowCapture } from "@/lib/window-capture";
import { ScheduledTaskDialog } from "./scheduled-task-dialog";

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "The local API didn't answer.";

/** One task: its name, when it runs, its next and last run, and its controls. */
function ScheduledTaskRow({
  task,
  now,
  chatKept,
  onEdit,
  onOpenChat,
}: {
  task: ScheduledTask;
  now: number;
  /** Whether Recent still keeps the chat of its last run. */
  chatKept: boolean;
  onEdit: () => void;
  onOpenChat: (chatId: string) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const next = task.enabled ? nextOccurrence(task, now) : undefined;
  const lastRun = task.lastRun;
  const running = lastRun?.outcome === "running" || holdsScheduledRun(task.id);
  const chat = lastRun?.chat;
  const addedBy = scheduledTaskAddedBy(task);

  const setEnabled = (enabled: boolean) => {
    setBusy(true);
    void updateScheduledTask(task.id, { enabled })
      .then(putScheduledTask, (error: unknown) =>
        showErrorToast({
          title: `Couldn't ${enabled ? "turn on" : "turn off"} ${task.name}`,
          description: errorText(error),
        }),
      )
      .finally(() => setBusy(false));
  };

  const runNow = () => {
    void runScheduledTask(task, Date.now(), { runNow: true }).then(
      (started) => {
        if (!started) {
          showErrorToast({
            title: `${task.name} is already running`,
          });
        }
      },
      (error: unknown) =>
        showErrorToast({
          title: `Couldn't run ${task.name}`,
          description: errorText(error),
        }),
    );
  };

  const remove = () => {
    void removeScheduledTask(task.id).then(
      setScheduledTasks,
      (error: unknown) =>
        showErrorToast({
          title: `Couldn't remove ${task.name}`,
          description: errorText(error),
        }),
    );
  };

  return (
    <li className="min-w-0">
      <SettingRow
        label={task.name}
        description={
          <span className="flex min-w-0 flex-col">
            <span>
              {describeSchedule(task)}
              {" · "}
              {next !== undefined
                ? `Next: ${describeNextRun(next, now, task.timeZone)}`
                : "Off"}
            </span>
            {lastRun ? (
              <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                <span>Last run: {describeLastRun(lastRun)}</span>
                {chat && chatKept ? (
                  <Button
                    variant="link"
                    size="xs"
                    className="h-auto px-0"
                    onClick={() => onOpenChat(chat)}
                  >
                    Open chat
                  </Button>
                ) : null}
              </span>
            ) : null}
            {addedBy ? <span>Added by {addedBy}</span> : null}
          </span>
        }
      >
        <Switch
          aria-label={`${task.enabled ? "Deactivate" : "Activate"} ${task.name}`}
          checked={task.enabled}
          disabled={busy}
          onCheckedChange={setEnabled}
        />
        <Button variant="outline" size="sm" disabled={running} onClick={runNow}>
          Run now
        </Button>
        <TooltipButton
          label={`Edit ${task.name}`}
          render={<Button variant="ghost" size="icon-sm" onClick={onEdit} />}
        >
          <Pencil />
        </TooltipButton>
        <AlertDialog open={confirming} onOpenChange={setConfirming}>
          <TooltipButton
            label={`Remove ${task.name}`}
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => setConfirming(true)}
              />
            }
          >
            <Trash />
          </TooltipButton>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {task.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                Ajour stops running it. The chats of its past runs stay.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={remove}>
                Remove task
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </SettingRow>
    </li>
  );
}

/**
 * Settings › Scheduled tasks (#1021, #1022), in the desktop app: the
 * prompts Ajour sends to the agent at a time of day, each as a timesheet
 * chat Ajour starts. Each row has its switch, Run now, Edit and Remove,
 * and says when it runs next and how its last run went, with its chat.
 * The local API keeps the tasks, so the page shows what it answers.
 */
export function SettingsScheduledTasksPage() {
  const tasks = useScheduledTasks();
  const { chats } = useTimesheetChats();
  // The next runs move with the clock: once a minute is enough.
  const now = useNow(60_000);
  const closeSettings = useCloseSettings();
  const [dialog, setDialog] = useState<
    | { open: false }
    | { open: true; task?: ScheduledTask; draft?: ScheduledTaskDraft }
  >({ open: false });

  useEffect(() => {
    void refreshScheduledTasks().catch(() => undefined);
  }, []);

  const save = async (input: ScheduledTaskInput) => {
    const editing = dialog.open ? dialog.task : undefined;
    const saved = editing
      ? await updateScheduledTask(editing.id, {
          name: input.name,
          prompt: input.prompt,
          time: input.time,
          days: input.days,
          timeZone: input.timeZone,
          browser: input.browser ?? false,
          ...(input.capture !== undefined ? { capture: input.capture } : {}),
          ...(input.catchUp !== undefined ? { catchUp: input.catchUp } : {}),
        })
      : await addScheduledTask(input);
    putScheduledTask(saved);
    setDialog({ open: false });
  };

  const openChat = (chatId: string) => {
    openTimesheetChat(chatId);
    openAgentPanel();
    void closeSettings();
  };

  return (
    <div className="settings-sections settings-measure">
      <section className="settings-section" aria-labelledby="scheduled-tasks">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <h2
            id="scheduled-tasks"
            className="settings-section-title min-w-0 flex-1"
          >
            Scheduled tasks
          </h2>
          <Button
            variant="outline"
            size="sm"
            onClick={() => setDialog({ open: true })}
          >
            <Plus />
            Add scheduled task
          </Button>
        </div>
        <p className="settings-section-desc">
          Ajour sends each prompt to your agent at its time, as a chat in the
          agent panel. Only while Ajour runs: a time it misses is skipped,
          unless the task runs missed times.
        </p>
        {tasks.kind === "error" ? (
          <MessagePanel tone="warning" role="alert">
            Couldn't read the scheduled tasks.
          </MessagePanel>
        ) : tasks.kind === "ready" && tasks.tasks.length === 0 ? (
          <Empty align="start" className="settings-card">
            <EmptyHeader>
              <EmptyTitle>No scheduled task yet</EmptyTitle>
              <EmptyDescription>
                Add one to have Ajour send a prompt every day, or start from one
                of these.
              </EmptyDescription>
            </EmptyHeader>
            {/* Starters fill the Add dialog, to change before saving (#1025). */}
            <EmptyContent className="flex-row flex-wrap">
              {SCHEDULED_TASK_STARTERS.filter(
                // Only the desktop app reads a desktop app (ADR 0031).
                (starter) => !starter.draft.capture || hasWindowCapture(),
              ).map((starter) => (
                <Button
                  key={starter.id}
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    setDialog({ open: true, draft: starter.draft })
                  }
                >
                  {starter.label}
                </Button>
              ))}
            </EmptyContent>
          </Empty>
        ) : tasks.kind === "ready" ? (
          <AppPanel as="ul" aria-label="Scheduled tasks">
            {tasks.tasks.map((task) => (
              <ScheduledTaskRow
                key={task.id}
                task={task}
                now={now}
                chatKept={chats.some((chat) => chat.id === task.lastRun?.chat)}
                onEdit={() => setDialog({ open: true, task })}
                onOpenChat={openChat}
              />
            ))}
          </AppPanel>
        ) : null}
      </section>
      <ScheduledTaskDialog
        open={dialog.open}
        task={dialog.open ? dialog.task : undefined}
        draft={dialog.open ? dialog.draft : undefined}
        onOpenChange={(open) => {
          if (!open) setDialog({ open: false });
        }}
        onSave={save}
      />
    </div>
  );
}
