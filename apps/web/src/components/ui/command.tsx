"use client";

import * as React from "react";
import * as CommandPrimitive from "@ui-sdk/react/command";
import { cn } from "@/lib/utils";

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { InputGroup, InputGroupAddon } from "@/components/ui/input-group";
import { CheckIcon, SearchIcon } from "lucide-react";

function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Command>) {
  return (
    <CommandPrimitive.Command
      className={cn(
        "flex size-full flex-col overflow-hidden rounded-xl! bg-popover p-1 text-popover-foreground",
        className,
      )}
      {...props}
    />
  );
}

function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = false,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  title?: string;
  description?: string;
  className?: string;
  showCloseButton?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        className={cn(
          "top-1/3 translate-y-0 overflow-hidden rounded-xl! p-0",
          showCloseButton && "**:data-[slot=command-input-wrapper]:pe-11",
          className,
        )}
        showCloseButton={showCloseButton}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function CommandInput({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandInput>) {
  return (
    <div data-slot="command-input-wrapper" className="p-1 pb-0">
      <InputGroup className="h-9! rounded-lg! bg-card shadow-none! *:data-[slot=input-group-addon]:ps-2!">
        <CommandPrimitive.CommandInput
          aria-label={props.placeholder || "Search"}
          className={cn(
            "w-full min-w-0 pe-2 text-base outline-hidden placeholder:text-sm placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
            className,
          )}
          {...props}
        />
        <InputGroupAddon>
          <SearchIcon className="size-4 shrink-0" />
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

function CommandList({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandList>) {
  return (
    <CommandPrimitive.CommandList
      tabIndex={-1}
      className={cn(
        "no-scrollbar max-h-72 scroll-py-1 overflow-x-hidden overflow-y-auto outline-none",
        className,
      )}
      {...props}
    />
  );
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandEmpty>) {
  return (
    <CommandPrimitive.CommandEmpty
      className={cn("py-6 text-center text-sm not-data-empty:py-0", className)}
      {...props}
    />
  );
}

function CommandGroup({
  className,
  heading,
  children,
  ...props
}: Omit<
  React.ComponentProps<typeof CommandPrimitive.CommandGroup>,
  "children"
> & {
  children?: React.ReactNode;
} & {
  heading?: React.ReactNode;
}) {
  return (
    <CommandPrimitive.CommandGroup
      className={cn("overflow-hidden p-1 text-foreground", className)}
      {...props}
    >
      {heading && (
        <CommandPrimitive.CommandGroupLabel className="px-2 py-1.5 text-xs font-semibold text-muted-foreground">
          {heading}
        </CommandPrimitive.CommandGroupLabel>
      )}
      {children}
    </CommandPrimitive.CommandGroup>
  );
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandSeparator>) {
  return (
    <CommandPrimitive.CommandSeparator
      className={cn("-mx-1 h-px bg-border", className)}
      {...props}
    />
  );
}

function CommandItem({
  className,
  children,
  value,
  keywords,
  ...props
}: Omit<
  React.ComponentProps<typeof CommandPrimitive.CommandItem>,
  "children"
> & {
  children?: React.ReactNode;
}) {
  return (
    <CommandPrimitive.CommandItem
      {...(value !== undefined && { value })}
      keywords={keywords ?? (value ? [value] : [])}
      className={cn(
        "group/command-item relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none in-data-[slot=dialog-content]:rounded-lg! data-highlighted:bg-accent data-highlighted:text-accent-foreground data-highlighted:before:absolute data-highlighted:before:start-0 data-highlighted:before:h-4 data-highlighted:before:w-0.5 data-highlighted:before:rounded-full data-highlighted:before:bg-ring data-selected:bg-accent data-selected:text-accent-foreground data-disabled:pointer-events-none data-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-highlighted:*:[svg]:text-accent-foreground data-selected:*:[svg]:text-accent-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <CheckIcon className="ms-auto opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100" />
    </CommandPrimitive.CommandItem>
  );
}

function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.CommandShortcut>) {
  return (
    <CommandPrimitive.CommandShortcut
      className={cn(
        "ms-auto text-xs text-muted-foreground group-data-highlighted/command-item:text-accent-foreground group-data-selected/command-item:text-accent-foreground",
        className,
      )}
      {...props}
    />
  );
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
};
