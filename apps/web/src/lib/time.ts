import {
  differenceInCalendarDays,
  formatDistanceToNowStrict,
  isYesterday,
} from "date-fns";

export function formatExactTime(iso: string) {
  return new Date(iso).toLocaleString();
}

export function formatRelativeTime(iso: string) {
  const date = new Date(iso);
  if (isYesterday(date)) return "Yesterday";
  if (Math.abs(differenceInCalendarDays(new Date(), date)) > 30)
    return date.toLocaleDateString();
  return formatDistanceToNowStrict(date, { addSuffix: true });
}
