import { lazy, Suspense, useSyncExternalStore } from "react";
import { localStore } from "@/lib/local-store";

/*
 * Where the app shell mounts the review bot (#987, #988). The runner and
 * the review modules it needs load only once a repository has the bot,
 * and only in the desktop app, so a launch without it loads none of them.
 */

const ReviewBotRunner = lazy(() =>
  import("./review-bot-runner").then((module) => ({
    default: module.ReviewBotRunner,
  })),
);

const readBots = () => localStore.snapshot().deckReviewBots;

export function ReviewBotHost() {
  const bots = useSyncExternalStore(localStore.subscribe, readBots, readBots);
  const desktop = typeof window !== "undefined" && Boolean(window.ajourDesktop);
  if (!desktop || !bots?.length) return null;
  return (
    <Suspense fallback={null}>
      <ReviewBotRunner />
    </Suspense>
  );
}
