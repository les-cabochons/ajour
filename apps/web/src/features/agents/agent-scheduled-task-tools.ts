import { appControlToolInputSchemas } from "@ajour/shared/agent-tools";
import { AgentToolRefusal } from "@/domain/agents/agent-tool-refusal";
import type { AgentWriteOutcome } from "@/features/agents/agent-write-tools";
import {
  hasScheduledTasks,
  holdsScheduledRun,
  refreshScheduledTasks,
  runScheduledTask,
} from "@/lib/scheduled-tasks";

/*
 * run_scheduled_task (#1163), an app control tool (ADR 0042): Run now on a
 * row of Settings › Scheduled tasks, through the same `runScheduledTask`.
 * It runs an off task, as Run now does, and is refused while the task runs,
 * when Run now is off. The run is its own chat: it waits while the agent
 * is busy, so a run a chat asks for starts at the scheduler's next tick
 * once that chat's reply ends (ADR 0030). Edit and the switch are the local
 * API's edit_scheduled_task, since the API keeps the tasks.
 */

const NO_SUCH_TASK =
  "Ajour has no scheduled task with that id. Call list_scheduled_tasks for the ids.";

/** Runs the task now, as Run now does, with no Undo: its chat is the run. */
export async function runScheduledTaskTool(
  rawInput: unknown,
): Promise<AgentWriteOutcome> {
  const { id } = appControlToolInputSchemas.run_scheduled_task.parse(rawInput);
  // Only the desktop app ticks the runs that wait (ADR 0030).
  if (!hasScheduledTasks()) {
    throw new AgentToolRefusal(
      "Scheduled tasks run only in Ajour's desktop app.",
    );
  }
  const task = (await refreshScheduledTasks()).find(
    (candidate) => candidate.id === id,
  );
  if (!task) throw new AgentToolRefusal(NO_SUCH_TASK);
  // Settings' words when Run now finds a run going.
  const alreadyRunning = `${task.name} is already running.`;
  if (task.lastRun?.outcome === "running" || holdsScheduledRun(task.id)) {
    throw new AgentToolRefusal(alreadyRunning);
  }
  const started = await runScheduledTask(task, Date.now(), { runNow: true });
  if (!started) throw new AgentToolRefusal(alreadyRunning);
  return {
    output: {
      id: task.id,
      name: task.name,
      chatId: started.chatId,
      run: started.run,
      ...(started.reason ? { reason: started.reason } : {}),
    },
    undoToken: null,
    action:
      started.run === "ended"
        ? `Couldn't start ${task.name}${started.reason ? ` · ${started.reason}` : ""}`
        : `Started ${task.name}`,
    objectId: task.id,
    objectTitle: task.name,
    undoSubject: "scheduled task",
    chat: started.chatId,
  };
}
