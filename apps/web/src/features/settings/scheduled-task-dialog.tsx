import { useId, useState, type FormEvent } from "react";
import {
  SCHEDULED_TASK_NAME_MAX,
  SCHEDULED_TASK_PROMPT_MAX,
  type ScheduledTask,
  type ScheduledTaskInput,
} from "@ajour/shared/scheduled-tasks";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Toggle } from "@/components/ui/toggle";
import {
  DEFAULT_SCHEDULED_DAYS,
  WEEK_DAYS,
} from "@/domain/agents/scheduled-tasks";

/** The time a new task offers: the end of a working day. */
const DEFAULT_TIME = "18:00";

/** The computer's own time zone, which a new or edited task runs in. */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/**
 * Add scheduled task, or Edit on a row: a name, the prompt Ajour sends,
 * the time and the days, weekdays by default. Each day is a toggle button
 * named with its full name. Save answers the task, or the refusal it
 * shows in the dialog.
 */
export function ScheduledTaskDialog({
  open,
  task,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  /** The task Edit opened, or undefined for a new one. */
  task?: ScheduledTask;
  onOpenChange: (open: boolean) => void;
  onSave: (input: ScheduledTaskInput) => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        {open ? (
          <ScheduledTaskForm
            // A fresh draft each time the dialog opens on a task.
            key={task?.id ?? "new"}
            task={task}
            onCancel={() => onOpenChange(false)}
            onSave={onSave}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ScheduledTaskForm({
  task,
  onCancel,
  onSave,
}: {
  task?: ScheduledTask;
  onCancel: () => void;
  onSave: (input: ScheduledTaskInput) => Promise<void>;
}) {
  const nameId = useId();
  const promptId = useId();
  const timeId = useId();
  const daysId = useId();
  const [name, setName] = useState(task?.name ?? "");
  const [prompt, setPrompt] = useState(task?.prompt ?? "");
  const [time, setTime] = useState(task?.time ?? DEFAULT_TIME);
  const [days, setDays] = useState<readonly number[]>(
    task?.days ?? DEFAULT_SCHEDULED_DAYS,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggleDay = (day: number, pressed: boolean) =>
    setDays((current) =>
      pressed
        ? [...new Set([...current, day])]
        : current.filter((one) => one !== day),
    );

  /** What keeps the form from saving, in the order of its fields. */
  const refusal = !name.trim()
    ? "Give the task a name."
    : !prompt.trim()
      ? "Write the prompt Ajour sends."
      : !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)
        ? "Pick a time."
        : days.length === 0
          ? "Pick at least one day."
          : "";

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (refusal) {
      setError(refusal);
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave({
        name: name.trim(),
        prompt: prompt.trim(),
        time,
        days: [...days],
        timeZone: localTimeZone(),
      });
    } catch (saveError) {
      setError(
        saveError instanceof Error
          ? saveError.message
          : "Ajour couldn't save the task.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="grid min-w-0 gap-5"
      onSubmit={(event) => void submit(event)}
    >
      <DialogHeader>
        <DialogTitle>
          {task ? "Edit scheduled task" : "Add scheduled task"}
        </DialogTitle>
        <DialogDescription>
          Ajour sends the prompt to your agent at this time, while Ajour runs.
        </DialogDescription>
      </DialogHeader>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={nameId}>Name</Label>
        <Input
          id={nameId}
          value={name}
          maxLength={SCHEDULED_TASK_NAME_MAX}
          placeholder="Daily commits"
          onChange={(event) => setName(event.target.value)}
        />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={promptId}>Prompt</Label>
        <Textarea
          id={promptId}
          value={prompt}
          rows={5}
          maxLength={SCHEDULED_TASK_PROMPT_MAX}
          placeholder="Turn today's commits into entries."
          onChange={(event) => setPrompt(event.target.value)}
        />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={timeId}>Time</Label>
        <Input
          id={timeId}
          type="time"
          className="w-32"
          value={time}
          onChange={(event) => setTime(event.target.value)}
        />
      </div>
      <div className="grid min-w-0 gap-1.5">
        <span id={daysId} className="text-sm font-medium">
          Days
        </span>
        <div
          role="group"
          aria-labelledby={daysId}
          className="flex flex-wrap gap-1.5"
        >
          {WEEK_DAYS.map(({ day, short, name: dayName }) => (
            <Toggle
              key={day}
              variant="outline"
              size="sm"
              aria-label={dayName}
              pressed={days.includes(day)}
              onPressedChange={(pressed) => toggleDay(day, pressed)}
            >
              {short}
            </Toggle>
          ))}
        </div>
      </div>
      <p role="alert" className="min-h-5 text-sm text-destructive">
        {error}
      </p>
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={saving}>
          {task ? "Save" : "Add scheduled task"}
        </Button>
      </DialogFooter>
    </form>
  );
}
