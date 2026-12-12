import type { ComponentProps } from "react";
import { SectionHeading } from "@/components/section-heading";
import { cn } from "@/lib/utils";

/**
 * A Diagnostics section's title, above its card: set as the other settings
 * pages' section titles, with room for a count on the right.
 */
export function DiagnosticsSectionHeading({
  className,
  ...props
}: ComponentProps<typeof SectionHeading>) {
  return (
    <SectionHeading
      className={cn(
        "mt-0 mb-3 h-auto px-0.5 text-[15px] font-semibold text-foreground",
        className,
      )}
      {...props}
    />
  );
}
