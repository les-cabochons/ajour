import { useEffect, useId, useState } from "react";
import { SectionHeading } from "@/components/section-heading";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { formatCommentTime } from "@/domain/backlog/comments";
import {
  activityAuthor,
  describeActivityChange,
  readItemActivity,
  type ActivitySource,
  type ItemActivityRow,
} from "@/domain/backlog/item-activity";
import { listItemActivity } from "@/lib/app-api";
import { mcpWritesOf } from "@/lib/mcp-writes";

/** How many of the item's newest changes the peek asks for. */
export const ACTIVITY_LIMIT = 20;

type Load =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "ready"; rows: ItemActivityRow[] };

/**
 * The peek's Activity (#1086): the item's newest state and assignee changes,
 * newest first, each naming who made it in the tracker, or the agent when
 * Ajour's MCP server made it. Fetched from the plugin as the peek opens and
 * held only while it shows (ADR 0008).
 */
export function BacklogItemActivity({
  itemId,
  source,
}: {
  itemId: string;
  source: ActivitySource;
}) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const headingId = useId();
  const { pluginId, connectionId, sourceId } = source;

  useEffect(() => {
    let active = true;
    setLoad({ kind: "loading" });
    listItemActivity(
      pluginId,
      connectionId,
      { sourceId, limit: ACTIVITY_LIMIT },
      itemId,
    ).then(
      (result) => {
        if (!active) return;
        setLoad({
          kind: "ready",
          rows: readItemActivity(
            result,
            mcpWritesOf(itemId, { pluginId, connectionId, sourceId }),
          ),
        });
      },
      (error: unknown) => {
        if (!active) return;
        setLoad({
          kind: "error",
          message: error instanceof Error ? error.message : "",
        });
      },
    );
    return () => {
      active = false;
    };
  }, [itemId, pluginId, connectionId, sourceId, attempt]);

  return (
    <section>
      <SectionHeading id={headingId}>Activity</SectionHeading>
      {load.kind === "loading" ? (
        <div className="flex flex-col gap-2" aria-busy="true">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : load.kind === "error" ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span>Activity couldn't load. {load.message}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setAttempt((count) => count + 1)}
          >
            Retry
          </Button>
        </div>
      ) : load.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          No state or assignee changes yet.
        </p>
      ) : (
        <ol className="backlog-item-activity" aria-labelledby={headingId}>
          {load.rows.map((row) => {
            const author = activityAuthor(row);
            return (
              <li key={row.change.id}>
                <span className="text-sm">
                  {describeActivityChange(row.change)}
                </span>
                <span className="text-xs text-muted-foreground">
                  {author ? `${author} · ` : null}
                  <time dateTime={row.change.at}>
                    {formatCommentTime(row.change.at)}
                  </time>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
