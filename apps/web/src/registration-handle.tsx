import { useState } from "react";
import * as werkli from "@/api/generated/werkli";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";

export function useRegistrationHandle(onChange: () => void, open = true) {
  const [draft, setDraft] = useState<string>();
  const [generation, setGeneration] = useState(0);
  const suggestion = werkli.useGetApiAuthHandle({
    query: {
      queryKey: [...werkli.getGetApiAuthHandleQueryKey(), generation],
      enabled: open,
      staleTime: Infinity,
      gcTime: 0,
      retry: false,
    },
  });
  const handle = draft ?? suggestion.data?.handle ?? "";
  const ready = !!handle && !!suggestion.data && !suggestion.isFetching;
  return {
    handle,
    ready,
    reset: () => {
      setDraft(undefined);
      setGeneration((value) => value + 1);
    },
    field: (
      <Field>
        <div className="flex items-center justify-between gap-2">
          <FieldLabel htmlFor="registration-handle">Handle</FieldLabel>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={suggestion.isFetching}
            onClick={async () => {
              const next = await suggestion.refetch();
              if (next.isSuccess) {
                setDraft(next.data.handle);
                onChange();
              }
            }}
          >
            {suggestion.isFetching
              ? "Checking..."
              : suggestion.isError
                ? "Retry"
                : "Suggest another"}
          </Button>
        </div>
        <Input
          id="registration-handle"
          value={handle}
          required
          pattern="[a-z0-9_]{1,30}"
          maxLength={30}
          autoCapitalize="none"
          spellCheck={false}
          autoComplete="off"
          disabled={suggestion.isFetching}
          onChange={(event) => {
            setDraft(event.target.value);
            onChange();
          }}
          aria-describedby="handle-help handle-preview"
        />
        {suggestion.isError && (
          <p role="alert">Could not suggest a handle. Try again.</p>
        )}
        <strong
          id="handle-preview"
          className="wrap-anywhere"
          aria-live="polite"
        >
          {handle && suggestion.data && `@${handle}@${suggestion.data.domain}`}
        </strong>
        <p id="handle-help" className="text-xs text-muted-foreground">
          Use up to 30 lowercase letters, digits or underscores. This handle is
          permanent. Anyone who can read the repository can see it in Git
          history and link contributions across projects.
        </p>
      </Field>
    ),
  };
}
