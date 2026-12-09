import { useId, useRef, useState, type FormEvent } from "react";
import {
  SCHEDULED_TASK_NAME_MAX,
  SCHEDULED_TASK_PROMPT_MAX,
  scheduledTaskDaysSchema,
  scheduledTaskSchema,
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
  parseTypedTime,
  WEEK_DAYS,
} from "@/domain/agents/scheduled-tasks";

/** The time a new task offers: the end of a working day. */
const DEFAULT_TIME = "18:00";

/** The computer's own time zone, which a new or edited task runs in. */
export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** The message of the first issue a schema found in `value`, if any. */
function problemOf(
  schema: {
    safeParse(value: unknown): {
      success: boolean;
      error?: { issues: { message: string }[] };
    };
  },
  value: unknown,
): string {
  const result = schema.safeParse(value);
  return result.success ? "" : (result.error?.issues[0]?.message ?? "");
}

/** What a new task's form starts with, such as a starter's. */
export type ScheduledTaskDraft = Pick<
  ScheduledTask,
  "name" | "prompt" | "time"
> & { days: readonly number[] };

/**
 * Add scheduled task, or Edit on a row: a name, the prompt Ajour sends,
 * the time, typed as HH:MM as Snooze's custom time is, and the days,
 * weekdays by default. Each day is a toggle button named with its full
 * name. A field the schemas refuse says why beside itself once Save was
 * pressed, and Save answers the task, or the refusal the API gives, shown
 * in the dialog. Editing keeps the task's time zone.
 */
export function ScheduledTaskDialog({
  open,
  task,
  draft,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  /** The task Edit opened, or undefined for a new one. */
  task?: ScheduledTask;
  /** A new task's values, such as a starter's. */
  draft?: ScheduledTaskDraft;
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
            draft={draft}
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
  draft,
  onCancel,
  onSave,
}: {
  task?: ScheduledTask;
  draft?: ScheduledTaskDraft;
  onCancel: () => void;
  onSave: (input: ScheduledTaskInput) => Promise<void>;
}) {
  const nameId = useId();
  const promptId = useId();
  const timeId = useId();
  const daysId = useId();
  const start = task ?? draft;
  const [name, setName] = useState(start?.name ?? "");
  const [prompt, setPrompt] = useState(start?.prompt ?? "");
  const [time, setTime] = useState(start?.time ?? DEFAULT_TIME);
  const [days, setDays] = useState<readonly number[]>(
    start?.days ?? DEFAULT_SCHEDULED_DAYS,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [tried, setTried] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  const daysRef = useRef<HTMLDivElement>(null);

  const toggleDay = (day: number, pressed: boolean) =>
    setDays((current) =>
      pressed
        ? [...new Set([...current, day])]
        : current.filter((one) => one !== day),
    );

  const parsedTime = parseTypedTime(time);
  /** What the schemas refuse, by field, in the order of the form. */
  const problems = {
    name: problemOf(scheduledTaskSchema.shape.name, name),
    prompt: problemOf(scheduledTaskSchema.shape.prompt, prompt),
    time:
      parsedTime === undefined
        ? problemOf(scheduledTaskSchema.shape.time, time.trim())
        : "",
    days: problemOf(scheduledTaskDaysSchema, days),
  };
  /** A problem shows only once Save was pressed. */
  const shown = (field: keyof typeof problems) =>
    tried ? problems[field] : "";
  const nameError = shown("name");
  const promptError = shown("prompt");
  const timeError = shown("time");
  const daysError = shown("days");
  const nameErrorId = useId();
  const promptErrorId = useId();
  const timeErrorId = useId();
  const daysErrorId = useId();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setTried(true);
    const firstInvalid = (
      [
        ["name", nameRef],
        ["prompt", promptRef],
        ["time", timeRef],
        ["days", daysRef],
      ] as const
    ).find(([field]) => problems[field]);
    if (firstInvalid || parsedTime === undefined) {
      const target = firstInvalid?.[1].current;
      if (target instanceof HTMLElement) {
        (target.querySelector<HTMLElement>("button") ?? target).focus();
      }
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave({
        name: name.trim(),
        prompt: prompt.trim(),
        time: parsedTime,
        days: [...days],
        // An edit keeps the zone the task runs in.
        timeZone: task?.timeZone ?? localTimeZone(),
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

  const fieldError = (id: string, message: string) =>
    message ? (
      <p id={id} className="text-sm text-destructive">
        {message}
      </p>
    ) : null;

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
          ref={nameRef}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? nameErrorId : undefined}
          value={name}
          maxLength={SCHEDULED_TASK_NAME_MAX}
          placeholder="Daily commits"
          onChange={(event) => setName(event.target.value)}
        />
        {fieldError(nameErrorId, nameError)}
      </div>
      <div className="grid min-w-0 gap-1.5">
        <Label htmlFor={promptId}>Prompt</Label>
        <Textarea
          id={promptId}
          ref={promptRef}
          aria-invalid={promptError ? true : undefined}
          aria-describedby={promptError ? promptErrorId : undefined}
          value={prompt}
          rows={5}
          maxLength={SCHEDULED_TASK_PROMPT_MAX}
          placeholder="Turn today's commits into entries."
          onChange={(event) => setPrompt(event.target.value)}
        />
        {fieldError(promptErrorId, promptError)}
      </div>
      <div className="grid min-w-0 gap-1.5">
        <span className="text-sm font-medium">Time</span>
        {/* The time typed in place, as Snooze's custom time is. */}
        <div className="composer-chips">
          <div className="composer-chip composer-estimate">
            <label htmlFor={timeId}>At</label>
            <input
              id={timeId}
              ref={timeRef}
              aria-label="Time"
              aria-invalid={timeError ? true : undefined}
              aria-describedby={timeError ? timeErrorId : undefined}
              className="composer-estimate-input composer-time-input"
              inputMode="numeric"
              autoComplete="off"
              placeholder="18:00"
              value={time}
              onChange={(event) => setTime(event.target.value)}
            />
          </div>
        </div>
        {fieldError(timeErrorId, timeError)}
      </div>
      <div className="grid min-w-0 gap-1.5">
        <span id={daysId} className="text-sm font-medium">
          Days
        </span>
        <div
          ref={daysRef}
          role="group"
          aria-labelledby={daysId}
          aria-invalid={daysError ? true : undefined}
          aria-describedby={daysError ? daysErrorId : undefined}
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
        {fieldError(daysErrorId, daysError)}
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
