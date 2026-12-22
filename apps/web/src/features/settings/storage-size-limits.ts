import { formatBytes } from "./diagnostics-settings-model";

const MB = 1024 ** 2;
const GB = 1024 ** 3;

/** The size limits Settings › Storage offers for Deck's cache. 1 GB is the default. */
export const CAP_CHOICES = [
  { value: 250 * MB, label: "250 MB" },
  { value: 500 * MB, label: "500 MB" },
  { value: GB, label: "1 GB" },
  { value: 2 * GB, label: "2 GB" },
  { value: 5 * GB, label: "5 GB" },
  { value: 10 * GB, label: "10 GB" },
] as const;

/** A cache limit as the page names it, also one set some other way. */
export const capLabel = (capBytes: number) =>
  CAP_CHOICES.find((choice) => choice.value === capBytes)?.label ??
  formatBytes(capBytes);

/** The review clones' size limits (#1005). 10 GB is the default. */
export const CLONE_CAP_CHOICES = [
  { value: 5 * GB, label: "5 GB" },
  { value: 10 * GB, label: "10 GB" },
  { value: 20 * GB, label: "20 GB" },
  { value: 50 * GB, label: "50 GB" },
] as const;

/** A review clones limit as the page names it, also one set some other way. */
export const cloneCapLabel = (capBytes: number) =>
  CLONE_CAP_CHOICES.find((choice) => choice.value === capBytes)?.label ??
  formatBytes(capBytes);
