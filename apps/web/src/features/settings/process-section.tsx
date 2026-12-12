import { useId } from "react";
import type { ProcessProfile } from "@ajour/shared";
import {
  RiArrowDownLine as MoveDownIcon,
  RiArrowUpLine as MoveUpIcon,
} from "@remixicon/react";
import { TooltipButton } from "@/components/tooltip-button";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@/components/ui/field";
import {
  setTurnedOnProfiles,
  type ProcessScope,
  type ProcessSettings,
} from "@/domain/backlog/process-profiles";

/**
 * The Process section of a backlog connection's form (ADR 0035): the
 * plugin's process profiles, the ones turned on in order, and source
 * projects that follow a list of their own. None is on at first. The form
 * holds the draft; Update connection saves it.
 */
export function ProcessSection({
  profiles,
  value,
  sourceProjects,
  disabled,
  onChange,
}: {
  /** The profiles the connection's plugin ships. */
  profiles: readonly ProcessProfile[];
  value: ProcessSettings | undefined;
  /** The connection's synced source projects, which can override the list. */
  sourceProjects: readonly string[];
  disabled: boolean;
  onChange: (next: ProcessSettings | undefined) => void;
}) {
  const headingId = useId();
  if (profiles.length === 0) return null;
  const overrides = Object.entries(value?.projects ?? {});
  const canOverride = sourceProjects.filter(
    (name) => value?.projects?.[name] === undefined,
  );
  const change = (scope: ProcessScope, ids: readonly string[] | undefined) =>
    onChange(setTurnedOnProfiles(value, scope, ids));

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 border-t border-[var(--border-row)] pt-4"
    >
      <div className="flex flex-col gap-1">
        <h4 id={headingId} className="text-sm font-semibold text-foreground">
          Process
        </h4>
        <p className="text-xs text-muted-foreground">
          How Ajour reads specs, backlog items and subitems from this
          connection. When several are on, a spec follows the first one that
          matches it. Nothing changes in Backlog until you turn one on.
        </p>
      </div>
      <ProfileList
        label="Profiles for this connection"
        profiles={profiles}
        turnedOn={value?.profileIds ?? []}
        disabled={disabled}
        onChange={(ids) => change({}, ids)}
      />
      {overrides.map(([name, ids]) => (
        <div
          key={name}
          className="flex flex-col gap-2 rounded-md border border-[var(--border-row)] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 text-[13px] font-medium break-words text-foreground">
              {name}
            </span>
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              aria-label={`Use the connection's list for ${name}`}
              onClick={() => change({ sourceProjectName: name }, undefined)}
            >
              Use the connection's list
            </Button>
          </div>
          <ProfileList
            label={`Profiles for ${name}`}
            profiles={profiles}
            turnedOn={ids}
            disabled={disabled}
            onChange={(next) => change({ sourceProjectName: name }, next)}
          />
        </div>
      ))}
      {canOverride.length > 0 ? (
        <div>
          <DropdownMenu>
            <DropdownMenuTrigger
              disabled={disabled}
              render={<Button variant="outline" size="sm" />}
            >
              Override for a source project
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-52">
              {canOverride.map((name) => (
                <DropdownMenuItem
                  key={name}
                  // A new override starts from the connection's list.
                  onClick={() =>
                    change({ sourceProjectName: name }, value?.profileIds ?? [])
                  }
                >
                  {name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}
    </section>
  );
}

/**
 * One scope's profiles: those turned on first, in order, each with Move up
 * and Move down, then the rest.
 */
function ProfileList({
  label,
  profiles,
  turnedOn,
  disabled,
  onChange,
}: {
  label: string;
  profiles: readonly ProcessProfile[];
  turnedOn: readonly string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const idBase = useId();
  const on = turnedOn.flatMap((id) => {
    const profile = profiles.find((entry) => entry.id === id);
    return profile ? [profile] : [];
  });
  const off = profiles.filter((profile) => !turnedOn.includes(profile.id));
  // Ids the plugin no longer ships stay in the list, in place.
  const move = (id: string, step: -1 | 1) => {
    const shown = on.map((profile) => profile.id);
    const index = shown.indexOf(id);
    const swapWith = shown[index + step];
    if (swapWith === undefined) return;
    const next = [...turnedOn];
    const from = next.indexOf(id);
    const to = next.indexOf(swapWith);
    next[from] = swapWith;
    next[to] = id;
    onChange(next);
  };

  return (
    <div role="group" aria-label={label} className="flex flex-col gap-3">
      {[...on, ...off].map((profile) => {
        const checked = turnedOn.includes(profile.id);
        const position = on.indexOf(profile);
        const inputId = `${idBase}-${profile.id}`;
        return (
          <Field key={profile.id} orientation="horizontal">
            <Checkbox
              id={inputId}
              aria-label={profile.name}
              checked={checked}
              disabled={disabled}
              onCheckedChange={(next) =>
                onChange(
                  next === true
                    ? [...turnedOn, profile.id]
                    : turnedOn.filter((id) => id !== profile.id),
                )
              }
              className="mt-0.5"
            />
            <FieldContent>
              <FieldLabel htmlFor={inputId}>{profile.name}</FieldLabel>
              {profile.description ? (
                <FieldDescription>{profile.description}</FieldDescription>
              ) : null}
            </FieldContent>
            {checked && on.length > 1 ? (
              <div className="flex shrink-0 items-center">
                <TooltipButton
                  label={`Move ${profile.name} up`}
                  render={<Button variant="ghost" size="icon-sm" />}
                  disabled={disabled || position === 0}
                  onClick={() => move(profile.id, -1)}
                >
                  <MoveUpIcon />
                </TooltipButton>
                <TooltipButton
                  label={`Move ${profile.name} down`}
                  render={<Button variant="ghost" size="icon-sm" />}
                  disabled={disabled || position === on.length - 1}
                  onClick={() => move(profile.id, 1)}
                >
                  <MoveDownIcon />
                </TooltipButton>
              </div>
            ) : null}
          </Field>
        );
      })}
    </div>
  );
}
