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

/** A picture that fails to load hides, and the initials under it show. */
function hide(event: SyntheticEvent<HTMLImageElement>) {
  event.currentTarget.hidden = true;
}

/**
 * A person's picture at a fixed size, so a row never moves as it loads: the
 * initials always draw, and the picture, loaded lazily, covers them once it
 * comes. Without a picture, or when it fails, the initials stay. Decorative:
 * the row names the person in text. It holds no state, so a list of them
 * costs a span and an image each. Other props, such as a `data-` attribute
 * a list styles it by, go on its span.
 */
export function Avatar({
  person,
  size = 20,
  className,
  tooltip,
  ...props
}: Omit<ComponentProps<"span">, "children" | "style"> & {
  person: AvatarPerson;
  /** Its width and height, in pixels. */
  size?: number;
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
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
    >
      {initialsOf(person)}
      {person.avatarUrl ? (
        <img
          // A new address gets a new picture, shown until it fails too.
          key={person.avatarUrl}
          src={person.avatarUrl}
          alt=""
          width={size}
          height={size}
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
