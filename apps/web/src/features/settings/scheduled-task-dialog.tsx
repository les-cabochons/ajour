import {
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  RiArrowDownSLine as ChevronDown,
  RiWindowLine as WindowIcon,
} from "@remixicon/react";
import {
  DEFAULT_CATCH_UP,
  formatScheduledKeys,
  parseScheduledKeys,
  SCHEDULED_CAPTURE_MATCH_MAX,
  SCHEDULED_CATCH_UP_MAX,
  SCHEDULED_TASK_NAME_MAX,
  SCHEDULED_TASK_PROMPT_MAX,
  scheduledTaskCaptureSchema,
  scheduledTaskCatchUpSchema,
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  applyKeyRecording,
  recordKey,
} from "@/domain/agents/scheduled-key-recording";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { TimeField } from "@/components/ui/time-field";
import { Toggle } from "@/components/ui/toggle";
import type { ScheduledTaskDraft } from "@/domain/agents/scheduled-task-starters";
import {
  captureMatchOf,
  DEFAULT_SCHEDULED_DAYS,
  parseTypedTime,
  WEEK_DAYS,
} from "@/domain/agents/scheduled-tasks";
import {
  chooseCaptureApp,
  hasWindowCapture,
  listCaptureWindows,
} from "@/lib/window-capture";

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

/**
 * Add scheduled task, or Edit on a row: a name, the prompt Ajour sends,
 * the time, typed as HH:MM as Snooze's custom time is, and the days,
 * weekdays by default. Each day is a toggle button named with its full
 * name. A field the schemas refuse says why beside itself once Save was
 * pressed, and Save answers the task, or the refusal the API gives, shown
 * in the dialog. Editing keeps the task's time zone. Run missed times
 * (#1158) says whether a time Ajour missed while it was closed runs late,
 * how many and how far back. Use the browser and Read a desktop app
 * (#1025) say what each run may read; a starter fills a new task's fields
 * (`draft`).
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
            draft={task ? undefined : draft}
            onCancel={() => onOpenChange(false)}
            onSave={onSave}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Keys Ajour presses in the app's window (#1046), first or after: a field
 * that records each press the user makes in it (#1061), with its help line,
 * and its error under it once Save was pressed. Backspace removes the last
 * press and Delete clears them; Tab, Shift+Tab and Enter keep their own
 * jobs. Escape is recorded, and the dialog stays open.
 */
