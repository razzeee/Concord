import { ChevronDownIcon, ShieldIcon, ShieldOffIcon } from "lucide-react";
import {
  workbenchPermissionModeSchema,
  type WorkbenchPermissionMode,
} from "@concord/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroupButton } from "@/components/ui/input-group";
import { Spinner } from "@/components/ui/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const PERMISSION_MODE_OPTIONS: ReadonlyArray<{
  value: WorkbenchPermissionMode;
  label: string;
  description: string;
}> = [
  {
    value: "supervised",
    label: "Supervised",
    description: "Ask before running build, test, or mutating git commands.",
  },
  {
    value: "full_access",
    label: "Full access",
    description:
      "Auto-approve sandboxed commands in this worktree. Disallowed commands and secrets still require review.",
  },
];

export function formatWorkbenchPermissionMode(
  mode: WorkbenchPermissionMode,
): string {
  return mode === "full_access" ? "Full access" : "Supervised";
}

export function WorkbenchPermissionModePicker({
  value,
  onChange,
  variant = "button",
  disabled = false,
  pending = false,
}: {
  value: WorkbenchPermissionMode;
  onChange: (next: WorkbenchPermissionMode) => void;
  variant?: "composer" | "button";
  disabled?: boolean;
  pending?: boolean;
}) {
  const isFullAccess = value === "full_access";
  const label = formatWorkbenchPermissionMode(value);
  const Icon = isFullAccess ? ShieldOffIcon : ShieldIcon;

  const tooltipText = isFullAccess
    ? "Full access: sandboxed commands run without per-command approval"
    : "Supervised: commands require approval before running";

  const triggerElement =
    variant === "composer" ? (
      <InputGroupButton
        type="button"
        size="sm"
        variant="ghost"
        disabled={disabled || pending}
        aria-label={`Permissions: ${label}`}
        className={cn(
          "h-7 gap-1 px-1 text-xs sm:gap-1.5 sm:px-2",
          isFullAccess
            ? "text-warning hover:text-warning"
            : "text-muted-foreground hover:text-foreground",
        )}
      />
    ) : (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={disabled || pending}
        aria-label={`Permissions: ${label}`}
        className={cn(
          "h-8 gap-1.5 text-xs font-normal",
          isFullAccess && "border-warning/40 text-warning hover:text-warning",
        )}
      />
    );

  const triggerContent = (
    <>
      {pending ? (
        <Spinner className="size-3.5 shrink-0" />
      ) : (
        <Icon className="size-3.5 shrink-0" />
      )}
      <span>{label}</span>
      <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
    </>
  );

  return (
    <DropdownMenu>
      {variant === "composer" ? (
        <Tooltip>
          <TooltipTrigger
            render={<DropdownMenuTrigger render={triggerElement} />}
          >
            {triggerContent}
          </TooltipTrigger>
          <TooltipContent>{tooltipText}</TooltipContent>
        </Tooltip>
      ) : (
        <DropdownMenuTrigger render={triggerElement}>
          {triggerContent}
        </DropdownMenuTrigger>
      )}
      <DropdownMenuContent align="start" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Command permissions</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={(next) => {
              const parsed = workbenchPermissionModeSchema.safeParse(next);
              if (parsed.success && parsed.data !== value) {
                onChange(parsed.data);
              }
            }}
          >
            {PERMISSION_MODE_OPTIONS.map((option) => (
              <DropdownMenuRadioItem
                key={option.value}
                value={option.value}
                closeOnSelect
                className="items-start py-2"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-xs font-medium text-foreground">
                    {option.label}
                  </span>
                  <span className="text-2xs leading-snug text-muted-foreground">
                    {option.description}
                  </span>
                </div>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
