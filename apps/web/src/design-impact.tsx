import { useId, useState } from "react";
import type { PenpotSnapshotHistory } from "@concord/contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";

import {
  SaveImpactDraft,
  type ImpactDraftContext,
} from "./save-impact-draft.js";
import { useWorkspaceSlug } from "@/lib/workspace-route";

export type MappedFeature = {
  id: string;
  path: string;
  revision: string | null;
  workspaceId: string;
  connectionId: string;
  draftContext?: ImpactDraftContext | undefined;
};

export function DesignImpact({
  history,
  sourceId,
  objectId,
  feature,
}: {
  history: PenpotSnapshotHistory;
  sourceId: string;
  objectId: string;
  feature: MappedFeature;
}) {
  const { snapshots, sourceStatus } = history;
  const workspaceSlug = useWorkspaceSlug(feature.workspaceId);
  const [beforeId, setBeforeId] = useState("");
  const [afterId, setAfterId] = useState("");
  const idPrefix = useId();
  const [report, setReport] = useState<{
    changes: string[];
    citations: string[];
    evidence: { label: string; href: string }[];
  } | null>(null);
  const before = snapshots.find((snapshot) => snapshot.id === beforeId);
  const after = snapshots.find((snapshot) => snapshot.id === afterId);
  if (snapshots.length < 2)
    return <p>Two recorded snapshots are needed to compare design impact.</p>;
  function compare() {
    if (!before || !after) return;
    const previous = before.objects.find((object) => object.id === objectId);
    const next = after.objects.find((object) => object.id === objectId);
    const changes: string[] = [];
    if (previous && next) {
      if (previous.name !== next.name)
        changes.push(`Name changed from “${previous.name}” to “${next.name}”.`);
      if (previous.kind !== next.kind)
        changes.push(`Kind changed from ${previous.kind} to ${next.kind}.`);
      if (previous.pageId !== next.pageId)
        changes.push("The object moved to a different page.");
      if (!changes.length)
        changes.push("No change in the recorded name, kind or page.");
    } else if (previous)
      changes.push("The mapped object is absent from the after snapshot.");
    else if (next)
      changes.push("The mapped object appears in the after snapshot.");
    else changes.push("The mapped object is absent from both snapshots.");
    const citations = [
      `Affected feature: ${feature.id} has a represented-by mapping to this object.`,
      `${feature.path} · artifact revision ${feature.revision ?? "unknown"}`,
      `Source ${sourceId} · object ${objectId}`,
      ...(
        [
          ["Before", before, previous],
          ["After", after, next],
        ] as const
      ).map(
        ([label, snapshot, object]) =>
          `${label}: ${object ? `${object.kind} “${object.name}”` : "Object absent"} · revision ${snapshot.sourceRevision} · snapshot ${snapshot.id}`,
      ),
      ...(sourceStatus === "current"
        ? []
        : [
            `Current design impact is unknown: the Penpot source is ${sourceStatus}.`,
          ]),
      "This comparison covers recorded object metadata. It does not establish visual or behavior changes, or change the accepted mapping.",
    ];
    const root = `${window.location.origin}/${workspaceSlug}`;
    const evidence = [
      ...(
        [
          ["Before snapshot", before.id],
          ["After snapshot", after.id],
        ] as const
      ).map(([label, snapshot]) => ({
        label,
        href: `${root}/design-evidence?${new URLSearchParams({ source: sourceId, snapshot, object: objectId })}`,
      })),
      ...(feature.revision
        ? [
            {
              label: "Mapped feature",
              href: `${root}/context-evidence?${new URLSearchParams({
                connectionId: feature.connectionId,
                path: feature.path,
                revision: feature.revision,
              })}`,
            },
          ]
        : []),
    ];
    setReport({ changes, citations, evidence });
  }
  return (
    <div className="flex flex-col gap-3">
      <h4 className="font-medium">Compare linked design snapshots</h4>
      {(["Before", "After"] as const).map((label) => {
        const fieldId = `${idPrefix}-${label.toLowerCase()}-snapshot`;
        return (
          <Field key={label}>
            <FieldLabel htmlFor={fieldId}>{label} snapshot</FieldLabel>
            <NativeSelect
              id={fieldId}
              className="w-full"
              value={label === "Before" ? beforeId : afterId}
              onChange={(event) => {
                setReport(null);
                (label === "Before" ? setBeforeId : setAfterId)(
                  event.target.value,
                );
              }}
            >
              <NativeSelectOption value="">Select snapshot</NativeSelectOption>
              {snapshots.map((snapshot) => (
                <NativeSelectOption key={snapshot.id} value={snapshot.id}>
                  Revision {snapshot.sourceRevision} · {snapshot.id}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        );
      })}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!before || !after || before.id === after.id}
        onClick={compare}
      >
        Compare design snapshots
      </Button>
      {report && (
        <section
          aria-label="Design impact report"
          className="flex flex-col gap-2 break-words border-t pt-3"
        >
          <h4 className="font-medium">Design impact report</h4>
          {report.changes.map((change) => (
            <p key={change}>{change}</p>
          ))}
          {report.citations.map((text) => (
            <p className="break-all" key={text}>
              {text}
            </p>
          ))}
          <div className="flex flex-wrap gap-3">
            {report.evidence.map((link) => (
              <a
                className="underline"
                key={link.href}
                href={link.href}
                target="_blank"
                rel="noreferrer"
              >
                {link.label}
              </a>
            ))}
          </div>
          {feature.draftContext && (
            <SaveImpactDraft
              context={feature.draftContext}
              target={feature.id}
              title={`Design impact: ${feature.id}`}
              markdown={() =>
                [
                  ...report.changes,
                  ...report.citations,
                  ...report.evidence.map(
                    (link) => `[${link.label}](${link.href})`,
                  ),
                ].join("\n\n")
              }
            />
          )}
        </section>
      )}
    </div>
  );
}
