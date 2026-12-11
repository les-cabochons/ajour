import type { ComponentProps, SyntheticEvent } from "react";
import { cn } from "@/lib/utils";

export interface AvatarPerson {
  login: string;
  displayName?: string;
  avatarUrl?: string;
}

/** Up to two initials: of the first and last names, or the login's first letter. */
export function initialsOf({ login, displayName }: AvatarPerson) {
  const words = (displayName ?? "").split(/\s+/).filter(Boolean);
  const letters =
    words.length > 1
      ? [words[0]!, words.at(-1)!].map((word) => [...word][0])
      : [[...(words[0] ?? login.replace(/^[^\p{L}\p{N}]+/u, ""))][0]];
  return letters.join("").toUpperCase() || "?";
}

/** The `.avatar` width and height, in pixels. */
const AVATAR_SIZE = 20;

/** A picture that fails to load hides, and the initials under it show. */
function hide(event: SyntheticEvent<HTMLImageElement>) {
  event.currentTarget.hidden = true;
}

/**
 * A person's picture, 20px (`.avatar` in styles.css), so a row never moves
 * as it loads: the initials always draw, and the picture, loaded lazily,
 * covers them once it comes. Without a picture, or when it fails, the
 * initials stay. Decorative: the row names the person in text. It holds no
 * hooks or state, so a list of them costs a span and an image each, the one
 * component a row may mount per row (ui-rules.md). Other props, such as a
 * `data-` attribute a list styles it by, go on its span.
 */
export function Avatar({
  person,
  className,
  tooltip,
  ...props
}: Omit<ComponentProps<"span">, "children" | "style"> & {
  person: AvatarPerson;
  className?: string;
  /** The text a list's `ListTooltip` shows for it. */
  tooltip?: string;
}) {
  return (
    <span
      {...props}
      aria-hidden="true"
      data-slot="avatar"
      data-tooltip={tooltip}
      className={cn("avatar", className)}
    >
      {initialsOf(person)}
      {person.avatarUrl ? (
        <img
          // A new address gets a new picture, shown until it fails too.
          key={person.avatarUrl}
          src={person.avatarUrl}
          alt=""
          width={AVATAR_SIZE}
          height={AVATAR_SIZE}
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={false}
          onError={hide}
        />
      ) : null}
    </span>
  );
}
