import {
  differenceInCalendarDays,
  differenceInSeconds,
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

function compactDuration(seconds: number, showRemainder: boolean) {
  const minutes = secondsToMinutes(seconds);
  if (!minutes) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const primary = hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
  const remainder = hours < 24 ? minutes % 60 : hours % 24;
  return showRemainder && remainder
    ? `${primary} ${remainder}${hours < 24 ? "m" : "h"}`
    : primary;
}

export function formatThreadAge(iso: string) {
  return compactDuration(
    Math.max(0, differenceInSeconds(Date.now(), iso)),
    false,
  );
}

export function formatScheduleTime(iso: string | null | undefined) {
  if (!iso) return "—";
  const seconds = differenceInSeconds(iso, Date.now(), {
    roundingMethod: "round",
  });
  if (Number.isNaN(seconds)) return "—";
  if (seconds >= 0) return `in ${compactDuration(seconds, true)}`;
  return seconds > -60 ? "just now" : `${compactDuration(-seconds, false)} ago`;
}
