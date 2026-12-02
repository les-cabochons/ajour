import { useEffect, useState } from "react";
import type { DeckCacheStorage } from "@ajour/shared/deck";
import { AppPanel, SettingRow } from "@/components/app-surface";
import { Button } from "@/components/ui/button";
import { OptionSelect } from "@/components/ui/option-select";
import { showErrorToast, showToast } from "@/components/ui/toast";
import {
  clearDeckCache,
  clearDeckReviewClones,
  getDeckCacheStorage,
  openDeckReviewClonesFolder,
  openKeptDeckCloneFolders,
  saveDeckCacheCap,
  saveDeckReviewClonesCap,
} from "@/lib/app-api";
import { formatBytes } from "./diagnostics-settings-model";

const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** The size limits Settings › Storage offers. 1 GB is the default. */
const CAP_CHOICES = [
  { value: 250 * MB, label: "250 MB" },
  { value: 500 * MB, label: "500 MB" },
  { value: GB, label: "1 GB" },
  { value: 2 * GB, label: "2 GB" },
  { value: 5 * GB, label: "5 GB" },
  { value: 10 * GB, label: "10 GB" },
] as const;

const capLabel = (capBytes: number) =>
  CAP_CHOICES.find((choice) => choice.value === capBytes)?.label ??
  formatBytes(capBytes);

/** The review clones' size limits (#1005). 10 GB is the default. */
const CLONE_CAP_CHOICES = [
  { value: 5 * GB, label: "5 GB" },
  { value: 10 * GB, label: "10 GB" },
  { value: 20 * GB, label: "20 GB" },
  { value: 50 * GB, label: "50 GB" },
] as const;

const cloneCapLabel = (capBytes: number) =>
  CLONE_CAP_CHOICES.find((choice) => choice.value === capBytes)?.label ??
  formatBytes(capBytes);

const describeClones = (count: number) =>
  count === 0
    ? "No clones."
    : `${count} ${count === 1 ? "repository" : "repositories"} cloned for reviews.`;

const describeEntries = (count: number) =>
  count === 0
    ? "Nothing cached."
    : `${count} ${count === 1 ? "version" : "versions"} of pull requests.`;

const describeKept = (count: number) =>
  `${count} ${count === 1 ? "folder" : "folders"} of local clone checkouts that hold files of yours, or that no clone could check. Ajour never deletes them.`;

/**
 * Settings › Storage (#781): Deck's content cache on this computer, its size
 * and its cap, with Clear cache, and the local clone checkouts Deck kept
 * (ADR 0023), with Open folder. Then Ajour's own review clones (#1005,
 * ADR 0029), with their own size limit, Open folder and Delete clones. The
 * local API owns both; the page never learns where they are on disk.
 */
