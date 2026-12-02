import { useId, useMemo } from "react";
import { SearchIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Combobox,
  ComboboxClear,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxTrigger,
  useComboboxFilter,
} from "@/components/ui/combobox";
import { InputGroupAddon } from "@/components/ui/input-group";

export type RichComboboxOption = {
  value: string;
  label: string;
  badge?: string;
  subtitle?: string;
  keywords?: string;
  disabled?: boolean;
};

export function RichOptionContent({
  option,
  id,
  compact = false,
}: {
  option: Pick<RichComboboxOption, "label" | "badge" | "subtitle">;
  id?: string;
  compact?: boolean;
}) {
  return (
    <span id={id} className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate font-medium" title={option.label}>
          {option.label}
        </span>
        {option.badge ? (
          <Badge variant="secondary" className="shrink-0">
            {option.badge}
          </Badge>
        ) : null}
      </span>
      {!compact && option.subtitle && option.subtitle !== option.label ? (
        <span
          className="truncate font-mono text-xs font-normal text-muted-foreground"
          title={option.subtitle}
        >
          {option.subtitle}
        </span>
      ) : null}
    </span>
  );
}

export function RichCombobox({
  id,
  name,
  value,
  onValueChange,
  options,
  placeholder = "Select an option…",
  searchPlaceholder = "Search…",
  emptyText = "No matching items.",
  clearLabel,
  popupLabel,
  searchLabel,
  listLabel,
  disabled = false,
  compact = false,
  className,
  contentClassName,
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
}: {
  id?: string;
  name?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: RichComboboxOption[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  clearLabel?: string;
  popupLabel?: string;
  searchLabel?: string;
  listLabel?: string;
  disabled?: boolean;
  compact?: boolean;
  className?: string;
  contentClassName?: string;
  "aria-label"?: string;
  "aria-invalid"?: boolean;
}) {
  const { contains } = useComboboxFilter();
  const selectedDetailsId = useId();

  const selectedOption = useMemo(
    () => options.find((option) => option.value === value) ?? null,
    [options, value],
  );

  return (
    <>
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <Combobox
        items={options}
        value={selectedOption}
        onValueChange={(next) => onValueChange(next?.value ?? "")}
        disabled={disabled}
        itemToStringLabel={(option) => option.label}
        isItemEqualToValue={(a, b) => a.value === b.value}
        filter={(option, query) =>
          contains(
            [option.label, option.subtitle, option.badge, option.keywords, option.value]
              .filter(Boolean)
              .join(" "),
            query,
          )
        }
        autoHighlight
      >
        <ComboboxTrigger
          id={id}
          render={<Button type="button" variant="outline" />}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-invalid={ariaInvalid}
          aria-describedby={selectedOption ? selectedDetailsId : undefined}
          data-value={value}
          className={cn(
            "min-w-0 justify-between gap-2 text-left font-normal",
            compact ? "h-8 py-1" : "h-auto min-h-8 py-1.5",
            className,
          )}
        >
          {selectedOption ? (
            <RichOptionContent
              option={selectedOption}
              id={selectedDetailsId}
              compact={compact}
            />
          ) : (
            <span className="truncate text-muted-foreground">{placeholder}</span>
          )}
        </ComboboxTrigger>
        <ComboboxContent
          aria-label={popupLabel ?? ariaLabel ?? "Select option"}
          className={cn(
            "w-[min(max(var(--anchor-width),22rem),var(--available-width))]",
            contentClassName,
          )}
        >
          <ComboboxInput
            showTrigger={false}
            aria-label={searchLabel ?? `Search ${ariaLabel?.toLowerCase() ?? "options"}`}
            placeholder={searchPlaceholder}
          >
            <InputGroupAddon align="inline-start">
              <SearchIcon aria-hidden="true" />
            </InputGroupAddon>
          </ComboboxInput>
          {clearLabel && selectedOption && selectedOption.value !== "" ? (
            <div className="px-1 pt-1">
              <ComboboxClear
                render={<Button type="button" variant="ghost" size="sm" />}
                tabIndex={0}
              >
                {clearLabel}
              </ComboboxClear>
            </div>
          ) : null}
          <ComboboxEmpty>{emptyText}</ComboboxEmpty>
          <ComboboxList aria-label={listLabel ?? popupLabel ?? ariaLabel ?? "Options"}>
            {(option: RichComboboxOption) => (
              <ComboboxItem
                key={option.value}
                value={option}
                disabled={option.disabled}
                data-value={option.value}
              >
                <RichOptionContent option={option} />
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </>
  );
}
