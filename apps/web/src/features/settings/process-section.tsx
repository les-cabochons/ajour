import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { BacklogPerson, ProcessProfile } from "@ajour/shared";
import {
  RiArrowDownLine as MoveDownIcon,
  RiArrowUpLine as MoveUpIcon,
  RiCloseLine as RemoveIcon,
  RiMoreLine as MoreIcon,
} from "@remixicon/react";
import { PersonCombobox } from "@/components/person-combobox";
import { TooltipButton } from "@/components/tooltip-button";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Chip } from "@/components/ui/chip";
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
  copiesThePluginChanged,
  copyProfile,
  copyStatus,
  deleteCopy,
  editCopy,
  isCopyId,
  keepCopy,
  listedProfiles,
  moveTurnedOnProfile,
  projectOverride,
  resetCopy,
  setAgentAccounts,
  setTurnedOnProfiles,
  turnProfile,
  type ProcessScope,
  type ProcessSettings,
} from "@/domain/backlog/process-profiles";
import { useHoverOrFocusWithin } from "@/lib/use-hover-or-focus-within";
import { ProcessCopyCompare, ProcessCopyEditor } from "./process-copy-dialogs";

/**
 * The Process section of a backlog connection's form (ADR 0035): the
 * plugin's process profiles, the ones turned on in order, and source
 * projects that follow a list of their own. None is on at first. A profile
 * can be copied to edit it (#1089): the copy is marked Customized, with
 * Reset, and says when the plugin's version changes. The connection's
 * agent accounts (ADR 0033) are picked from the tracker's people. The form
 * holds the draft; Update connection saves it.
 */