export function SettingsStoragePage() {
  const [storage, setStorage] = useState<DeckCacheStorage | null>(null);
  const [readFailed, setReadFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    getDeckCacheStorage().then(
      (read) => {
        if (current) setStorage(read);
      },
      () => {
        if (current) setReadFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, []);

  const options: { value: string; label: string }[] = CAP_CHOICES.map(
    ({ value, label }) => ({
      value: String(value),
      label,
    }),
  );
  // A cap set some other way still shows as chosen.
  if (storage && !CAP_CHOICES.some(({ value }) => value === storage.capBytes)) {
    options.push({
      value: String(storage.capBytes),
      label: capLabel(storage.capBytes),
    });
  }

  const saveCap = (next: string) => {
    const capBytes = Number(next);
    if (!storage || busy || capBytes === storage.capBytes) return;
    setBusy(true);
    saveDeckCacheCap(capBytes)
      .then(setStorage, () =>
        showErrorToast({
          title: "Couldn't save the size limit",
          description: "The size limit stays as it was.",
        }),
      )
      .finally(() => setBusy(false));
  };

  const clear = () => {
    setBusy(true);
    clearDeckCache()
      .then(
        (cleared) => {
          setStorage(cleared);
          // Otherwise the section says what stays.
          if (cleared.pendingRemovalCount === 0) showToast("Cache cleared");
        },
        () =>
          showErrorToast({
            title: "Couldn't clear the cache",
            description: "Some cached files may remain.",
          }),
      )
      .finally(() => setBusy(false));
  };

  const openKept = () =>
    openKeptDeckCloneFolders().catch(() =>
      showErrorToast({
        title: "Couldn't open the folder",
        description: "Ajour shows it from the desktop app.",
      }),
    );

  const cloneOptions: { value: string; label: string }[] =
    CLONE_CAP_CHOICES.map(({ value, label }) => ({
      value: String(value),
      label,
    }));
  const cloneCap = storage?.reviewClones.capBytes;
  if (
    cloneCap !== undefined &&
    !CLONE_CAP_CHOICES.some(({ value }) => value === cloneCap)
  ) {
    cloneOptions.push({
      value: String(cloneCap),
      label: cloneCapLabel(cloneCap),
    });
  }

  const saveCloneCap = (next: string) => {
    const capBytes = Number(next);
    if (!storage || busy || capBytes === storage.reviewClones.capBytes) return;
    setBusy(true);
    saveDeckReviewClonesCap(capBytes)
      .then(setStorage, () =>
        showErrorToast({
          title: "Couldn't save the size limit",
          description: "The size limit stays as it was.",
        }),
      )
      .finally(() => setBusy(false));
  };

  const clearClones = () => {
    setBusy(true);
    clearDeckReviewClones()
      .then(
        (cleared) => {
          setStorage(cleared);
          showToast(
            cleared.reviewClones.count === 0
              ? "Clones deleted"
              : "Clones deleted, but those a review reads now",
          );
        },
        () =>
          showErrorToast({
            title: "Couldn't delete the clones",
            description: "Some clones may remain.",
          }),
      )
      .finally(() => setBusy(false));
  };

  const openClones = () =>
    openDeckReviewClonesFolder().catch(() =>
      showErrorToast({
        title: "Couldn't open the folder",
        description: "Ajour shows it from the desktop app.",
      }),
    );

  const locked = !storage || busy;
  return (
    <div className="settings-sections settings-measure">
      <section className="settings-section">
        <h2 className="settings-section-title">Content cache</h2>
        <p className="settings-section-desc">
          Deck keeps the pull requests it reads on this computer, both versions
          of each changed file and the diff, so they open at once. Clear cache
          removes them, and each loads from the code host again when it opens.
          Your draft reviews aren't part of it.
        </p>
        {readFailed ? (
          <p role="alert" className="text-sm text-destructive">
            Couldn't read the content cache.
          </p>
        ) : null}
        {storage && storage.pendingRemovalCount > 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            Some cached files are in use by another program. Ajour removes them
            later.
          </p>
        ) : null}
        <AppPanel>
          <SettingRow
            label="Used"
            // Two lines from the start, so the row keeps its height as it loads.
            description={
              <>
                <span className="block tabular-nums">
                  {storage
                    ? `${formatBytes(storage.sizeBytes)} of ${capLabel(storage.capBytes)}`
                    : "—"}
                </span>
                <span className="block">
                  {storage ? describeEntries(storage.entryCount) : "\u00a0"}
                </span>
              </>
            }
          >
            <Button
              variant="outline"
              size="sm"
              disabled={locked}
              onClick={clear}
            >
              Clear cache
            </Button>
          </SettingRow>
          <SettingRow
            label="Size limit"
            labelFor="deck-cache-cap"
            description="Past it, merged and closed pull requests go first, then those opened longest ago. The pull request on screen stays."
          >
            <OptionSelect
              id="deck-cache-cap"
              value={storage ? String(storage.capBytes) : ""}
              // Until the API answers, no limit is chosen.
              options={storage ? options : [{ value: "", label: "—" }]}
              disabled={locked}
              onChange={saveCap}
            />
          </SettingRow>
          {storage && storage.keptCloneFolderCount > 0 ? (
            <SettingRow
              label="Clone folders kept"
              description={describeKept(storage.keptCloneFolderCount)}
            >
              <Button variant="outline" size="sm" onClick={openKept}>
                Open folder
              </Button>
            </SettingRow>
          ) : null}
        </AppPanel>
      </section>
      <section className="settings-section">
        <h2 className="settings-section-title">Review clones</h2>
        <p className="settings-section-desc">
          When you review a pull request of a repository you have no clone of,
          Ajour clones it here, with your Git sign-in, and reuses it for the
          next review. A clone unused for 14 days goes. Your own clones aren't
          part of it.
        </p>
        <AppPanel>
          <SettingRow
            label="On disk"
            description={
              <>
                <span className="block tabular-nums">
                  {storage
                    ? `${formatBytes(storage.reviewClones.sizeBytes)} of ${cloneCapLabel(storage.reviewClones.capBytes)}`
                    : "—"}
                </span>
                <span className="block">
                  {storage ? describeClones(storage.reviewClones.count) : " "}
                </span>
              </>
            }
          >
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={openClones}>
                Open clones folder
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={locked || storage.reviewClones.count === 0}
                onClick={clearClones}
              >
                Delete clones
              </Button>
            </div>
          </SettingRow>
          <SettingRow
            label="Size limit"
            labelFor="deck-review-clones-cap"
            description="Past it, the clones reviewed longest ago go first. A clone a review reads stays."
          >
            <OptionSelect
              id="deck-review-clones-cap"
              label="Review clones size limit"
              value={storage ? String(storage.reviewClones.capBytes) : ""}
              options={storage ? cloneOptions : [{ value: "", label: "—" }]}
              disabled={locked}
              onChange={saveCloneCap}
            />
          </SettingRow>
        </AppPanel>
      </section>
    </div>
  );
}
