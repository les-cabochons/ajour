import { RiArrowDownSLine, RiArrowRightSLine } from "@remixicon/react";
import { Link } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Value } from "@/components/ui/value";
import type {
  ProcessOffer,
  SpecProgress,
  SpecProgressState,
  ProcessWithReading,
} from "@/domain/backlog/process-profiles";
import { findWorkflowStateForSourceState } from "@/domain/backlog/workflow-states";
import type {
  LocalWorkflowStateMapping,
  LocalWorkItem,
} from "@/domain/local-state";
import { NeedYouCount, withSentence } from "@/features/backlog/backlog-with";
import { SettingsLink } from "@/features/settings/settings-link";
import { moveSpecToSourceStateWithUndo } from "@/features/backlog/backlog-item-moves";
import { canWriteToSource } from "@/features/backlog/backlog-source-writes";
import {
  useSourceToolName,
  useSourceToolPlugins,
} from "@/features/backlog/open-in-source-link";

/**
 * The parts of Backlog's Group: Spec (#1075) and of its folding group
 * headers: the chevron that folds a group, a spec header's title, label and
 * source state, and the line that asks to turn a process on.
 */

/** Folds a list group to its header; Alt+click folds every group. */
export function GroupFoldButton({
  label,
  folded,
  onToggle,
}: {
  label: string;
  folded: boolean;
  onToggle: (everyGroup: boolean) => void;
}) {
  return (
    <TooltipButton
      label={`${folded ? "Expand" : "Collapse"} ${label}`}
      className="backlog-group-toggle"
      aria-expanded={!folded}
      onClick={(event: MouseEvent<HTMLButtonElement>) => onToggle(event.altKey)}
    >
      {folded ? (
        <RiArrowRightSLine aria-hidden />
      ) : (
        <RiArrowDownSLine aria-hidden />
      )}
    </TooltipButton>
  );
}

export const SPEC_PROGRESS_WORDS: Record<SpecProgressState, string> = {
  notStarted: "Not started",
  inProgress: "In progress",
  inReview: "In review",
  done: "Done",
};

/**
 * "In progress 3 of 6": the progress, then its items done out of those
 * counted as a `Value`, a fraction reading "a of b" (ui-rules.md).
 */
function SpecProgressText({ progress, done, total }: SpecProgress) {
  return (
    <span className="backlog-spec-progress">
      {SPEC_PROGRESS_WORDS[progress]}
      {total > 0 ? (
        <>
          {" "}
          <Value tone="muted">
            {done} of {total}
          </Value>
        </>
      ) : null}
    </span>
  );
}

/**
 * A spec header's own parts: the spec's title, opening its item page, the
 * profile's label such as Map, the spec's source state, "Active in Azure
 * DevOps", or the state alone before the plugin's name is known, its Spec
 * progress (#1078), its With unless no one has it, and how many of its
 * items need the user (#1079).
 */
export function SpecHeading({
  spec,
  label,
  progress,
  withReading,
  needYou = 0,
}: {
  spec: LocalWorkItem;
  label?: string;
  progress?: SpecProgress;
  withReading?: ProcessWithReading;
  needYou?: number;
}) {
  const plugins = useSourceToolPlugins();
  const tool = plugins?.find(
    (plugin) => plugin.id === spec.source,
  )?.displayName;
  return (
    <>
      <h2>
        <Link
          to="/backlog/$itemId"
          params={{ itemId: spec._id }}
          className="backlog-spec-title"
        >
          {spec.title}
        </Link>
      </h2>
      {label ? <Chip className="shrink-0">{label}</Chip> : null}
      {spec.sourceStatusLabel ? (
        <span className="backlog-spec-state">
          {tool
            ? `${spec.sourceStatusLabel} in ${tool}`
            : spec.sourceStatusLabel}
        </span>
      ) : null}
      {progress ? <SpecProgressText {...progress} /> : null}
      {withReading && withReading.with !== "nobody" ? (
        <span className="backlog-spec-with">{withSentence(withReading)}</span>
      ) : null}
      <NeedYouCount count={needYou} />
    </>
  );
}

/**
 * Whether a spec header shows the Spec progress hint: its progress names a
 * state to move to, and that state maps to a workflow state, where the move
 * puts the spec.
 */
export function hasSpecMove(
  mappings: LocalWorkflowStateMapping[],
  spec: LocalWorkItem,
  progress: SpecProgress | undefined,
) {
  return Boolean(
    progress?.moveTo &&
    findWorkflowStateForSourceState(mappings, spec, progress.moveTo),
  );
}

/**
 * The quiet hint at a spec header's end when its source state disagrees
 * with its Spec progress (#1078): it moves the spec's state in one click,
 * with the Undo window. Nothing while they agree, while the profile names
 * no state to move to, or while the spec can't write to its source. The
 * page mounts it only when `hasSpecMove` says so.
 */
export function SpecProgressHint({
  spec,
  progress,
}: {
  spec: LocalWorkItem;
  progress?: SpecProgress;
}) {
  const tool = useSourceToolName(spec);
  const moveTo = progress?.moveTo;
  if (!moveTo || !canWriteToSource(spec)) return null;
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => void moveSpecToSourceStateWithUndo(spec, moveTo, tool)}
    >
      Move to {moveTo}
    </Button>
  );
}

/**
 * With Group: Spec on and no profile on for any connection: the line that
 * says so, with a link to each connection's Process section.
 */
export function TurnOnProcessNotice({
  offers,
}: {
  offers: readonly ProcessOffer[];
}) {
  return (
    <div className="backlog-spec-notice" role="note">
      <p>Turn on a process for this connection</p>
      {offers.length > 0 ? (
        <ul>
          {offers.map((offer) => (
            <li key={offer.connectionId}>
              <SettingsLink
                page={`plugins/${offer.pluginId}`}
                search={{ connection: offer.connectionId, section: "process" }}
              >
                Process for {offer.connectionLabel}
              </SettingsLink>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">
          None of your connections ships a process profile yet.
        </p>
      )}
    </div>
  );
}