export function ProcessSection({
  profiles,
  value,
  sourceProjects,
  agentAccounts,
  focused = false,
  disabled,
  onChange,
}: {
  /**
   * Agent accounts, for a plugin that assigns: `search` finds the
   * tracker's people, and is absent until a synced item can search from.
   */
  agentAccounts?: { search?: (query: string) => Promise<BacklogPerson[]> };
  /** Scrolls the section into view and focuses its heading, as Backlog's link asks. */
  focused?: boolean;
  /** The profiles the connection's plugin ships. */
  profiles: readonly ProcessProfile[];
  value: ProcessSettings | undefined;
  /** The connection's synced source projects, which can override the list. */
  sourceProjects: readonly string[];
  disabled: boolean;
  onChange: (next: ProcessSettings | undefined) => void;
}) {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const [editing, setEditing] = useState<string>();
  useEffect(() => {
    if (!focused) return;
    heading.current?.scrollIntoView({ block: "start" });
    heading.current?.focus({ preventScroll: true });
  }, [focused]);
  const [comparing, setComparing] = useState<string>();
  // Copies stay reachable after the plugin drops its last profile.
  if (profiles.length === 0 && (value?.copies ?? []).length === 0) return null;
  const listed = listedProfiles(profiles, value);
  const copyOf = (id: string | undefined) =>
    id === undefined
      ? undefined
      : value?.copies?.find((copy) => copy.profile.id === id);
  const statusOf = (id: string) =>
    value && copyOf(id) ? copyStatus(value, id, profiles) : undefined;
  const compared = comparing ? statusOf(comparing) : undefined;

  const copyAndEdit = (from: string) => {
    const copied = copyProfile(value, profiles, from);
    onChange(copied.settings);
    setEditing(copied.copyId);
  };
  const reset = (copyId: string) => {
    if (value) onChange(resetCopy(value, copyId, profiles));
  };

  const actions = (
    profile: ProcessProfile,
    live: boolean,
    activate: () => void,
    opened: boolean,
  ) => {
    const copy = isCopyId(profile.id);
    const name = rowName(profile);
    if (!live) {
      return (
        <PlaceholderButton
          label={`Actions for ${name}`}
          menu
          onActivate={activate}
        />
      );
    }
    return (
      // `opened` is a click on the placeholder: the menu opens as it mounts.
      <DropdownMenu defaultOpen={opened}>
        <TooltipButton
          label={`Actions for ${name}`}
          disabled={disabled}
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                />
              }
            />
          }
        >
          <MoreIcon />
        </TooltipButton>
        <DropdownMenuContent align="end" className="min-w-40">
          {copy ? (
            <>
              <DropdownMenuItem onClick={() => setEditing(profile.id)}>
                Edit
              </DropdownMenuItem>
              {statusOf(profile.id)?.kind !== "gone" ? (
                <DropdownMenuItem onClick={() => reset(profile.id)}>
                  Reset
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem
                variant="destructive"
                onClick={() =>
                  value && onChange(deleteCopy(value, profile.id, profiles))
                }
              >
                Delete copy
              </DropdownMenuItem>
            </>
          ) : (
            <DropdownMenuItem onClick={() => copyAndEdit(profile.id)}>
              Copy and edit
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  };

  const notice = (profile: ProcessProfile) => {
    const status = statusOf(profile.id);
    if (status?.kind === "gone") {
      return (
        <p className="text-xs text-muted-foreground">
          The plugin no longer ships this profile.
        </p>
      );
    }
    if (status?.kind !== "pluginChanged") return null;
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-xs text-muted-foreground">
          The plugin's version changed.
        </span>
        <Button
          variant="link"
          size="xs"
          className="h-auto p-0"
          disabled={disabled}
          aria-label={`Compare ${rowName(profile)}`}
          onClick={() => setComparing(profile.id)}
        >
          Compare
        </Button>
        <Button
          variant="link"
          size="xs"
          className="h-auto p-0"
          disabled={disabled}
          aria-label={`Reset ${rowName(profile)}`}
          onClick={() => reset(profile.id)}
        >
          Reset
        </Button>
      </div>
    );
  };
  const overrides = Object.entries(value?.projects ?? {});
  const canOverride = sourceProjects.filter(
    (name) => projectOverride(value, name) === undefined,
  );
  const change = (scope: ProcessScope, ids: readonly string[] | undefined) =>
    onChange(setTurnedOnProfiles(value, scope, ids));

  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-3 border-t border-[var(--border-row)] pt-4"
    >
      <div className="flex flex-col gap-1">
        <h4
          ref={heading}
          id={headingId}
          tabIndex={-1}
          // Only Backlog's link focuses it: the ring shows where it landed.
          className="rounded-sm text-sm font-semibold text-foreground outline-none focus:ring-2 focus:ring-ring"
        >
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
        profiles={listed}
        turnedOn={value?.profileIds ?? []}
        disabled={disabled}
        onChange={(ids) => change({}, ids)}
        actions={actions}
        notice={notice}
      />
      {overrides.map(([name, ids]) => (
        <div
          key={name}
          className="flex flex-col gap-2 rounded-md border border-[var(--border-row)] p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 text-sm font-medium break-words text-foreground">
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
            profiles={listed}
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
      {agentAccounts ? (
        <AgentAccounts
          accounts={value?.agentAccounts ?? []}
          search={agentAccounts.search}
          disabled={disabled}
          onChange={(accounts) => onChange(setAgentAccounts(value, accounts))}
        />
      ) : null}
      <ProcessCopyEditor
        profile={copyOf(editing)?.profile}
        onClose={() => setEditing(undefined)}
        onSave={(edit) => {
          if (!value || !editing) return [];
          const result = editCopy(value, editing, edit);
          if (result.kind === "invalid") return result.problems;
          onChange(result.settings);
          setEditing(undefined);
          return [];
        }}
      />
      <ProcessCopyCompare
        change={compared?.kind === "pluginChanged" ? compared : undefined}
        onClose={() => setComparing(undefined)}
        onKeep={() => {
          if (value && comparing)
            onChange(keepCopy(value, comparing, profiles));
          setComparing(undefined);
        }}
        onReset={() => {
          if (comparing) reset(comparing);
          setComparing(undefined);
        }}
      />
    </section>
  );
}

/**
 * The tracker accounts that are agents: an item assigned to one can be With
 * Agent, as the profile's rules say. Each has Remove; Add agent account
 * searches the tracker's people.
 */
function AgentAccounts({
  accounts,
  search,
  disabled,
  onChange,
}: {
  accounts: readonly BacklogPerson[];
  search?: (query: string) => Promise<BacklogPerson[]>;
  disabled: boolean;
  onChange: (accounts: BacklogPerson[]) => void;
}) {
  const headingId = useId();
  return (
    <div
      role="group"
      aria-labelledby={headingId}
      className="flex flex-col gap-2"
    >
      <div className="flex flex-col gap-1">
        <h5 id={headingId} className="text-sm font-medium text-foreground">
          Agent accounts
        </h5>
        <p className="text-xs text-muted-foreground">
          Tracker accounts that are agents. A profile can say an item assigned
          to one is with an agent.
        </p>
      </div>
      {accounts.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {accounts.map((account) => (
            <li
              key={account.id}
              className="flex min-w-0 items-center justify-between gap-2"
            >
              <span className="flex min-w-0 items-baseline gap-1.5 text-sm">
                <span className="truncate text-foreground">
                  {account.displayName || account.id}
                </span>
                {account.email ? (
                  <span className="truncate text-xs text-muted-foreground">
                    {account.email}
                  </span>
                ) : null}
              </span>
              <TooltipButton
                label={`Remove ${account.displayName || account.id}`}
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="text-muted-foreground"
                  />
                }
                disabled={disabled}
                onClick={() =>
                  onChange(accounts.filter((other) => other !== account))
                }
              >
                <RemoveIcon />
              </TooltipButton>
            </li>
          ))}
        </ul>
      ) : null}
      {search ? (
        <div>
          <PersonCombobox
            aria-label="Add agent account"
            adding={{
              label: "Add agent account",
              exclude: accounts.map((account) => account.id),
            }}
            value={undefined}
            disabled={disabled}
            search={search}
            onChange={(person) => {
              if (person) onChange([...accounts, person]);
            }}
          />
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Sync this connection to pick from its people.
        </p>
      )}
    </div>
  );
}

/** A row's accessible name: a copy says it's customized. */
function rowName(profile: ProcessProfile) {
  return isCopyId(profile.id) ? `${profile.name}, customized` : profile.name;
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
  actions,
  notice,
}: {
  label: string;
  profiles: readonly ProcessProfile[];
  turnedOn: readonly string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
  /**
   * The row's trailing menu: Copy and edit, or a copy's Edit, Reset, Delete.
   * `live` is false until the pointer or focus reaches the row, when a plain
   * button stands in for the menu and its tooltip. Activating that button
   * calls `activate`, which makes the row live with `opened` true, so the
   * menu opens on mount.
   */
  actions?: (
    profile: ProcessProfile,
    live: boolean,
    activate: () => void,
    opened: boolean,
  ) => ReactNode;
  /** A line under the description, such as a copy's plugin changes. */
  notice?: (profile: ProcessProfile) => ReactNode;
}) {
  const idBase = useId();
  const on = turnedOn.flatMap((id) => {
    const profile = profiles.find((entry) => entry.id === id);
    return profile ? [profile] : [];
  });
  const off = profiles.filter((profile) => !turnedOn.includes(profile.id));
  const shipped = new Set(profiles.map((profile) => profile.id));
  const move = (id: string, step: -1 | 1) =>
    onChange(moveTurnedOnProfile(turnedOn, shipped, id, step));

  return (
    <div role="group" aria-label={label} className="flex flex-col gap-3">
      {[...on, ...off].map((profile) => (
        <ProfileRow
          key={profile.id}
          profile={profile}
          inputId={`${idBase}-${profile.id}`}
          checked={turnedOn.includes(profile.id)}
          position={on.indexOf(profile)}
          turnedOnCount={on.length}
          disabled={disabled}
          onTurn={(next) => onChange(turnProfile(turnedOn, profile.id, next))}
          onMove={(step) => move(profile.id, step)}
          actions={actions}
          notice={notice}
        />
      ))}
    </div>
  );
}

/**
 * One profile's row. Its tooltips and menu mount once the pointer or focus
 * reaches the row, so a long list doesn't carry them all (code standards).
 * Until then plain buttons with the same names and sizes stand in; the
 * checkbox is the row's first tab stop, and reaching it mounts the rest.
 */
function ProfileRow({
  profile,
  inputId,
  checked,
  position,
  turnedOnCount,
  disabled,
  onTurn,
  onMove,
  actions,
  notice,
}: {
  profile: ProcessProfile;
  inputId: string;
  checked: boolean;
  /** Its place among the profiles turned on. */
  position: number;
  turnedOnCount: number;
  disabled: boolean;
  onTurn: (on: boolean) => void;
  onMove: (step: -1 | 1) => void;
  actions?: (
    profile: ProcessProfile,
    live: boolean,
    activate: () => void,
    opened: boolean,
  ) => ReactNode;
  notice?: (profile: ProcessProfile) => ReactNode;
}) {
  const reveal = useHoverOrFocusWithin();
  // A button activated before any hover or focus, as a screen reader's
  // virtual cursor does, mounts the row's live controls itself.
  const [activated, setActivated] = useState(false);
  const live = reveal.active || activated;
  const name = rowName(profile);
  const moves = [
    { step: -1, label: `Move ${name} up`, icon: <MoveUpIcon /> },
    { step: 1, label: `Move ${name} down`, icon: <MoveDownIcon /> },
  ] as const;
  return (
    <Field orientation="horizontal" {...reveal.props}>
      <Checkbox
        id={inputId}
        aria-label={name}
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onTurn(next === true)}
        className="mt-0.5"
      />
      <FieldContent>
        <FieldLabel htmlFor={inputId}>
          {profile.name}
          {isCopyId(profile.id) ? (
            <>
              {/* The label names the checkbox: "<name>, customized". */}
              <span className="sr-only">, customized</span>
              <Chip aria-hidden>Customized</Chip>
            </>
          ) : null}
        </FieldLabel>
        {profile.description ? (
          <FieldDescription>{profile.description}</FieldDescription>
        ) : null}
        {notice?.(profile)}
      </FieldContent>
      <div className="flex shrink-0 items-center">
        {checked && turnedOnCount > 1
          ? moves.map(({ step, label, icon }) => {
              const unavailable =
                disabled ||
                (step === -1 ? position === 0 : position === turnedOnCount - 1);
              return live ? (
                <TooltipButton
                  key={step}
                  label={label}
                  render={<Button variant="ghost" size="icon-sm" />}
                  disabled={unavailable}
                  onClick={() => onMove(step)}
                >
                  {icon}
                </TooltipButton>
              ) : (
                // A real button that moves from the first render; only its
                // tooltip waits for the pointer or focus.
                <PlaceholderButton
                  key={step}
                  label={label}
                  disabled={unavailable}
                  onActivate={() => onMove(step)}
                >
                  {icon}
                </PlaceholderButton>
              );
            })
          : null}
        {actions?.(profile, live, () => setActivated(true), activated)}
      </div>
    </Field>
  );
}

