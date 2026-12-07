import { useEffect, useState } from "react";
import { AppPanel, SettingRow } from "@/components/app-surface";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type {
  TimeRoundingSettings,
  WeeklyCapacityTargets,
} from "@/domain/local-state";
import {
  DAY_CAPACITY_LIMIT,
  formatClockDuration,
  formatDurationHoursInput,
  readDurationInput,
} from "@/domain/time/duration";
import { getTimeRounding } from "@/domain/time/time-rounding";
import {
  computePaceRange,
  getPaceTolerancePercent,
} from "@/domain/time/week-pace";
import {
  describeTimeRoundingSamples,
  TimeRoundingMinimumSelect,
  TimeRoundingSelect,
} from "@/features/time/time-rounding-fields";
import { useUserPreferences } from "@/lib/local-hooks";
import { localStore } from "@/lib/local-store";
import { useNumberDraft } from "@/lib/number-draft";
import { getIsoWeekDates, todayIsoDate } from "@/lib/utils";

const CAPACITY_DAYS: Array<{
  key: keyof WeeklyCapacityTargets;
  label: string;
}> = [
  { key: "monday", label: "Monday" },
  { key: "tuesday", label: "Tuesday" },
  { key: "wednesday", label: "Wednesday" },
  { key: "thursday", label: "Thursday" },
  { key: "friday", label: "Friday" },
  { key: "saturday", label: "Saturday" },
  { key: "sunday", label: "Sunday" },
];

/**
 * A weekday's capacity target. Enter or leaving the field saves it. Hours it
 * can't read, or more than 24:00, keep the typed text with a message under it.
 */
function CapacityInput({
  label,
  value,
  onCommit,
}: {
  label: string;
  value: number;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(() => formatDurationHoursInput(value));
  const [error, setError] = useState<string | null>(null);
  const id = `capacity-${label.toLowerCase()}`;
  const errorId = `${id}-error`;

  useEffect(() => {
    setDraft(formatDurationHoursInput(value));
    setError(null);
  }, [value]);

  function commit(text: string) {
    if (!text.trim()) {
      setDraft(formatDurationHoursInput(value));
      setError(null);
      return;
    }
    const typed = readDurationInput(text, DAY_CAPACITY_LIMIT);
    if (!typed.ok) {
      setError(typed.error);
      return;
    }
    setError(null);
    setDraft(formatDurationHoursInput(typed.durationMs));
    if (typed.durationMs !== value) onCommit(typed.durationMs);
  }

  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        className="settings-time-input font-mono"
        value={draft}
        // The format to type, as every hours field shows it.
        placeholder="0:00"
        // A text keyboard: a numeric keypad has no ":" or "h" for "7:30" or "7h30".
        inputMode="text"
        autoComplete="off"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => {
          setDraft(event.target.value);
          setError(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault();
            commit(event.currentTarget.value);
          }
        }}
        onBlur={(event) => commit(event.target.value)}
      />
      {error ? (
        <span id={errorId} className="field-error">
          {error}
        </span>
      ) : null}
    </Field>
  );
}

/**
 * Settings > Time: the weekday targets, the warnings they drive, and how
 * each entry's time rounds.
 */
