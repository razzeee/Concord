import { formatExactTime, formatRelativeTime } from "@/lib/time";

export function RelativeTime({
  iso,
  className,
}: {
  iso: string;
  className?: string;
}) {
  return (
    <time dateTime={iso} title={formatExactTime(iso)} className={className}>
      {formatRelativeTime(iso)}
    </time>
  );
}
