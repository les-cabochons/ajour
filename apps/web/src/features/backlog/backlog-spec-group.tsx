import { RiArrowDownSLine, RiArrowRightSLine } from "@remixicon/react";
import { Link } from "@tanstack/react-router";
import type { MouseEvent } from "react";
import { TooltipButton } from "@/components/tooltip-button";
import { Chip } from "@/components/ui/chip";
import type { ProcessOffer } from "@/domain/backlog/process-profiles";
import type { LocalWorkItem } from "@/domain/local-state";
import { SettingsLink } from "@/features/settings/settings-link";
import { useSourceToolPlugins } from "@/features/backlog/open-in-source-link";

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

/**
 * A spec header's own parts: the spec's title, opening its item page, the
 * profile's label such as Map, and the spec's source state, "Active in
 * Azure DevOps", or the state alone before the plugin's name is known.
 */
export function SpecHeading({
  spec,
  label,
}: {
  spec: LocalWorkItem;
  label?: string;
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
    </>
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
