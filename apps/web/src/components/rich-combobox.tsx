import { useId, useMemo, useState } from "react";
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
} from "@/components/ui/combobox";
import { InputGroupAddon } from "@/components/ui/input-group";

export type RichComboboxOption = {
  value: string;
  label: string;
  badge?: string;
  subtitle?: string | undefined;
  keywords?: string;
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
  value,
  onValueChange,
  onSearch,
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
  "aria-label": ariaLabel,
  "aria-invalid": ariaInvalid,
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  onSearch?: (query: string | null) => void;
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
  "aria-label"?: string;
  "aria-invalid"?: boolean;
}) {
  const [trigger, setTrigger] = useState<HTMLButtonElement | null>(null);
  const [query, setQuery] = useState("");
  const selectedDetailsId = useId();

  const selectedOption = useMemo(
    () => options.find((option) => option.value === value) ?? null,
    [options, value],
  );

  return (
    <Combobox
      value={selectedOption?.value ?? null}
      onValueChange={(next) => onValueChange(next ?? "")}
      query={query}
      onQueryChange={(next) => {
        setQuery(next);
        onSearch?.(next);
      }}
      onOpenChange={(open) => {
        if (open) setQuery("");
        onSearch?.(open ? "" : null);
      }}
      onOpenChangeComplete={(open) => {
        if (!open) trigger?.focus();
      }}
      disabled={disabled}
      autoHighlight
    >
      <ComboboxTrigger
        {...(id && { id })}
        ref={setTrigger}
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
        anchor={trigger}
        aria-label={popupLabel ?? ariaLabel ?? "Select option"}
        className="w-[min(max(var(--anchor-width),22rem),var(--available-width))]"
      >
        <ComboboxInput
          autoFocus
          showTrigger={false}
          aria-label={
            searchLabel ?? `Search ${ariaLabel?.toLowerCase() ?? "options"}`
          }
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
        <ComboboxEmpty className="data-empty:flex">{emptyText}</ComboboxEmpty>
        <ComboboxList
          aria-label={listLabel ?? popupLabel ?? ariaLabel ?? "Options"}
        >
          {options.map((option) => (
            <ComboboxItem
              key={option.value}
              value={option.value}
              label={option.label}
              keywords={[
                option.value,
                option.subtitle,
                option.badge,
                option.keywords,
              ].filter((word): word is string => !!word)}
              data-value={option.value}
            >
              <RichOptionContent option={option} />
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
