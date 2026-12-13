import { useState } from "react";
import { ImportIcon } from "lucide-react";
import { usePostApiWorkspacesWorkspaceIdWorkbenchThreadsThreadIdImports as useImport } from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogContent,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Field,
  FieldLabel,
  FieldSet,
  FieldLegend,
} from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast";
import { FormattedMessage } from "./formatted-message";

export function WorkbenchImport({
  workspaceId,
  threadId,
  sources,
  onImported,
}: {
  workspaceId: string;
  threadId: string;
  sources: { id: string; number: number; title: string }[];
  onImported: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [sourceThreadId, setSource] = useState("");
  const [messages, setMessages] = useState<string[]>([]);
  const choices = useImport();
  const preview = useImport();
  const save = useImport();
  const pending = choices.isPending || preview.isPending || save.isPending;
  const error = save.error ?? preview.error ?? choices.error;
  const target = { workspaceId, threadId };
  function load(id: string) {
    setSource(id);
    setMessages([]);
    save.reset();
    preview.reset();
    choices.reset();
    if (id)
      choices.mutate({ ...target, data: { sourceThreadId: id, messages: [] } });
  }
  function submit() {
    const data = { sourceThreadId, messages };
    if (!preview.data) return preview.mutate({ ...target, data });
    save.mutate(
      { ...target, data: { ...data, digest: preview.data.digest } },
      {
        onSuccess: () => {
          setOpen(false);
          toast.success("Summary imported");
          onImported();
        },
      },
    );
  }
  if (!sources.length) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) load("");
        setOpen(next);
      }}
    >
      <DialogTrigger render={<Button size="sm" variant="ghost" />}>
        <ImportIcon data-icon="inline-start" />
        Import messages
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {preview.data ? "Preview summary" : "Import messages"}
          </DialogTitle>
          <DialogDescription>
            Share excerpts and source links with everyone in this thread.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="import-source">Source thread</FieldLabel>
          <NativeSelect
            className="w-full"
            id="import-source"
            value={sourceThreadId}
            disabled={pending}
            onChange={(event) => load(event.target.value)}
          >
            <NativeSelectOption value="">Choose a thread</NativeSelectOption>
            {sources.map((source) => (
              <NativeSelectOption key={source.id} value={source.id}>
                #{source.number} {source.title}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {error ? (
          <p role="alert">{error.message}</p>
        ) : preview.data ? (
          <FormattedMessage text={preview.data.summary} className="text-sm" />
        ) : choices.data?.items.length ? (
          <FieldSet>
            <FieldLegend>Choose up to 10 recent messages</FieldLegend>
            <div className="flex max-h-[40dvh] flex-col gap-3 overflow-y-auto p-1">
              {choices.data.items.map((item) => {
                const checked = messages.includes(item.linkId);
                return (
                  <Field key={item.linkId} orientation="horizontal">
                    <Checkbox
                      id={item.linkId}
                      checked={checked}
                      disabled={pending || (!checked && messages.length === 10)}
                      onCheckedChange={(value) =>
                        setMessages(
                          value
                            ? [...messages, item.linkId]
                            : messages.filter((id) => id !== item.linkId),
                        )
                      }
                    />
                    <FieldLabel htmlFor={item.linkId}>
                      <span className="wrap-anywhere">
                        {item.finding ? "Finding by " : ""}
                        {item.speaker}
                        <span className="block font-normal text-muted-foreground">
                          {item.text}
                        </span>
                      </span>
                    </FieldLabel>
                  </Field>
                );
              })}
            </div>
          </FieldSet>
        ) : choices.data ? (
          <p>No recent messages are available to import.</p>
        ) : null}
        <DialogFooter>
          {error ? (
            <Button onClick={() => load(sourceThreadId)}>
              Reload messages
            </Button>
          ) : (
            <>
              {preview.data && (
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() => preview.reset()}
                >
                  Edit selection
                </Button>
              )}
              <Button disabled={pending || !messages.length} onClick={submit}>
                {pending
                  ? "Working…"
                  : preview.data
                    ? "Import summary"
                    : "Preview summary"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
