import { Settings2Icon } from "lucide-react";
import type { DiffPreferences } from "@concord/contracts";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function DiffSettingsMenu({
  preferences,
  onChange,
  disabled,
}: {
  preferences: DiffPreferences;
  onChange: (input: Partial<DiffPreferences>) => void;
  disabled: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button size="compact" variant="outline" disabled={disabled} />}
      >
        <Settings2Icon data-icon="inline-start" />
        Diff settings
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Layout</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={preferences.layout}
            onValueChange={(layout) => {
              if (layout === "unified" || layout === "split")
                onChange({ layout });
            }}
          >
            <DropdownMenuRadioItem value="unified">
              Unified
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="split">Split</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Whitespace changes</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={preferences.ignoreWhitespace ? "ignore" : "show"}
            onValueChange={(value) =>
              onChange({ ignoreWhitespace: value === "ignore" })
            }
          >
            <DropdownMenuRadioItem value="show">
              Always show
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="ignore">
              Ignore whitespace
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={preferences.minimizeComments}
          onCheckedChange={(minimizeComments) => onChange({ minimizeComments })}
        >
          Minimize comments
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={preferences.compact}
          onCheckedChange={(compact) => onChange({ compact })}
        >
          Compact line height
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem
          checked={preferences.wrap}
          onCheckedChange={(wrap) => onChange({ wrap })}
        >
          Wrap lines
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
