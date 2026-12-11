import { useMemo, useState } from "react";
import {
  RiAddLine,
  RiArrowDownSLine,
  RiCloseLine,
  RiMoreLine,
  RiSettings3Line,
} from "@remixicon/react";
import {
  FilterValueList,
  type FilterMenuOption,
} from "@/components/filter-menu";
import { SectionHeading } from "@/components/section-heading";
import { TooltipButton } from "@/components/tooltip-button";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { OptionSelect } from "@/components/ui/option-select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetContent,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  addDeckCondition,
  changeDeckCondition,
  deckConditionOptions,
  deckConditionSentence,
  removeDeckCondition,
  type DeckConditionOption,
} from "@/domain/deck/deck-section-edits";
import {
  DECK_CONDITION_FIELDS,
  type DeckCondition,
  type DeckConditionField,
  type DeckSectionDefinition,
} from "@/domain/deck/deck-sections";
import type { LocalPullRequest } from "@/domain/pull-requests/pull-request-lifecycle";

/** A Filter menu option for a value, a label's color as its dot. */
export function filterOption(option: DeckConditionOption): FilterMenuOption {
  return {
    value: option.value,
    label: option.label,
    ...(option.count !== undefined ? { count: option.count } : {}),
    ...(option.color
      ? {
          icon: (
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full"
              style={{ background: `#${option.color}` }}
            />
          ),
        }
      : {}),
  };
}

const FIELD_OPTIONS = (
  Object.entries(DECK_CONDITION_FIELDS) as [DeckConditionField, string][]
).map(([value, label]) => ({ value, label }));

const NEGATE_OPTIONS = [
  { value: "is" as const, label: "is" },
  { value: "is-not" as const, label: "is not" },
];

type Groups = DeckSectionDefinition["groups"];

/**
 * Deck's section editor (#1033), a side sheet like Graphite's "Update
 * section": the name, the filters as conditions that read as sentences,
 * joined by And within a group and by Or between groups, whether the
 * section adds to Deck's badge, and Delete section. Every change applies at
 * once through `onChange`, so the list behind it follows.
 */
