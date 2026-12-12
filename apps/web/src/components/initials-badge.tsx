import { personInitials } from "@/domain/backlog/comments";
import { cn } from "@/lib/utils";

/*
 * A person's initials in a neutral circle (`.initials-badge` in styles.css),
 * for people Ajour has no picture of: a comment's author and a person in the
 * mention picker. Decorative: the row names the person in text. A person
 * with a picture uses `Avatar` instead.
 */

/** The badge, as React draws it. A surface places it with `className`. */
export function InitialsBadge({
  name,
  className,
}: {
  name: string;
  className?: string;
}) {
  return (
    <span aria-hidden="true" className={cn("initials-badge", className)}>
      {personInitials(name || "?")}
    </span>
  );
}

/** The same badge as an element, for views CodeMirror draws. */
export function createInitialsBadge(name: string, className?: string) {
  const badge = document.createElement("span");
  badge.className = cn("initials-badge", className);
  badge.setAttribute("aria-hidden", "true");
  badge.textContent = personInitials(name || "?");
  return badge;
}
