import { barY, defineChart } from "@tanstack/charts";
import { scaleBand } from "@tanstack/charts/scales/band";
import { scaleLinear } from "@tanstack/charts/scales/linear";
import { Chart } from "@tanstack/react-charts";

export default function RunCallsChart({ calls }: { calls: number[] }) {
  const data = calls
    .toReversed()
    .map((count, index) => ({ run: String(index + 1), count }));
  const peak = Math.max(...calls);
  const definition = defineChart({
    margin: 0,
    marks: [
      barY(data, {
        x: "run",
        y: "count",
        fill: "var(--primary)",
        fillOpacity: 0.75,
        radius: 2,
      }),
    ],
    scales: {
      x: { scale: () => scaleBand().padding(0.18), axis: false },
      y: { scale: scaleLinear, domain: [0, peak], axis: false },
    },
  });
  return (
    <figure className="grid min-w-0 gap-2 text-xs text-muted-foreground">
      <figcaption className="flex items-center justify-between">
        <span>Provider calls per run</span>
        <span>Peak: {peak.toLocaleString()}</span>
      </figcaption>
      <Chart
        definition={definition}
        height={72}
        ariaLabel="Provider calls per run, oldest to newest"
      />
      <div className="flex justify-between text-2xs">
        <span>Oldest</span>
        <span>Newest</span>
      </div>
    </figure>
  );
}
