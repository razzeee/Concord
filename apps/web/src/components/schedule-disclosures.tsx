import { useEffect, useState } from "react";
import * as concord from "@/api/generated/concord";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";

export function ScheduleDisclosures({
  workspaceId,
  scheduleId,
}: {
  workspaceId: string;
  scheduleId: string;
}) {
  const { data, refetch, error } =
    concord.useGetApiWorkspacesWorkspaceIdSchedulesScheduleIdDisclosures(
      workspaceId,
      scheduleId,
    );
  const [name, setName] = useState("web_fetch");
  const [fields, setFields] = useState("");
  const [invalid, setInvalid] = useState(false);
  const change =
    concord.usePostApiWorkspacesWorkspaceIdSchedulesScheduleIdDisclosures({
      mutation: {
        onSuccess: async (_, variables) => {
          if (variables.data.action !== "preview") {
            setFields("");
            await refetch();
          }
        },
        onError: () => void refetch(),
      },
    });
  useEffect(() => {
    const stream = new EventSource(
      concord.getGetApiWorkspacesWorkspaceIdEventsUrl(workspaceId),
      { withCredentials: true },
    );
    const refresh = () => void refetch();
    for (const event of [
      "workspace.schedule_disclosures_changed",
      "workspace.web_search_changed",
      "workspace.remote_catalog_changed",
    ])
      stream.addEventListener(event, refresh);
    stream.onopen = refresh;
    return () => stream.close();
  }, [workspaceId, refetch]);
  const tool = data?.tools.find((entry) => entry.name === name);
  const preview =
    change.data?.version === data?.version ? change.data : undefined;
  const submit = () => {
    if (!data) return;
    try {
      const args = JSON.parse(fields);
      if (!args || typeof args !== "object" || Array.isArray(args))
        throw new Error();
      const template = { name, args, version: data.version };
      change.mutate({
        workspaceId,
        scheduleId,
        data: preview?.digest
          ? { ...template, action: "approve", digest: preview.digest }
          : { ...template, action: "preview" },
      });
    } catch {
      setInvalid(true);
    }
  };
  return (
    <details className="rounded-md border p-3 text-xs">
      <summary className="cursor-pointer font-medium">
        External requests
      </summary>
      <div className="mt-3 flex flex-col gap-3 wrap-anywhere">
        <p>
          Runs can send the exact fields you approve for each tool. Editing the
          Schedule clears approvals. Cancelling cannot retract sent data.
        </p>
        {data && (
          <>
            {data.approved.length ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>Approved: {data.approved.join(", ")}</span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={change.isPending}
                  onClick={() =>
                    change.mutate({
                      workspaceId,
                      scheduleId,
                      data: { action: "clear", version: data.version },
                    })
                  }
                >
                  Clear approvals
                </Button>
              </div>
            ) : (
              <p>No approved requests</p>
            )}
            <Field>
              <FieldLabel htmlFor="fixed-tool">Tool</FieldLabel>
              <NativeSelect
                id="fixed-tool"
                value={name}
                disabled={change.isPending}
                onChange={(event) => {
                  setName(event.target.value);
                  setFields("");
                  change.reset();
                  setInvalid(false);
                }}
              >
                {data.tools.map((entry) => (
                  <NativeSelectOption key={entry.name} value={entry.name}>
                    {entry.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
            {tool && (
              <details>
                <summary className="cursor-pointer">
                  View input contract
                </summary>
                <p>{tool.description}</p>
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap">
                  {JSON.stringify(tool.inputSchema, null, 2)}
                </pre>
              </details>
            )}
            <Field>
              <FieldLabel htmlFor="fixed-fields">
                Fixed fields as JSON
              </FieldLabel>
              <Textarea
                id="fixed-fields"
                disabled={change.isPending}
                value={fields}
                placeholder={
                  name === "web_fetch"
                    ? '{"url":"https://example.org/notes"}'
                    : name === "web_search"
                      ? '{"query":"release notes"}'
                      : "{}"
                }
                onChange={(event) => {
                  setFields(event.target.value);
                  setInvalid(false);
                  change.reset();
                }}
              />
            </Field>
            {preview?.question && (
              <p className="whitespace-pre-wrap">{preview.question}</p>
            )}
            <Button
              size="sm"
              className="self-start"
              disabled={!fields || !tool || change.isPending}
              onClick={submit}
            >
              {preview?.digest ? "Approve for Runs" : "Preview request"}
            </Button>
          </>
        )}
        {invalid && <p role="alert">Enter a JSON object.</p>}
        {(error || change.error) && (
          <p role="alert">{(error ?? change.error)?.message}</p>
        )}
      </div>
    </details>
  );
}
