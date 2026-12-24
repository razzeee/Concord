import { useId, useState } from "react";
import type { ContextDraftPreview, DeliveryDecision } from "@werkli/contracts";

export function useDeliveryDecision(
  preview?: Pick<ContextDraftPreview, "contentHash" | "diff" | "reopenDiff">,
) {
  const name = useId();
  const [choice, setChoice] = useState<{
    hash: string;
    value: DeliveryDecision;
  }>();
  const required = preview?.reopenDiff !== undefined;
  const value =
    required && choice?.hash === preview.contentHash ? choice.value : undefined;
  return {
    missing: required && !value,
    data: value ? { deliveryDecision: value } : {},
    diff: value === "reopen" ? preview!.reopenDiff! : (preview?.diff ?? ""),
    field: required && (
      <fieldset className="grid gap-2 text-sm">
        <legend className="mb-2 font-medium">
          Does this change require more implementation?
        </legend>
        <p className="text-muted-foreground">
          The Story stays Done until publication. Reopen moves it to In
          progress.
        </p>
        <div className="flex flex-wrap gap-4">
          {(["keep-done", "reopen"] as const).map((option) => (
            <label key={option} className="flex items-center gap-2">
              <input
                type="radio"
                name={name}
                checked={value === option}
                onChange={() =>
                  setChoice({ hash: preview.contentHash, value: option })
                }
              />
              {option === "keep-done" ? "Keep Done" : "Reopen"}
            </label>
          ))}
        </div>
      </fieldset>
    ),
  };
}