export function DeckSectionEditor({
  section,
  items,
  onOpenChange,
  onChange,
  onDelete,
}: {
  /** The section being edited; the sheet is closed without one. */
  section: DeckSectionDefinition | undefined;
  /** Deck's pull requests, for the values the pickers offer. */
  items: readonly LocalPullRequest[];
  onOpenChange: (open: boolean) => void;
  onChange: (patch: Partial<Omit<DeckSectionDefinition, "id">>) => void;
  onDelete: () => void;
}) {
  return (
    <Sheet open={section !== undefined} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        // The whole width in the narrow view, a 28rem column beside the list.
        className="deck-section-editor data-[side=right]:w-full data-[side=right]:sm:max-w-md"
      >
        {section ? (
          <SectionForm
            key={section.id}
            section={section}
            items={items}
            onChange={onChange}
            onDelete={onDelete}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function SectionForm({
  section,
  items,
  onChange,
  onDelete,
}: {
  section: DeckSectionDefinition;
  items: readonly LocalPullRequest[];
  onChange: (patch: Partial<Omit<DeckSectionDefinition, "id">>) => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(section.name);
  const saveName = () => {
    const next = name.trim();
    if (!next) setName(section.name);
    else if (next !== section.name) onChange({ name: next });
  };
  const changeGroups = (groups: Groups) => onChange({ groups });
  return (
    <>
      <SheetHeader className="deck-section-editor-header">
        <SheetTitle className="text-base">Edit {section.name}</SheetTitle>
      </SheetHeader>
      <div className="deck-section-editor-body">
        <label className="deck-section-editor-field">
          <span>Section name</span>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            onBlur={saveName}
            onKeyDown={(event) => {
              if (event.key === "Enter") saveName();
            }}
          />
        </label>
        <div>
          <SectionHeading>Filters</SectionHeading>
          <p className="deck-section-editor-hint">
            A pull request shows in the first section from the top whose filters
            match.
          </p>
          {section.groups.map((conditions, group) => (
            <div key={group}>
              {group > 0 ? (
                <p className="deck-section-editor-join" aria-hidden="true">
                  Or
                </p>
              ) : null}
              <div
                role="group"
                aria-label={`Filter group ${group + 1}`}
                className="deck-section-editor-group"
              >
                {conditions.map((condition, index) => (
                  <div key={index}>
                    {index > 0 ? (
                      <p className="deck-section-editor-and" aria-hidden="true">
                        And
                      </p>
                    ) : null}
                    <ConditionRow
                      condition={condition}
                      items={items}
                      onChange={(patch) =>
                        changeGroups(
                          changeDeckCondition(
                            section.groups,
                            group,
                            index,
                            patch,
                          ),
                        )
                      }
                      onRemove={() =>
                        changeGroups(
                          removeDeckCondition(section.groups, group, index),
                        )
                      }
                    />
                  </div>
                ))}
                <Button
                  variant="ghost"
                  size="sm"
                  className="self-start text-muted-foreground"
                  onClick={() =>
                    changeGroups(addDeckCondition(section.groups, group))
                  }
                >
                  <RiAddLine data-icon="inline-start" />
                  Add condition
                </Button>
              </div>
            </div>
          ))}
          {section.groups.length === 0 ? (
            <p className="deck-section-editor-hint">
              No filters: the section takes every pull request the sections
              above it leave.
            </p>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() =>
              changeGroups(
                addDeckCondition(section.groups, section.groups.length),
              )
            }
          >
            <RiAddLine data-icon="inline-start" />
            Add filter group
          </Button>
        </div>
        {/* The section's sort goes here (#1034). */}
        <label className="deck-section-editor-check">
          <Checkbox
            checked={section.badge}
            onCheckedChange={(checked) => onChange({ badge: checked === true })}
          />
          Pull requests in this section add to Deck's badge
        </label>
      </div>
      <SheetFooter className="deck-section-editor-footer">
        <Button variant="destructive" className="self-start" onClick={onDelete}>
          Delete section
        </Button>
      </SheetFooter>
    </>
  );
}

/**
 * One condition, a sentence: the field, is or is not, and its values from
 * Backlog's Filter list. Its group is named by the sentence it reads as.
 */
function ConditionRow({
  condition,
  items,
  onChange,
  onRemove,
}: {
  condition: DeckCondition;
  items: readonly LocalPullRequest[];
  onChange: (patch: Partial<DeckCondition>) => void;
  onRemove: () => void;
}) {
  const fieldName = DECK_CONDITION_FIELDS[condition.field];
  const options = useMemo(() => {
    const offered = deckConditionOptions(items, condition.field);
    // A value no listed pull request has now still shows, to take it off.
    const missing = condition.values
      .filter((value) => !offered.some((option) => option.value === value))
      .map((value) => ({ value, label: value }));
    return [...offered, ...missing];
  }, [items, condition.field, condition.values]);
  const sentence = deckConditionSentence(condition, options);
  const chosen = sentence.slice(sentence.indexOf(": ") + 2);
  return (
    <div role="group" aria-label={sentence} className="deck-condition">
      <OptionSelect<DeckConditionField>
        label="Condition field"
        value={condition.field}
        options={FIELD_OPTIONS}
        onChange={(field) => onChange({ field })}
        className="deck-condition-field"
      />
      <OptionSelect<"is" | "is-not">
        label={`${fieldName}: is or is not`}
        value={condition.negate ? "is-not" : "is"}
        options={NEGATE_OPTIONS}
        onChange={(value) => onChange({ negate: value === "is-not" })}
        className="deck-condition-negate"
      />
      <Popover>
        <PopoverTrigger
          render={
            <Button
              variant="outline"
              size="sm"
              className="deck-condition-values w-full min-w-0 justify-between"
              aria-label={`${fieldName} values`}
            />
          }
        >
          <span
            className={
              condition.values.length
                ? "min-w-0 truncate"
                : "min-w-0 truncate text-muted-foreground"
            }
          >
            {condition.values.length ? chosen : "Pick values"}
          </span>
          <RiArrowDownSLine data-icon="inline-end" />
        </PopoverTrigger>
        <PopoverContent
          align="start"
          className="w-64 gap-0 overflow-hidden p-0"
          aria-label={`${fieldName} values`}
        >
          <FilterValueList
            name={fieldName}
            options={options.map(filterOption)}
            isOn={(value) => condition.values.includes(value)}
            onToggle={(value, on) =>
              onChange({
                values: on
                  ? condition.values.filter((entry) => entry !== value)
                  : [...condition.values, value],
              })
            }
          />
        </PopoverContent>
      </Popover>
      <TooltipButton
        label="Remove condition"
        aria-label={`Remove condition: ${sentence}`}
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="deck-condition-remove"
            onClick={onRemove}
          />
        }
      >
        <RiCloseLine />
      </TooltipButton>
    </div>
  );
}

/**
 * A section header's end: the gear that opens the editor, then its "…"
 * menu, Move up, Move down and Delete.
 */
export function DeckSectionActions({
  name,
  first,
  last,
  onEdit,
  onMove,
  onDelete,
}: {
  name: string;
  first: boolean;
  last: boolean;
  onEdit: () => void;
  onMove: (by: -1 | 1) => void;
  onDelete: () => void;
}) {
  return (
    <div className="deck-section-actions">
      <TooltipButton
        label="Edit section"
        aria-label={`Edit ${name}`}
        render={<Button variant="ghost" size="icon-sm" onClick={onEdit} />}
      >
        <RiSettings3Line />
      </TooltipButton>
      <DropdownMenu>
        <TooltipButton
          label="More actions"
          aria-label={`More actions for ${name}`}
          render={
            <DropdownMenuTrigger
              render={<Button variant="ghost" size="icon-sm" />}
            />
          }
        >
          <RiMoreLine />
        </TooltipButton>
        <DropdownMenuContent align="end" className="min-w-36">
          <DropdownMenuItem disabled={first} onClick={() => onMove(-1)}>
            Move up
          </DropdownMenuItem>
          <DropdownMenuItem disabled={last} onClick={() => onMove(1)}>
            Move down
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** Deck's page menu, "…" at the end of the top bar: Reset sections. */
export function DeckPageMenu({ onReset }: { onReset: () => void }) {
  return (
    <DropdownMenu>
      <TooltipButton
        label="More Deck actions"
        render={
          <DropdownMenuTrigger
            render={<Button variant="ghost" size="icon" />}
          />
        }
      >
        <RiMoreLine />
      </TooltipButton>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuItem onClick={onReset}>Reset sections</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
