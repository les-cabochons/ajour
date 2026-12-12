import type { ErrorComponentProps } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { reloadWindow } from "@/lib/reload-window";

/**
 * The router's error page for every route (see "Errors" in
 * docs/agents/ux-spec.md). It takes the place of the route that threw while
 * it rendered: a page's error leaves the sidebar and the titlebar working,
 * and opening another page clears it. An error in the app shell, such as in
 * the agent panel, replaces the shell, and Reload is then the way out,
 * since production builds have no Reload menu. The React root records the
 * error (`recordCaughtError`).
 */
export function RouteErrorPage({ error }: ErrorComponentProps) {
  return (
    <Empty className="py-24">
      <EmptyHeader role="alert">
        <EmptyTitle>Ajour couldn't show this page</EmptyTitle>
        <EmptyDescription>
          An error stopped it. Reload to try again.
        </EmptyDescription>
      </EmptyHeader>
      {/* The router's own page showed the message; developers still need it. */}
      {import.meta.env.DEV ? (
        <pre className="max-w-lg font-mono text-xs whitespace-pre-wrap text-muted-foreground">
          {error.message}
        </pre>
      ) : null}
      <EmptyContent>
        <Button variant="outline" onClick={() => reloadWindow()}>
          Reload
        </Button>
      </EmptyContent>
    </Empty>
  );
}
