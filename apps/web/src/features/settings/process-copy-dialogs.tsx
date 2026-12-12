import { useId, useState } from "react";
import type { ProcessProfile } from "@ajour/shared";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  compareProfiles,
  foldUnchanged,
  profileRulesText,
  type ProcessCopyEdit,
  type ProcessCopyProblem,
} from "@/domain/backlog/process-profiles";

/**
 * The editor of a copied process profile (#1089): its name, description,
 * and rules as JSON, in the manifest's shape. Save hands the edit to the
 * form's draft, which answers with the problems that keep it from saving.
 */
export function ProcessCopyEditor({
  profile,
  onSave,
  onClose,
}: {
  /** The copy to edit; undefined closes the editor. */
  profile: ProcessProfile | undefined;
  /** The problems that keep the edit from saving, or none once saved. */
  onSave: (edit: ProcessCopyEdit) => ProcessCopyProblem[];
  onClose: () => void;
}) {
  return (
    <Dialog
      open={profile !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        {profile ? (
          // Remounts per copy, so each opens with its own values.
          <CopyEditorBody
            key={profile.id}
            profile={profile}
            onSave={onSave}
            onClose={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function CopyEditorBody({
  profile,
  onSave,
  onClose,
}: {
  profile: ProcessProfile;
  onSave: (edit: ProcessCopyEdit) => ProcessCopyProblem[];
  onClose: () => void;
}) {
  const idBase = useId();
  const [edit, setEdit] = useState<ProcessCopyEdit>(() => ({
    name: profile.name,
    description: profile.description ?? "",
    rules: profileRulesText(profile),
  }));
  const [problems, setProblems] = useState<ProcessCopyProblem[]>([]);
  const set = (part: Partial<ProcessCopyEdit>) =>
    setEdit((current) => ({ ...current, ...part }));
  // Each problem shows under the field it's about.
  const field = (key: keyof ProcessCopyEdit) => {
    const errors = problems.filter((problem) => problem.field === key);
    const id = `${idBase}-${key}`;
    return {
      control: {
        id,
        value: edit[key],
        "aria-invalid": errors.length > 0 || undefined,
        "aria-describedby": errors.length > 0 ? `${id}-error` : undefined,
      },
      error: (
        <FieldError
          id={`${id}-error`}
          className="break-words"
          errors={errors}
        />
      ),
    };
  };
  const name = field("name");
  const description = field("description");
  const rules = field("rules");

  return (
    <>
      <DialogTitle>Edit {profile.name}</DialogTitle>
      <DialogDescription>
        Your copy, kept on this computer. The rules take the same shape as a
        plugin's profile: the spec rule, levels, With rules and changes, state
        buckets and what new items are created as.
      </DialogDescription>
      <div className="flex flex-col gap-3">
        <Field>
          <FieldLabel htmlFor={name.control.id}>Name</FieldLabel>
          <Input
            {...name.control}
            maxLength={60}
            onChange={(event) => set({ name: event.target.value })}
          />
          {name.error}
        </Field>
        <Field>
          <FieldLabel htmlFor={description.control.id}>Description</FieldLabel>
          <Input
            {...description.control}
            maxLength={240}
            onChange={(event) => set({ description: event.target.value })}
          />
          {description.error}
        </Field>
        <Field>
          <FieldLabel htmlFor={rules.control.id}>Rules</FieldLabel>
          <Textarea
            {...rules.control}
            spellCheck={false}
            className="max-h-[50vh] min-h-48 overflow-auto font-mono text-xs"
            onChange={(event) => set({ rules: event.target.value })}
          />
          {rules.error}
        </Field>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button onClick={() => setProblems(onSave(edit))}>Save</Button>
      </DialogFooter>
    </>
  );
}

const SIGN = { same: " ", added: "+", removed: "-" } as const;
const TONE = {
  same: "text-muted-foreground",
  added: "text-[var(--success)]",
  removed: "text-destructive",
} as const;

/**
 * Compare: what the plugin changed in a profile since the user copied it,
 * line by line with three unchanged lines around each change, with Keep my
 * copy and Reset.
 */
export function ProcessCopyCompare({
  change,
  onKeep,
  onReset,
  onClose,
}: {
  /** The plugin's version the copy started from, and its version now. */
  change: { was: ProcessProfile; plugin: ProcessProfile } | undefined;
  onKeep: () => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const rows = change
    ? foldUnchanged(compareProfiles(change.was, change.plugin))
    : [];
  return (
    <Dialog
      open={change !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogTitle>{change?.plugin.name} changed in the plugin</DialogTitle>
        <DialogDescription>
          What the plugin changed since you copied it. Your copy keeps reading
          your backlog until you reset it to the plugin's version.
        </DialogDescription>
        <pre
          aria-label="The plugin's changes"
          className="max-h-[50vh] overflow-auto rounded-md bg-muted p-3 font-mono text-xs break-words whitespace-pre-wrap"
        >
          {rows.map((row, index) =>
            row.kind === "folded" ? (
              <div key={index} className="text-muted-foreground">
                {`  ⋯ ${row.count} unchanged ${row.count === 1 ? "line" : "lines"}`}
              </div>
            ) : (
              <div key={index} className={TONE[row.kind]}>
                {`${SIGN[row.kind]}${row.text}`}
              </div>
            ),
          )}
        </pre>
        <DialogFooter>
          <Button variant="outline" onClick={onKeep}>
            Keep my copy
          </Button>
          <Button onClick={onReset}>Reset to the plugin's version</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
