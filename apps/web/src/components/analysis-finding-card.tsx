import type { AnalysisSessionFinding } from "@concord/contracts";
import { AiSourcesTrace } from "@/components/ai-elements";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormattedMessage } from "@/formatted-message";

export function AnalysisFindingCard({
  finding,
}: {
  finding: AnalysisSessionFinding;
}) {
  const uncertaintyVariant =
    finding.uncertainty === "high"
      ? "destructive"
      : finding.uncertainty === "medium"
        ? "secondary"
        : "outline";
  return (
    <Card className="min-w-0 bg-card">
      <CardHeader className="border-b pb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <CardTitle className="text-base font-semibold tracking-tight leading-snug">
            {finding.title}
          </CardTitle>
          <div className="flex shrink-0 flex-wrap gap-1.5">
            <Badge variant="outline" className="capitalize">
              Coverage: {finding.evidenceCoverage.level}
            </Badge>
            <Badge variant={uncertaintyVariant} className="capitalize">
              Uncertainty: {finding.uncertainty}
            </Badge>
          </div>
        </div>
        <div className="pt-2">
          <FormattedMessage
            text={finding.summary}
            className="max-w-[76ch] text-sm leading-6 text-foreground/90"
          />
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-5 pt-4">
        {finding.evidenceReferences.length > 0 ? (
          <section
            aria-label="Evidence references"
            className="flex flex-col gap-2"
          >
            <AiSourcesTrace sources={finding.evidenceReferences} defaultOpen />
            {finding.evidenceCoverage.unavailableSources.map((source) => (
              <p key={source.source} className="text-xs text-muted-foreground">
                <strong className="capitalize">
                  {source.source} unavailable:
                </strong>{" "}
                {source.reason}
              </p>
            ))}
          </section>
        ) : null}

        {finding.relationships.length > 0 ? (
          <section
            aria-label="Finding relationships"
            className="flex flex-col gap-2 border-t pt-4"
          >
            <h4 className="text-xs font-semibold text-muted-foreground">
              Relationships
            </h4>
            <ul className="flex flex-wrap gap-2">
              {finding.relationships.map((relationship, index) => (
                <li
                  key={`${relationship.source}-${relationship.target}-${index}`}
                  className="flex items-center gap-1.5 rounded-md border bg-card px-2.5 py-1 text-xs"
                >
                  <Badge variant="outline" className="font-mono">
                    {relationship.type}
                  </Badge>
                  <span className="font-mono text-muted-foreground">
                    {relationship.source}
                  </span>
                  <span aria-hidden className="text-muted-foreground">
                    →
                  </span>
                  <span className="font-mono text-foreground">
                    {relationship.target}
                  </span>
                  <span className="text-muted-foreground">
                    {relationship.provenance === "human_confirmed"
                      ? "Human-confirmed"
                      : "Agent-discovered"}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </CardContent>
    </Card>
  );
}
