import {
  differenceInCalendarDays,
  formatDistanceToNowStrict,
  isYesterday,
  secondsToMinutes,
} from "date-fns";

export function formatMinutesAndSeconds(seconds: number) {
  const minutes = secondsToMinutes(seconds);
  if (!minutes) return `${seconds}s`;
  const remainder = seconds % 60;
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
}

const dateFields = {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
} as const;

export function formatExactTime(iso: string) {
  return new Date(iso).toLocaleString(undefined, {
    ...dateFields,
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function formatRelativeTime(iso: string) {
  const date = new Date(iso);
  if (isYesterday(date)) return "Yesterday";
  if (Math.abs(differenceInCalendarDays(new Date(), date)) > 30)
    return date.toLocaleDateString(undefined, dateFields);
  return formatDistanceToNowStrict(date, { addSuffix: true });
}