function KeysField({
  label,
  help,
  value,
  onChange,
  error,
  inputRef,
}: {
  label: string;
  help: ReactNode;
  value: string;
  onChange: (value: string) => void;
  error: string;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const id = useId();
  const helpId = useId();
  const errorId = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        ref={inputRef}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${helpId} ${errorId}` : helpId}
        value={value}
        autoComplete="off"
        spellCheck={false}
        placeholder="Press the keys"
        // Typed text never lands: each key pressed is recorded instead.
        onChange={() => undefined}
        onPaste={(event) => event.preventDefault()}
        onDrop={(event) => event.preventDefault()}
        onKeyDown={(event) => {
          const recording = recordKey(event);
          if (recording.kind === "browser") return;
          event.preventDefault();
          // Escape is a key to press: the dialog stays open.
          event.stopPropagation();
          const next = applyKeyRecording(value, recording);
          if (next !== value) onChange(next);
        }}
      />
      <p id={helpId} className="text-sm text-muted-foreground">
        {help}
      </p>
      {error ? (
        <p id={errorId} className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** A path's last part, as the dialog names the app it starts. */
const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

/**
 * Pick an open window: the windows open now, by title and app icon. A
 * window picked fills the title's words and the app.
 */
function WindowPicker({ onPick }: { onPick: (title: string) => void }) {
  const [windows, setWindows] = useState<
    { title: string; icon?: string }[] | "loading" | "error"
  >("loading");
  const load = (open: boolean) => {
    if (!open) return;
    setWindows("loading");
    listCaptureWindows().then(setWindows, () => setWindows("error"));
  };
  return (
    <DropdownMenu onOpenChange={load}>
      <DropdownMenuTrigger
        render={<Button type="button" variant="outline" size="sm" />}
      >
        <WindowIcon aria-hidden />
        Pick an open window
        <ChevronDown data-icon="inline-end" aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        className="max-h-72 w-auto max-w-[min(28rem,calc(100vw-2rem))]"
        aria-label="Open windows"
      >
        {windows === "loading" ? (
          <DropdownMenuItem disabled>
            Reading the open windows…
          </DropdownMenuItem>
        ) : windows === "error" ? (
          <DropdownMenuItem disabled>
            Couldn't read the open windows.
          </DropdownMenuItem>
        ) : windows.length === 0 ? (
          <DropdownMenuItem disabled>No window is open.</DropdownMenuItem>
        ) : (
          windows.map((window, index) => (
            <DropdownMenuItem
              key={`${index}-${window.title}`}
              onClick={() => onPick(window.title)}
            >
              {window.icon ? (
                <img src={window.icon} alt="" className="size-4 shrink-0" />
              ) : (
                <WindowIcon aria-hidden />
              )}
              <span className="min-w-0 truncate">{window.title}</span>
            </DropdownMenuItem>
          ))
        )}
      </DropdownMenuContent>
    </DropdownMenu>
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
  const catchUpId = useId();
  const catchUpHelpId = useId();
  const catchUpLimitsHelpId = useId();
  const catchUpRunsId = useId();
  const catchUpDaysId = useId();
  const catchUpRunsErrorId = useId();
  const catchUpDaysErrorId = useId();
  const browserId = useId();
  const browserHelpId = useId();
  const readsAppId = useId();
  const readsAppHelpId = useId();
  const windowId = useId();
  const appId = useId();
  const windowErrorId = useId();
  const [name, setName] = useState(task?.name ?? draft?.name ?? "");
  const [prompt, setPrompt] = useState(task?.prompt ?? draft?.prompt ?? "");
  const [browser, setBrowser] = useState(
    task?.browser ?? draft?.browser ?? false,
  );
  // Only the desktop app reads a desktop app (ADR 0031): elsewhere the
  // switch is hidden, a starter's app is dropped, and an edit keeps the
  // task's own as it is.
  const captureShown = hasWindowCapture();
  const initialCapture = task
    ? task.capture
    : captureShown
      ? draft?.capture
      : undefined;
  const [readsApp, setReadsApp] = useState(initialCapture !== undefined);
  const [captureWindow, setCaptureWindow] = useState(
    initialCapture?.window ?? "",
  );
  const [captureApp, setCaptureApp] = useState(initialCapture?.app ?? "");
  const [launch, setLaunch] = useState(initialCapture?.launch);
  const [launchError, setLaunchError] = useState("");
  // Keys Ajour presses in the app's window before reading it, and after it
  // to put the app back (#1046). Cmd is read only on macOS.
  const onMac = window.ajourDesktop?.runtime?.platform === "darwin";
  const [keysText, setKeysText] = useState(
    formatScheduledKeys(initialCapture?.keys ?? []),
  );
  const keysRef = useRef<HTMLInputElement>(null);
  const parsedKeys = parseScheduledKeys(keysText, { mac: onMac });
  const [keysAfterText, setKeysAfterText] = useState(
    formatScheduledKeys(initialCapture?.keysAfter ?? []),
  );
  const keysAfterRef = useRef<HTMLInputElement>(null);
  const parsedKeysAfter = parseScheduledKeys(keysAfterText, { mac: onMac });
  const startWithId = useId();
  const launchNameId = useId();
  const launchErrorId = useId();
  const [time, setTime] = useState(task?.time ?? draft?.time ?? DEFAULT_TIME);
  const [days, setDays] = useState<readonly number[]>(
    task?.days ?? draft?.days ?? DEFAULT_SCHEDULED_DAYS,
  );
  // Run missed times (#1158): off for a new task, 1 run of 7 days once on.
  const [catchUpOn, setCatchUpOn] = useState(task?.catchUp !== undefined);
  const [catchUpRuns, setCatchUpRuns] = useState(
    String(task?.catchUp?.runs ?? DEFAULT_CATCH_UP.runs),
  );
  const [catchUpDays, setCatchUpDays] = useState(
    String(task?.catchUp?.days ?? DEFAULT_CATCH_UP.days),
  );
  const catchUpRunsRef = useRef<HTMLInputElement>(null);
  const catchUpDaysRef = useRef<HTMLInputElement>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [tried, setTried] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const timeRef = useRef<HTMLInputElement>(null);
  const daysRef = useRef<HTMLDivElement>(null);
  const windowRef = useRef<HTMLInputElement>(null);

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
    catchUpRuns: catchUpOn
      ? problemOf(scheduledTaskCatchUpSchema.shape.runs, Number(catchUpRuns))
      : "",
    catchUpDays: catchUpOn
      ? problemOf(scheduledTaskCatchUpSchema.shape.days, Number(catchUpDays))
      : "",
    window: readsApp
      ? problemOf(scheduledTaskCaptureSchema.shape.window, captureWindow)
      : "",
    keys: readsApp && "error" in parsedKeys ? parsedKeys.error : "",
    keysAfter:
      readsApp && "error" in parsedKeysAfter ? parsedKeysAfter.error : "",
  };
  /** A problem shows only once Save was pressed. */
  const shown = (field: keyof typeof problems) =>
    tried ? problems[field] : "";
  const nameError = shown("name");
  const promptError = shown("prompt");
  const timeError = shown("time");
  const daysError = shown("days");
  const catchUpRunsError = shown("catchUpRuns");
  const catchUpDaysError = shown("catchUpDays");
  const windowError = shown("window");
  const keysError = shown("keys");
  const keysAfterError = shown("keysAfter");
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
        ["catchUpRuns", catchUpRunsRef],
        ["catchUpDays", catchUpDaysRef],
        ["window", windowRef],
        ["keys", keysRef],
        ["keysAfter", keysAfterRef],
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
        ...(catchUpOn
          ? {
              catchUp: {
                runs: Number(catchUpRuns),
                days: Number(catchUpDays),
              },
            }
          : task?.catchUp
            ? { catchUp: null }
            : {}),
        browser,
        ...(readsApp
          ? {
              capture: {
                window: captureWindow.trim(),
                ...(captureApp.trim() ? { app: captureApp.trim() } : {}),
                ...(launch ? { launch } : {}),
                ...("keys" in parsedKeys && parsedKeys.keys.length > 0
                  ? { keys: parsedKeys.keys }
                  : {}),
                ...("keys" in parsedKeysAfter && parsedKeysAfter.keys.length > 0
                  ? { keysAfter: parsedKeysAfter.keys }
                  : {}),
              },
            }
          : task?.capture
            ? { capture: null }
            : {}),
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

  const chooseLaunch = () => {
    setLaunchError("");
    chooseCaptureApp().then(
      (chosen) => {
        if (chosen) setLaunch(chosen);
      },
      (chooseError: unknown) =>
        setLaunchError(
          chooseError instanceof Error
            ? chooseError.message
            : "Ajour couldn't open the file dialog.",
        ),
    );
  };

  const pickWindow = (title: string) => {
    const match = captureMatchOf(title);
    setCaptureWindow(match.window);
    setCaptureApp(match.app ?? "");
  };

  const fieldError = (id: string, message: string) =>
    message ? (
      <p id={id} className="text-sm text-destructive">
        {message}
      </p>
    ) : null;

  return (
    <form
      // The dialog says beside each field why it can't be saved, as for the
      // numbers of Run missed times, so the browser's own checks stay out.
      noValidate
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
        {/* Typed in place, or picked from a list every 30 minutes (#1045). */}
        <div className="composer-chips">
          <div className="composer-chip composer-estimate">
            <label htmlFor={timeId}>At</label>
            <TimeField
              id={timeId}
              ref={timeRef}
              aria-label="Time"
              aria-invalid={timeError ? true : undefined}
              aria-describedby={timeError ? timeErrorId : undefined}
              className="composer-estimate-input composer-time-input"
              placeholder="18:00"
              chevron
              value={time}
              onChange={setTime}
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
      <div className="grid min-w-0 gap-3">
        <div className="flex min-w-0 items-start justify-between gap-3">
          <div className="grid min-w-0 gap-0.5">
            <Label htmlFor={catchUpId}>Run missed times</Label>
            <p id={catchUpHelpId} className="text-sm text-muted-foreground">
              When Ajour was closed at the task's time, it runs the task once
              Ajour opens, for the day it was due. Off, a missed time is
              skipped.
            </p>
          </div>
          <Switch
            id={catchUpId}
            aria-describedby={catchUpHelpId}
            checked={catchUpOn}
            onCheckedChange={setCatchUpOn}
          />
        </div>
        {catchUpOn ? (
          <div className="grid min-w-0 gap-1.5">
            <div className="flex min-w-0 flex-wrap gap-3">
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={catchUpRunsId}>Missed times to run</Label>
                <Input
                  id={catchUpRunsId}
                  ref={catchUpRunsRef}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={SCHEDULED_CATCH_UP_MAX}
                  step={1}
                  className="w-20"
                  aria-invalid={catchUpRunsError ? true : undefined}
                  aria-describedby={
                    catchUpRunsError
                      ? `${catchUpRunsErrorId} ${catchUpLimitsHelpId}`
                      : catchUpLimitsHelpId
                  }
                  value={catchUpRuns}
                  onChange={(event) => setCatchUpRuns(event.target.value)}
                />
              </div>
              <div className="grid min-w-0 gap-1.5">
                <Label htmlFor={catchUpDaysId}>Days back</Label>
                <Input
                  id={catchUpDaysId}
                  ref={catchUpDaysRef}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={SCHEDULED_CATCH_UP_MAX}
                  step={1}
                  className="w-20"
                  aria-invalid={catchUpDaysError ? true : undefined}
                  aria-describedby={
                    catchUpDaysError
                      ? `${catchUpDaysErrorId} ${catchUpLimitsHelpId}`
                      : catchUpLimitsHelpId
                  }
                  value={catchUpDays}
                  onChange={(event) => setCatchUpDays(event.target.value)}
                />
              </div>
            </div>
            {fieldError(catchUpRunsErrorId, catchUpRunsError)}
            {fieldError(catchUpDaysErrorId, catchUpDaysError)}
            <p
              id={catchUpLimitsHelpId}
              className="text-sm text-muted-foreground"
            >
              Ajour runs the latest missed times, oldest first, one after the
              other. A missed time older than the days back never runs.
            </p>
          </div>
        ) : null}
      </div>
      <div className="flex min-w-0 items-start justify-between gap-3">
        <div className="grid min-w-0 gap-0.5">
          <Label htmlFor={browserId}>Use the browser</Label>
          <p id={browserHelpId} className="text-sm text-muted-foreground">
            The agent can open web pages in Chrome, such as your web mail and
            calendar, as a plugin's agent task does.
          </p>
        </div>
        <Switch
          id={browserId}
          aria-describedby={browserHelpId}
          checked={browser}
          onCheckedChange={setBrowser}
        />
      </div>
      {captureShown ? (
        <div className="grid min-w-0 gap-3">
          <div className="flex min-w-0 items-start justify-between gap-3">
            <div className="grid min-w-0 gap-0.5">
              <Label htmlFor={readsAppId}>Read a desktop app</Label>
              <p id={readsAppHelpId} className="text-sm text-muted-foreground">
                At each run, Ajour brings up the app's window and sends a
                screenshot of that window only with the prompt. The agent reads
                the screenshot. Ajour presses only the keys you set, and the
                agent never clicks or types. A locked screen fails the run.
                Leave the app on its calendar view for the best result.
              </p>
            </div>
            <Switch
              id={readsAppId}
              aria-describedby={readsAppHelpId}
              checked={readsApp}
              onCheckedChange={setReadsApp}
            />
          </div>
          {readsApp ? (
            <div className="grid min-w-0 gap-3">
              <WindowPicker onPick={pickWindow} />
              <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor={windowId}>Window title holds</Label>
                  <Input
                    id={windowId}
                    ref={windowRef}
                    aria-invalid={windowError ? true : undefined}
                    aria-describedby={windowError ? windowErrorId : undefined}
                    value={captureWindow}
                    maxLength={SCHEDULED_CAPTURE_MATCH_MAX}
                    placeholder="Calendar"
                    onChange={(event) => setCaptureWindow(event.target.value)}
                  />
                  {fieldError(windowErrorId, windowError)}
                </div>
                <div className="grid min-w-0 gap-1.5">
                  <Label htmlFor={appId}>App</Label>
                  <Input
                    id={appId}
                    value={captureApp}
                    maxLength={SCHEDULED_CAPTURE_MATCH_MAX}
                    placeholder="Outlook"
                    onChange={(event) => setCaptureApp(event.target.value)}
                  />
                </div>
              </div>
              <div
                role="group"
                aria-labelledby={startWithId}
                className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5"
              >
                <span id={startWithId} className="text-sm font-medium">
                  Start it with
                </span>
                <span
                  id={launchNameId}
                  className="min-w-0 truncate text-sm text-muted-foreground"
                  title={launch}
                >
                  {launch ? fileName(launch) : "Not set"}
                </span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-describedby={
                    launchError
                      ? `${launchNameId} ${launchErrorId}`
                      : launchNameId
                  }
                  onClick={chooseLaunch}
                >
                  {launch ? "Change" : "Choose app"}
                </Button>
                {launch ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setLaunch(undefined)}
                  >
                    Remove
                  </Button>
                ) : null}
              </div>
              {launchError ? (
                <p
                  id={launchErrorId}
                  role="alert"
                  className="text-sm text-destructive"
                >
                  {launchError}
                </p>
              ) : null}
              <KeysField
                label="Keys to press first"
                help="Press up to 5 keys Ajour presses in the app's window before reading it, such as Ctrl+2 for Outlook's calendar. Backspace removes the last, Delete clears them."
                value={keysText}
                onChange={setKeysText}
                error={keysError}
                inputRef={keysRef}
              />
              <KeysField
                label="Keys to press after"
                help="Press up to 5 keys Ajour presses after reading the window, to put the app back, such as Ctrl+1 for Outlook's Mail. Backspace removes the last, Delete clears them."
                value={keysAfterText}
                onChange={setKeysAfterText}
                error={keysAfterError}
                inputRef={keysAfterRef}
              />
            </div>
          ) : null}
        </div>
      ) : null}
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
