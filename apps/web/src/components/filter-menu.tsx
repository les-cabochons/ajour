import {
  RiArrowLeftLine,
  RiCloseLine,
  RiFilter3Line,
  RiSearchLine,
} from "@remixicon/react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

/** One value a field can be filtered by. */
export interface FilterMenuOption {
  value: string;
  label: string;
  /** How many rows have it, shown after the label. */
  count?: number;
  /** Drawn before the label, such as a label's color dot. */
  icon?: ReactNode;
}

/**
 * A Filter menu option from a value that may carry a color, a hex without
 * "#" such as a label's, drawn as its dot.
 */
export function colorFilterOption(option: {
  value: string;
  label: string;
  count?: number;
  color?: string;
}): FilterMenuOption {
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

export interface FilterMenuFilter<F extends string> {
  field: F;
  value: string;
}

/**
 * The Filter button that lists the fields, then one chip per filtered field,
 * as Backlog and Deck show them. A chip names its values, opens them for
 * editing, and its × removes every value of the field. Values stay open
 * while the user picks, so several values and fields add up in one visit.
 * Text typed in Filter by… that names no field searches the rows instead,
 * as Linear's does. `part` splits them: the desktop top bar holds the
 * button, the filter row the chips.
 */
export function FilterMenu<F extends string>({
  fields,
  filters,
  options,
  onChange,
  onSearch,
  label,
  part = "all",
}: {
  /** Each field's name, in the order the menu lists them. */
  fields: Record<F, string>;
  filters: readonly FilterMenuFilter<F>[];
  options: (field: F) => readonly FilterMenuOption[];
  onChange: (filters: FilterMenuFilter<F>[]) => void;
  /** Called with text that names no field, to search the rows. */
  onSearch: (text: string) => void;
  /** The menu's accessible name, such as "Add backlog filter". */
  label: string;
  part?: "all" | "button" | "chips";
}) {
  const [field, setField] = useState<F | null>(null);
  const [open, setOpen] = useState(false);
  // What Filter by… holds. Text that names no field can still search.
  const [fieldQuery, setFieldQuery] = useState("");
  // Set when the menu closes into the search box, which keeps the focus.
  const [closingToSearch, setClosingToSearch] = useState(false);
  const chipFields =
    part === "button"
      ? []
      : [...new Set(filters.map((filter) => filter.field))];
  const searchText = fieldQuery.trim();
  const valueList = (of: F) => (
    <FilterValueList
      name={fields[of]}
      options={options(of)}
      isOn={(value) => filters.some((f) => f.field === of && f.value === value)}
      onToggle={(value, on) =>
        onChange(
          on
            ? filters.filter((f) => f.field !== of || f.value !== value)
            : [...filters, { field: of, value }],
        )
      }
    />
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {part === "chips" ? null : (
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (next) {
              setClosingToSearch(false);
            } else {
              setField(null);
              setFieldQuery("");
            }
          }}
        >
          <PopoverTrigger render={<Button variant="ghost" />}>
            <RiFilter3Line className="size-4" />
            Filter
          </PopoverTrigger>
          <PopoverContent
            align="start"
            className="w-64 gap-0 overflow-hidden p-0"
            aria-label={label}
            finalFocus={!closingToSearch}
          >
            {field ? (
              <>
                <Button
                  variant="ghost"
                  size="sm"
                  className="m-1 self-start text-muted-foreground"
                  onClick={() => setField(null)}
                >
                  <RiArrowLeftLine data-icon="inline-start" />
                  {fields[field]}
                </Button>
                {valueList(field)}
              </>
            ) : (
              <Command className="rounded-none bg-transparent p-0">
                <CommandInput
                  autoFocus
                  placeholder="Filter by..."
                  value={fieldQuery}
                  onValueChange={setFieldQuery}
                />
                <CommandList className="max-h-[min(18rem,45vh)] p-1">
                  {searchText ? null : <CommandEmpty>No fields</CommandEmpty>}
                  {(Object.entries(fields) as [F, string][]).map(
                    ([value, name]) => (
                      <CommandItem
                        key={value}
                        value={value}
                        keywords={[name]}
                        onSelect={() => setField(value)}
                      >
                        {name}
                      </CommandItem>
                    ),
                  )}
                  {searchText ? (
                    <CommandItem
                      value="search-text"
                      forceMount
                      onSelect={() => {
                        setClosingToSearch(true);
                        setOpen(false);
                        setField(null);
                        setFieldQuery("");
                        onSearch(searchText);
                      }}
                    >
                      <RiSearchLine className="size-4" />
                      {`Search for “${searchText}”`}
                    </CommandItem>
                  ) : null}
                </CommandList>
              </Command>
            )}
          </PopoverContent>
        </Popover>
      )}
      {chipFields.map((chipField) => {
        const known = options(chipField);
        const values = filters
          .filter((filter) => filter.field === chipField)
          .map(
            (filter) =>
              known.find((o) => o.value === filter.value)?.label ??
              filter.value,
          )
          .join(", ");
        return (
          <span key={chipField} className="filter-chip">
            <Popover>
              <PopoverTrigger
                render={<Button variant="ghost" size="sm" />}
                aria-label={`Edit ${fields[chipField]} filter`}
              >
                <span className="text-muted-foreground">
                  {fields[chipField]}
                </span>
                <span className="max-w-60 truncate">{values}</span>
              </PopoverTrigger>
              <PopoverContent
                align="start"
                className="w-64 gap-0 overflow-hidden p-0"
                aria-label={`${fields[chipField]} filter`}
              >
                {valueList(chipField)}
              </PopoverContent>
            </Popover>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove ${fields[chipField]} filter`}
              onClick={() =>
                onChange(filters.filter((f) => f.field !== chipField))
              }
            >
              <RiCloseLine />
            </Button>
          </span>
        );
      })}
      {chipFields.length > 1 && (
        <Button variant="ghost" onClick={() => onChange([])}>
          Clear filters
        </Button>
      )}
    </div>
  );
}

/**
 * Checkable values of one field. Picking one toggles its filter. Deck's
 * section editor picks a condition's values with it too.
 */
export function FilterValueList({
  name,
  options,
  isOn,
  onToggle,
}: {
  name: string;
  options: readonly FilterMenuOption[];
  isOn: (value: string) => boolean;
  onToggle: (value: string, on: boolean) => void;
}) {
  return (
    <Command
      className="rounded-none bg-transparent p-0"
      filter={(_value, search, keywords = []) =>
        keywords.join(" ").toLowerCase().includes(search.toLowerCase()) ? 1 : 0
      }
    >
      <CommandInput
        autoFocus
        aria-label={`${name} values`}
        placeholder={`Search ${name.toLowerCase()}...`}
      />
      <CommandList className="max-h-[min(18rem,45vh)] p-1">
        <CommandEmpty>No values</CommandEmpty>
        {options.map((option) => {
          const on = isOn(option.value);
          return (
            <CommandItem
              key={option.value}
              // cmdk needs a non-empty value; "" means "No state" and such.
              value={JSON.stringify(option.value)}
              keywords={[option.label]}
              data-checked={on ? "true" : undefined}
              onSelect={() => onToggle(option.value, on)}
            >
              {option.icon}
              <span className="min-w-0 truncate">{option.label}</span>
              {option.count !== undefined ? (
                <span className="ml-auto font-mono text-xs text-[var(--text-tertiary)]">
                  {option.count}
                </span>
              ) : null}
            </CommandItem>
          );
        })}
      </CommandList>
    </Command>
  );
}