export function SettingsTimePage() {
  const preferences = useUserPreferences();
  const today = todayIsoDate();
  const paceRange = computePaceRange({
    weekDates: getIsoWeekDates(today),
    today,
    capacityTargets: preferences.weeklyCapacityTargets,
    tolerancePercent: getPaceTolerancePercent(preferences),
  });
  // Saves each valid keystroke, so the range under the field follows the
  // typed percent (council round 21).
  const paceToleranceDraft = useNumberDraft({
    value: getPaceTolerancePercent(preferences),
    rule: {
      min: 0,
      max: 100,
      integer: true,
      message: "Enter a whole percent from 0 to 100.",
    },
    live: true,
    onCommit: (paceTolerancePercent) =>
      localStore.setUserPreferences({ paceTolerancePercent }),
  });
  const timeRounding = getTimeRounding(preferences);
  const setTimeRounding = (change: Partial<TimeRoundingSettings>) =>
    localStore.setUserPreferences({
      timeRounding: { ...timeRounding, ...change },
    });
  const roundingSamples = describeTimeRoundingSamples(timeRounding);

  return (
    <div className="settings-sections settings-measure">
      <section className="settings-section">
        <h2 className="settings-section-title">Capacity</h2>
        <p className="settings-section-desc">
          The hours you plan to work each weekday.
        </p>

        <AppPanel>
          <div className="grid grid-cols-2 gap-3 desktop:grid-cols-4 desktop:xl:grid-cols-7">
            {CAPACITY_DAYS.map((day) => (
              <CapacityInput
                key={day.key}
                label={day.label}
                value={preferences.weeklyCapacityTargets[day.key]}
                onCommit={(value) =>
                  localStore.setUserPreferences({
                    weeklyCapacityTargets: {
                      ...preferences.weeklyCapacityTargets,
                      [day.key]: value,
                    },
                  })
                }
              />
            ))}
          </div>
          <SettingRow
            label="Hide non-working days"
            labelFor="hide-non-working-days"
            description="Hide zero-capacity days in Time. Their logged hours still count in weekly totals."
          >
            <Switch
              id="hide-non-working-days"
              checked={preferences.hideNonWorkingDays === true}
              onCheckedChange={(checked) =>
                localStore.setUserPreferences({ hideNonWorkingDays: checked })
              }
            />
          </SettingRow>
        </AppPanel>
      </section>

      <section className="settings-section">
        <h2 className="settings-section-title">Warnings</h2>
        <p className="settings-section-desc">
          Which capacity warnings Ajour shows.
        </p>

        <AppPanel>
          <SettingRow
            label="Over-capacity warning"
            labelFor="warn-over-capacity"
            description="Warn when a day exceeds 150% of its target or a week exceeds its target."
          >
            <Switch
              id="warn-over-capacity"
              checked={preferences.warnWhenOverCapacity}
              onCheckedChange={(checked) =>
                localStore.setUserPreferences({
                  warnWhenOverCapacity: checked,
                })
              }
            />
          </SettingRow>
          <SettingRow
            label="Under-target submit warning"
            labelFor="warn-under-capacity"
            description="Ask for confirmation before submitting a week below target."
          >
            <Switch
              id="warn-under-capacity"
              checked={preferences.warnWhenSubmittingUnderCapacity}
              onCheckedChange={(checked) =>
                localStore.setUserPreferences({
                  warnWhenSubmittingUnderCapacity: checked,
                })
              }
            />
          </SettingRow>
          <SettingRow
            label="Pace tolerance"
            labelFor="pace-tolerance"
            description="Ask before submitting when the time logged is this far from the targets through today. Going over the week's target always asks."
          >
            {/* The unit sits in the field, so the value reads alone
                (council round 12); the range it allows today sits under it,
                from the user's own targets (council round 21). */}
            <div className="flex flex-col items-start gap-1 desktop:items-end">
              <div className="relative w-20">
                <Input
                  id="pace-tolerance"
                  aria-describedby={
                    paceRange.targetMs ? "pace-range" : undefined
                  }
                  type="number"
                  min={0}
                  max={100}
                  step={5}
                  className="w-20 pr-6"
                  {...paceToleranceDraft.inputProps}
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-xs text-muted-foreground"
                >
                  %
                </span>
              </div>
              {paceToleranceDraft.error ? (
                <p
                  role="alert"
                  className="max-w-36 text-left text-xs text-destructive desktop:text-right"
                >
                  {paceToleranceDraft.error}
                </p>
              ) : null}
              {paceRange.targetMs ? (
                <p
                  id="pace-range"
                  // Names the period, so the range never reads as today's
                  // hours alone (council round 22).
                  className="max-w-36 text-left text-xs text-[var(--text-secondary)] tabular-nums desktop:text-right"
                >
                  Week through today: {formatClockDuration(paceRange.lowMs)}–
                  {formatClockDuration(paceRange.highMs)}
                </p>
              ) : null}
            </div>
          </SettingRow>
        </AppPanel>
      </section>

      <section className="settings-section">
        <h2 className="settings-section-title">Rounding</h2>

        <AppPanel>
          <SettingRow
            label="Rounding"
            labelFor="time-rounding"
            description="How each entry's time saves and commits. Ajour keeps the exact time, so a change re-rounds the weeks not submitted yet."
          >
            <div className="flex flex-col items-start gap-1 desktop:items-end">
              <TimeRoundingSelect
                id="time-rounding"
                rule={timeRounding}
                onChange={(rule) => {
                  if (rule) setTimeRounding(rule);
                }}
              />
              {roundingSamples ? (
                <p className="text-left text-xs text-[var(--text-secondary)] tabular-nums desktop:text-right">
                  {roundingSamples}
                </p>
              ) : null}
            </div>
          </SettingRow>
          <SettingRow
            label="Minimum per entry"
            labelFor="time-rounding-minimum"
            description="A shorter entry saves as this. An empty entry stays empty."
          >
            <TimeRoundingMinimumSelect
              id="time-rounding-minimum"
              minimumMinutes={timeRounding.minimumMinutes}
              onChange={(minimumMinutes) => setTimeRounding({ minimumMinutes })}
            />
          </SettingRow>
          <SettingRow
            label="Round typed hours too"
            labelFor="round-typed-hours"
            description="Hours typed in an entry, and those from agents, imports, calendar suggestions and time sync, round the same way. Off, they stay as given."
          >
            <Switch
              id="round-typed-hours"
              checked={timeRounding.roundTypedHours}
              onCheckedChange={(roundTypedHours) =>
                setTimeRounding({ roundTypedHours })
              }
            />
          </SettingRow>
        </AppPanel>
      </section>
    </div>
  );
}