/**
 * What a row shows before the pointer or focus reaches it: the button alone,
 * with the same name and look as the live one, and no tooltip or menu behind
 * it. The row mounts the live one on hover or focus. It works on its own:
 * `onActivate` runs on a click that arrives with neither.
 */
function PlaceholderButton({
  label,
  menu = false,
  disabled = false,
  onActivate,
  children,
}: {
  label: string;
  /** The live button opens a menu. */
  menu?: boolean;
  disabled?: boolean;
  onActivate: () => void;
  children?: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={menu ? "text-muted-foreground" : undefined}
      aria-label={label}
      aria-haspopup={menu ? "menu" : undefined}
      disabled={disabled}
      tabIndex={-1}
      onClick={onActivate}
    >
      {menu ? <MoreIcon /> : children}
    </Button>
  );
}

/**
 * Under a connection's name in Settings: the plugin changed a profile the
 * user copied, so they hear of it without opening the form, where the
 * copy's row offers Compare and Reset.
 */
export function ProcessCopiesChangedLine({
  profiles,
  settings,
}: {
  /** The profiles the connection's plugin ships. */
  profiles: readonly ProcessProfile[];
  settings: ProcessSettings | undefined;
}) {
  const changed = copiesThePluginChanged(settings, profiles);
  if (changed.length === 0) return null;
  return (
    <p className="text-xs break-words text-[var(--text-tertiary)]">
      {changed.length === 1
        ? `The plugin changed ${changed[0]!.name}, which you copied. Edit the connection to compare.`
        : `The plugin changed ${changed.length} profiles you copied. Edit the connection to compare.`}
    </p>
  );
}
