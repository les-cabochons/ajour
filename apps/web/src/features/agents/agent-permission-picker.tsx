import { useId, useState } from "react";
import {
  RiEyeLine,
  RiShieldFlashLine,
  RiShieldUserLine,
  type RemixiconComponentType,
} from "@remixicon/react";
import type { ChatPermission } from "@ajour/shared/agent-runs";
import { TooltipButton } from "@/components/tooltip-button";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  OFFERED_PERMISSIONS,
  PERMISSION_MODES,
} from "@/domain/agents/chat-permission";

/*
 * The composer's permission picker (#1039), as T3 Code's composer has one:
 * a shield button beside Attach image whose icon is the chat's mode, and a
 * popover with the modes as a row of icons, then the mode's name and what
 * it lets the agent do. It gates Ajour's own tools for this chat only.
 */

/** Each mode's icon, on the trigger and in the row of modes. */
const PERMISSION_ICONS: Readonly<
  Record<ChatPermission, RemixiconComponentType>
> = { read: RiEyeLine, ask: RiShieldUserLine, full: RiShieldFlashLine };

export function AgentPermissionPicker({
  value,
  onChange,
}: {
  value: ChatPermission;
  onChange(permission: ChatPermission): void;
}) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const mode = PERMISSION_MODES[value];
  const Icon = PERMISSION_ICONS[value];
  const name = `Permissions: ${mode.label}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipButton
        label={name}
        side="top"
        render={
          <PopoverTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="agent-permission-trigger"
                data-permission={value}
              />
            }
          />
        }
      >
        <Icon />
      </TooltipButton>
      <PopoverContent
        side="top"
        align="start"
        className="agent-permission-popover"
        aria-labelledby={titleId}
      >
        <p id={titleId} className="agent-permission-title">
          Permissions
        </p>
        <ToggleGroup
          aria-labelledby={titleId}
          variant="outline"
          size="sm"
          className="agent-permission-modes"
          value={[value]}
          onValueChange={(values) => {
            const next = values[0] as ChatPermission | undefined;
            if (next) onChange(next);
          }}
        >
          {OFFERED_PERMISSIONS.map((id) => {
            const ModeIcon = PERMISSION_ICONS[id];
            const { label } = PERMISSION_MODES[id];
            return (
              <ToggleGroupItem
                key={id}
                value={id}
                aria-label={label}
                className="agent-permission-mode"
              >
                <ModeIcon aria-hidden="true" />
              </ToggleGroupItem>
            );
          })}
        </ToggleGroup>
        <p className="agent-permission-current" aria-live="polite">
          <span className="agent-permission-name">{mode.label}</span>
          <span className="agent-permission-line">{mode.line}</span>
        </p>
      </PopoverContent>
    </Popover>
  );
}
