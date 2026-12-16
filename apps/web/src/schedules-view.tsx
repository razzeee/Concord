import { useEffect, useMemo, useRef, useState } from "react";
import {
  ACTIVE_SCHEDULE_RUN_STATUSES,
  type ScheduleTriggerKind,
} from "@concord/contracts";
import { ScheduleDisclosures } from "@/components/schedule-disclosures";
import { ScheduleWebhook } from "@/components/schedule-webhook";
import { Link, useNavigate } from "@tanstack/react-router";
import { useForm, useStore } from "@tanstack/react-form";
import { useDebouncer } from "@tanstack/react-pacer";
import { browserForgeUrl } from "@/lib/git-forge";
import {
  useWorkbenchReadiness,
  WorkspaceSetupHint,
} from "@/components/workspace-readiness";
import { useWorkspaceSlug } from "@/lib/workspace-route";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  BotIcon,
  CalendarClockIcon,
  ChevronRightIcon,
  ClockIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  SquareIcon,
  Trash2Icon,
} from "lucide-react";
import {
  getGetApiWorkspacesWorkspaceIdSchedulesQueryKey,
  getGetApiWorkspacesWorkspaceIdSchedulesScheduleIdInfiniteQueryKey,
  useDeleteApiWorkspacesWorkspaceIdSchedulesScheduleId,
  useGetApiWorkspacesWorkspaceIdAgents,
  useGetApiSession,
  useGetApiWorkspacesWorkspaceIdSchedules,
  useGetApiWorkspacesWorkspaceIdSchedulesScheduleIdInfinite,
  useGetApiWorkspacesWorkspaceIdSkills,
  usePatchApiWorkspacesWorkspaceIdSchedulesScheduleId,
  usePostApiWorkspacesWorkspaceIdSchedules,
  usePostApiWorkspacesWorkspaceIdSchedulesPreview,
  usePostApiWorkspacesWorkspaceIdSchedulesScheduleIdPause,
  usePostApiWorkspacesWorkspaceIdSchedulesScheduleIdResume,
  usePostApiWorkspacesWorkspaceIdSchedulesScheduleIdRunNow,
  usePostApiWorkspacesWorkspaceIdSchedulesScheduleIdRunsRunIdCancel,
} from "@/api/generated/concord";
import type {
  GetApiWorkspacesWorkspaceIdSchedules200SchedulesItem,
  GetApiWorkspacesWorkspaceIdSchedulesScheduleId200RunsItem,
  PostApiWorkspacesWorkspaceIdSchedulesPreview200,
} from "@/api/generated/models";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Dialog, FormDialogContent } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { ComposerSkillMenu } from "@/components/workbench-skill-composer";
import {
  buildComposerMenuItems,
  detectComposerTrigger,
  replaceComposerTrigger,
  type ComposerMenuItem,
  type ComposerSkill,
} from "@/lib/composer-skills";
import { ErrorAlert, ListSkeleton, pageTitle } from "@/lib/page-primitives";
import { cn } from "@/lib/utils";

type ScheduleItem = GetApiWorkspacesWorkspaceIdSchedules200SchedulesItem;
type RunItem = GetApiWorkspacesWorkspaceIdSchedulesScheduleId200RunsItem;

type CadencePreset =
  "hourly" | "daily" | "weekly" | "custom" | "once" | "webhook";

const COMMON_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "Asia/Tokyo",
  "Asia/Singapore",
  "Australia/Sydney",
];

const WEEKDAY_OPTIONS = [
  { value: "1", label: "Monday" },
  { value: "2", label: "Tuesday" },
  { value: "3", label: "Wednesday" },
  { value: "4", label: "Thursday" },
  { value: "5", label: "Friday" },
  { value: "6", label: "Saturday" },
  { value: "0", label: "Sunday" },
];

function getBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return "—";
  const diffSec = Math.round((ts - Date.now()) / 1000);
  const abs = Math.abs(diffSec);
  const past = diffSec < 0;

  if (abs < 60) return past ? "just now" : "in <1m";
  const mins = Math.floor(abs / 60);
  if (mins < 60) return past ? `${mins}m ago` : `in ${mins}m`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    const remMins = mins % 60;
    const label = remMins > 0 && !past ? `${hours}h ${remMins}m` : `${hours}h`;
    return past ? `${label} ago` : `in ${label}`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  const label = remHours > 0 && !past ? `${days}d ${remHours}h` : `${days}d`;
  return past ? `${label} ago` : `in ${label}`;
}

function formatInTimezone(iso: string, timezone: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function formatDuration(
  startedAt: string | null | undefined,
  finishedAt: string | null | undefined,
): string | null {
  if (!startedAt || !finishedAt) return null;
  const ms = new Date(finishedAt).getTime() - new Date(startedAt).getTime();
  if (Number.isNaN(ms) || ms < 0) return null;
  const sec = Math.floor(ms / 1000);
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  return remSec > 0 ? `${mins}m ${remSec}s` : `${mins}m`;
}

function runStatusLabel(status: RunItem["status"]): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "waiting_for_attention":
      return "Waiting";
    case "completed":
      return "Completed";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    case "skipped":
      return "Skipped";
    case "missed":
      return "Missed";
  }
}

function runStatusBadgeVariant(
  status: RunItem["status"],
): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "failed":
    case "missed":
      return "destructive";
    case "waiting_for_attention":
      return "default";
    case "completed":
    case "running":
    case "queued":
      return "secondary";
    case "cancelled":
    case "skipped":
      return "outline";
  }
}

function getAllIanaTimezones(browserTz: string, currentTz?: string): string[] {
  const supported =
    typeof Intl !== "undefined" &&
    "supportedValuesOf" in Intl &&
    typeof Intl.supportedValuesOf === "function"
      ? (Intl.supportedValuesOf("timeZone") as string[])
      : COMMON_TIMEZONES;
  const set = new Set<string>([browserTz, ...supported]);
  if (currentTz) set.add(currentTz);
  return [...set];
}

function toDatetimeLocalValue(iso: string | null, timezone: string): string {
  const date = iso ? new Date(iso) : new Date(Date.now() + 3600_000);
  if (Number.isNaN(date.getTime())) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
    const get = (type: string) =>
      parts.find((p) => p.type === type)?.value ?? "00";
    const h = get("hour") === "24" ? "00" : get("hour");
    return `${get("year")}-${get("month")}-${get("day")}T${h}:${get("minute")}`;
  } catch {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
  }
}

function wallClockLocalToUtcIso(
  localValue: string,
  timezone: string,
): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(
    localValue.trim(),
  );
  if (!match) return null;
  const [, y, mo, d, h, mi] = match;
  const target = {
    year: Number.parseInt(y!, 10),
    month: Number.parseInt(mo!, 10),
    day: Number.parseInt(d!, 10),
    hour: Number.parseInt(h!, 10),
    minute: Number.parseInt(mi!, 10),
  };
  const targetUtcMs = Date.UTC(
    target.year,
    target.month - 1,
    target.day,
    target.hour,
    target.minute,
    0,
    0,
  );
  try {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    let candidateMs = targetUtcMs;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const parts = fmt.formatToParts(new Date(candidateMs));
      const getNum = (type: string) =>
        Number.parseInt(parts.find((p) => p.type === type)?.value ?? "0", 10);
      const ay = getNum("year");
      const amo = getNum("month");
      const ad = getNum("day");
      const ah = getNum("hour") === 24 ? 0 : getNum("hour");
      const ami = getNum("minute");
      if (
        ay === target.year &&
        amo === target.month &&
        ad === target.day &&
        ah === target.hour &&
        ami === target.minute
      ) {
        return new Date(candidateMs).toISOString();
      }
      const actualUtcMs = Date.UTC(ay, amo - 1, ad, ah, ami, 0, 0);
      candidateMs += targetUtcMs - actualUtcMs;
    }
    return new Date(candidateMs).toISOString();
  } catch {
    const fallback = new Date(localValue);
    return Number.isNaN(fallback.getTime()) ? null : fallback.toISOString();
  }
}

function inferPresetFromSchedule(
  schedule: ScheduleItem | null,
  fallbackTimezone: string,
): {
  preset: CadencePreset;
  minute: string;
  hour: string;
  weekday: string;
  customCron: string;
  runAtLocal: string;
} {
  const tz = schedule?.timezone ?? fallbackTimezone;
  if (!schedule) {
    return {
      preset: "daily",
      minute: "00",
      hour: "02",
      weekday: "1",
      customCron: "0 2 * * *",
      runAtLocal: toDatetimeLocalValue(null, tz),
    };
  }
  if (schedule.triggerKind !== "recurring") {
    return {
      preset: schedule.triggerKind,
      minute: "00",
      hour: "02",
      weekday: "1",
      customCron: "0 2 * * *",
      runAtLocal: toDatetimeLocalValue(schedule.runAt, tz),
    };
  }
  const cron = (schedule.cronExpression ?? "0 2 * * *").trim();
  const parts = cron.split(/\s+/);
  if (parts.length === 5) {
    const [m, h, dom, mon, dow] = parts as [
      string,
      string,
      string,
      string,
      string,
    ];
    if (
      /^\d+$/.test(m) &&
      h === "*" &&
      dom === "*" &&
      mon === "*" &&
      dow === "*"
    ) {
      return {
        preset: "hourly",
        minute: m.padStart(2, "0"),
        hour: "02",
        weekday: "1",
        customCron: cron,
        runAtLocal: toDatetimeLocalValue(null, tz),
      };
    }
    if (
      /^\d+$/.test(m) &&
      /^\d+$/.test(h) &&
      dom === "*" &&
      mon === "*" &&
      dow === "*"
    ) {
      return {
        preset: "daily",
        minute: m.padStart(2, "0"),
        hour: h.padStart(2, "0"),
        weekday: "1",
        customCron: cron,
        runAtLocal: toDatetimeLocalValue(null, tz),
      };
    }
    if (
      /^\d+$/.test(m) &&
      /^\d+$/.test(h) &&
      dom === "*" &&
      mon === "*" &&
      /^[0-6]$/.test(dow)
    ) {
      return {
        preset: "weekly",
        minute: m.padStart(2, "0"),
        hour: h.padStart(2, "0"),
        weekday: dow,
        customCron: cron,
        runAtLocal: toDatetimeLocalValue(null, tz),
      };
    }
  }
  return {
    preset: "custom",
    minute: "00",
    hour: "02",
    weekday: "1",
    customCron: cron,
    runAtLocal: toDatetimeLocalValue(null, tz),
  };
}

function buildCronFromPreset(
  preset: CadencePreset,
  minute: string,
  hour: string,
  weekday: string,
  customCron: string,
): string {
  const m = Number.parseInt(minute, 10) || 0;
  const h = Number.parseInt(hour, 10) || 0;
  switch (preset) {
    case "hourly":
      return `${m} * * * *`;
    case "daily":
      return `${m} ${h} * * *`;
    case "weekly":
      return `${m} ${h} * * ${weekday}`;
    case "custom":
      return customCron.trim();
    case "once":
    case "webhook":
      return "";
  }
}

export function SchedulesView({
  workspaceId,
  canManage,
  initialScheduleId,
  runId,
  openNewOnMount = false,
}: {
  workspaceId: string;
  canManage: boolean;
  initialScheduleId?: string | undefined;
  runId?: string | undefined;
  openNewOnMount?: boolean;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const [selectedId, setSelectedId] = useState<string | null>(
    initialScheduleId ?? null,
  );
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogSessionKey, setDialogSessionKey] = useState(0);
  const [editingSchedule, setEditingSchedule] = useState<ScheduleItem | null>(
    null,
  );
  const [actionError, setActionError] = useState<string | null>(null);

  const workspaceSlug = useWorkspaceSlug(workspaceId);
  const session = useGetApiSession();
  const listQuery = useGetApiWorkspacesWorkspaceIdSchedules(workspaceId, {
    query: { refetchInterval: 15_000 },
  });

  const schedules = listQuery.data?.schedules ?? [];
  const hasPrimaryRepo =
    listQuery.data?.hasPrimaryApplicationRepository ?? false;
  const readiness = useWorkbenchReadiness(workspaceId, canManage, false);
  const isDialogOpen =
    canManage &&
    (dialogOpen || openNewOnMount) &&
    (editingSchedule !== null ||
      (hasPrimaryRepo && !readiness.checking && !readiness.missing));
  const canRunSchedule = (schedule: ScheduleItem) =>
    hasPrimaryRepo &&
    !readiness.checking &&
    !readiness.missing &&
    !!schedule.agentProfileId &&
    schedule.agentProfileEnabled;
  const primaryDefaultBranch = listQuery.data?.primaryDefaultBranch ?? "main";

  const activeSelectedId = useMemo(() => {
    const candidate = selectedId ?? initialScheduleId ?? null;
    if (candidate && schedules.some((s) => s.id === candidate)) {
      return candidate;
    }
    return null;
  }, [selectedId, initialScheduleId, schedules]);

  const missingLinkedSchedule = Boolean(initialScheduleId && !activeSelectedId);
  const desktopFallbackId = missingLinkedSchedule
    ? null
    : (activeSelectedId ?? schedules[0]?.id ?? null);
  const selectedRunId =
    activeSelectedId === initialScheduleId ? runId : undefined;

  const detailQuery = useGetApiWorkspacesWorkspaceIdSchedulesScheduleIdInfinite(
    workspaceId,
    desktopFallbackId ?? "",
    {
      limit: 20,
      ...(selectedRunId !== undefined ? { runId: selectedRunId } : {}),
    },
    {
      query: {
        enabled: Boolean(desktopFallbackId),
        refetchInterval: 10_000,
        initialPageParam: 0,
        getNextPageParam: (lastPage, _pages, offset = 0) =>
          !selectedRunId && lastPage.hasMore && lastPage.runs.length > 0
            ? offset + lastPage.runs.length
            : undefined,
      },
    },
  );

  const pauseMutation =
    usePostApiWorkspacesWorkspaceIdSchedulesScheduleIdPause();
  const resumeMutation =
    usePostApiWorkspacesWorkspaceIdSchedulesScheduleIdResume();
  const deleteMutation = useDeleteApiWorkspacesWorkspaceIdSchedulesScheduleId();
  const runNowMutation =
    usePostApiWorkspacesWorkspaceIdSchedulesScheduleIdRunNow();
  const cancelRunMutation =
    usePostApiWorkspacesWorkspaceIdSchedulesScheduleIdRunsRunIdCancel();

  const invalidateSchedules = async (scheduleId?: string) => {
    await queryClient.invalidateQueries({
      queryKey: getGetApiWorkspacesWorkspaceIdSchedulesQueryKey(workspaceId),
    });
    if (scheduleId) {
      await queryClient.invalidateQueries({
        queryKey:
          getGetApiWorkspacesWorkspaceIdSchedulesScheduleIdInfiniteQueryKey(
            workspaceId,
            scheduleId,
          ),
      });
    }
  };

  const runScheduleAction = async (
    action: () => Promise<void>,
    fallbackMessage: string,
  ) => {
    setActionError(null);
    try {
      await action();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : fallbackMessage);
    }
  };

  const handlePause = (scheduleId: string) =>
    runScheduleAction(async () => {
      await pauseMutation.mutateAsync({ workspaceId, scheduleId });
      await invalidateSchedules(scheduleId);
    }, "Failed to pause schedule.");

  const handleResume = (scheduleId: string) =>
    runScheduleAction(async () => {
      await resumeMutation.mutateAsync({ workspaceId, scheduleId });
      await invalidateSchedules(scheduleId);
    }, "Failed to resume schedule.");

  const handleRunNow = (scheduleId: string) =>
    runScheduleAction(async () => {
      await runNowMutation.mutateAsync({ workspaceId, scheduleId });
      await invalidateSchedules(scheduleId);
      setSelectedId(scheduleId);
    }, "Failed to start run.");

  const handleCancelRun = (scheduleId: string, runId: string) =>
    runScheduleAction(async () => {
      await cancelRunMutation.mutateAsync({ workspaceId, scheduleId, runId });
      await invalidateSchedules(scheduleId);
    }, "Failed to cancel run.");

  const handleDelete = (scheduleId: string) =>
    runScheduleAction(async () => {
      await deleteMutation.mutateAsync({ workspaceId, scheduleId });
      if (selectedId === scheduleId) setSelectedId(null);
      await invalidateSchedules();
      queryClient.removeQueries({
        queryKey:
          getGetApiWorkspacesWorkspaceIdSchedulesScheduleIdInfiniteQueryKey(
            workspaceId,
            scheduleId,
          ),
      });
    }, "Failed to delete schedule.");

  const grouped = useMemo(() => {
    const attention: ScheduleItem[] = [];
    const active: ScheduleItem[] = [];
    const paused: ScheduleItem[] = [];
    const completed: ScheduleItem[] = [];

    for (const s of schedules) {
      if (s.needsAttention) attention.push(s);
      else if (s.status === "active") active.push(s);
      else if (s.status === "paused") paused.push(s);
      else completed.push(s);
    }
    return { attention, active, paused, completed };
  }, [schedules]);

  const detail = detailQuery.data?.pages[0];
  const detailSchedule =
    detail?.schedule ??
    schedules.find((s) => s.id === desktopFallbackId) ??
    null;
  const detailRuns = useMemo(() => {
    const runs = new Map<string, RunItem>();
    for (const page of detailQuery.data?.pages ?? []) {
      for (const run of page.runs) runs.set(run.id, run);
    }
    return [...runs.values()];
  }, [detailQuery.data]);
  const detailNextRuns = detail?.nextRuns ?? [];

  const openCreateDialog = () => {
    setEditingSchedule(null);
    setDialogSessionKey((k) => k + 1);
    setDialogOpen(true);
  };

  const openEditDialog = (schedule: ScheduleItem) => {
    setEditingSchedule(schedule);
    setDialogSessionKey((k) => k + 1);
    setDialogOpen(true);
  };

  const handleDialogOpenChange = (nextOpen: boolean) => {
    setDialogOpen(nextOpen);
    if (!nextOpen && openNewOnMount) {
      void navigate({
        to: "/$workspaceSlug/schedules",
        params: { workspaceSlug },
        search: activeSelectedId ? { scheduleId: activeSelectedId } : {},
        replace: true,
      });
    }
  };

  const selectSchedule = (id: string) => {
    setSelectedId(id);
    void navigate({
      to: "/$workspaceSlug/schedules",
      params: { workspaceSlug },
      search: { scheduleId: id },
      replace: true,
    });
  };

  const clearSelection = () => {
    setSelectedId(null);
    void navigate({
      to: "/$workspaceSlug/schedules",
      params: { workspaceSlug },
      search: {},
      replace: true,
    });
  };

  const header = (
    <div className="flex flex-col gap-4 border-b pb-5 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0">
        <h1 className={pageTitle}>Schedules</h1>
        <p className="mt-1.5 max-w-[66ch] text-sm leading-6 text-muted-foreground">
          Start a Workbench thread at a set time or by webhook.
        </p>
      </div>
      {canManage && hasPrimaryRepo ? (
        <Button
          className="shrink-0 sm:mt-1"
          onClick={openCreateDialog}
          disabled={readiness.checking || !!readiness.missing}
        >
          <PlusIcon data-icon="inline-start" />
          New schedule
        </Button>
      ) : null}
    </div>
  );

  if (listQuery.isSuccess && !initialScheduleId && !hasPrimaryRepo) {
    return (
      <div className="flex flex-col gap-6">
        {header}
        <Empty variant="outline">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarClockIcon />
            </EmptyMedia>
            <EmptyTitle>
              Set up the application repository for schedules
            </EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            {" "}
            <WorkspaceSetupHint
              workspaceId={workspaceId}
              missing={readiness.missing ?? "application"}
              onRetry={readiness.retry}
            />
          </EmptyContent>
        </Empty>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {header}

      {canManage && readiness.missing ? (
        <WorkspaceSetupHint
          workspaceId={workspaceId}
          missing={readiness.missing}
          onRetry={readiness.retry}
        />
      ) : null}

      {actionError && (
        <Alert variant="destructive">
          <AlertTriangleIcon className="size-4" />
          <AlertTitle>Action failed</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      {listQuery.isPending ? (
        <ListSkeleton label="Loading schedules" rows={2} />
      ) : listQuery.isError ? (
        <ErrorAlert
          title="Could not load schedules"
          message={listQuery.error.message}
          onRetry={() => void listQuery.refetch()}
        />
      ) : missingLinkedSchedule ? (
        <Empty variant="outline">
          <EmptyHeader>
            <EmptyTitle>This schedule was not found.</EmptyTitle>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" variant="outline" onClick={clearSelection}>
              Back to schedules
            </Button>
          </EmptyContent>
        </Empty>
      ) : schedules.length === 0 ? (
        <Empty variant="outline">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <CalendarClockIcon />
            </EmptyMedia>
            <EmptyTitle>No schedules yet</EmptyTitle>
            <EmptyDescription>
              Define a recurring, one-off or webhook Schedule for nightly test
              cleanup, canonical context drift checks, or periodic repository
              audits.
            </EmptyDescription>
          </EmptyHeader>
          {canManage ? (
            <EmptyContent>
              <Button
                size="sm"
                onClick={openCreateDialog}
                disabled={readiness.checking || !!readiness.missing}
              >
                <PlusIcon data-icon="inline-start" />
                New schedule
              </Button>
            </EmptyContent>
          ) : null}
        </Empty>
      ) : (
        <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div
            className={cn(
              "flex-col gap-5",
              activeSelectedId ? "hidden md:flex" : "flex",
            )}
          >
            {grouped.attention.length > 0 && (
              <LedgerGroup
                workspaceId={workspaceId}
                title={`Needs attention (${grouped.attention.length})`}
                tone="attention"
                items={grouped.attention}
                selectedId={desktopFallbackId}
                canManage={canManage}
                onSelect={selectSchedule}
                onRunNow={handleRunNow}
                canRunSchedule={canRunSchedule}
                onPause={handlePause}
                onResume={handleResume}
              />
            )}
            {grouped.active.length > 0 && (
              <LedgerGroup
                workspaceId={workspaceId}
                title={`Active (${grouped.active.length})`}
                tone="active"
                items={grouped.active}
                selectedId={desktopFallbackId}
                canManage={canManage}
                onSelect={selectSchedule}
                onRunNow={handleRunNow}
                canRunSchedule={canRunSchedule}
                onPause={handlePause}
                onResume={handleResume}
              />
            )}
            {grouped.paused.length > 0 && (
              <LedgerGroup
                workspaceId={workspaceId}
                title={`Paused (${grouped.paused.length})`}
                tone="muted"
                items={grouped.paused}
                selectedId={desktopFallbackId}
                canManage={canManage}
                onSelect={selectSchedule}
                onRunNow={handleRunNow}
                canRunSchedule={canRunSchedule}
                onPause={handlePause}
                onResume={handleResume}
              />
            )}
            {grouped.completed.length > 0 && (
              <LedgerGroup
                workspaceId={workspaceId}
                title={`Completed (${grouped.completed.length})`}
                tone="muted"
                items={grouped.completed}
                selectedId={desktopFallbackId}
                canManage={canManage}
                onSelect={selectSchedule}
                onRunNow={handleRunNow}
                canRunSchedule={canRunSchedule}
                onPause={handlePause}
                onResume={handleResume}
              />
            )}
          </div>

          <div
            className={cn(
              "min-w-0 rounded-lg border bg-card",
              activeSelectedId ? "block" : "hidden md:block",
            )}
          >
            {detailSchedule ? (
              <div className="divide-y">
                <div className="flex flex-col gap-3 p-4">
                  <button
                    type="button"
                    onClick={clearSelection}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground md:hidden"
                  >
                    <ArrowLeftIcon className="size-3.5" />
                    Back to schedules
                  </button>

                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="wrap-anywhere text-base font-semibold">
                          {detailSchedule.name}
                        </h2>
                        <Badge
                          variant={
                            detailSchedule.status === "active"
                              ? "secondary"
                              : "outline"
                          }
                        >
                          {detailSchedule.status === "active"
                            ? "Active"
                            : detailSchedule.status === "paused"
                              ? "Paused"
                              : "Completed"}
                        </Badge>
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {detailSchedule.cadenceSummary}
                      </p>
                    </div>
                  </div>

                  {detailSchedule.status === "paused" &&
                    detailSchedule.pauseReason && (
                      <Alert
                        variant={
                          detailSchedule.consecutiveFailures >= 3
                            ? "destructive"
                            : "default"
                        }
                      >
                        <AlertTriangleIcon className="size-4" />
                        <AlertTitle>{detailSchedule.pauseReason}</AlertTitle>
                        {canManage && (
                          <AlertDescription className="mt-1">
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => handleResume(detailSchedule.id)}
                              disabled={resumeMutation.isPending}
                            >
                              Resume schedule
                            </Button>
                          </AlertDescription>
                        )}
                      </Alert>
                    )}

                  {canManage && !detailSchedule.agentProfileEnabled ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      The configured workspace bot is unavailable. Edit this
                      schedule to select an enabled bot.
                    </p>
                  ) : null}
                  {canManage && (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        size="sm"
                        onClick={() => handleRunNow(detailSchedule.id)}
                        disabled={
                          runNowMutation.isPending ||
                          !canRunSchedule(detailSchedule)
                        }
                      >
                        <PlayIcon data-icon="inline-start" />
                        Run now
                      </Button>
                      {detailSchedule.status === "active" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handlePause(detailSchedule.id)}
                          disabled={pauseMutation.isPending}
                        >
                          <PauseIcon data-icon="inline-start" />
                          Pause
                        </Button>
                      ) : detailSchedule.status === "paused" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => handleResume(detailSchedule.id)}
                          disabled={resumeMutation.isPending}
                        >
                          <PlayIcon data-icon="inline-start" />
                          Resume
                        </Button>
                      ) : null}
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => openEditDialog(detailSchedule)}
                      >
                        <PencilIcon data-icon="inline-start" />
                        Edit
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost-destructive"

                        onClick={() => handleDelete(detailSchedule.id)}
                        disabled={deleteMutation.isPending}
                      >
                        <Trash2Icon data-icon="inline-start" />
                        Delete
                      </Button>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-3 p-4">
                  <div className="flex flex-col gap-1">
                    <div className="text-sm font-semibold">Prompt</div>
                    <p className="text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
                      {detailSchedule.prompt}
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <BotIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="wrap-anywhere">
                        {detailSchedule.agentProfileName ?? "Missing bot"}
                        {detailSchedule.modelOverride
                          ? ` · ${detailSchedule.modelOverride}`
                          : detailSchedule.agentProfileModel
                            ? ` · ${detailSchedule.agentProfileModel}`
                            : ""}
                      </span>
                    </div>
                    <div className="flex min-w-0 items-center gap-1.5">
                      <GitBranchIcon className="size-3.5 shrink-0 text-muted-foreground" />
                      <span className="font-mono wrap-anywhere">
                        base:{" "}
                        {detailSchedule.baseBranch || primaryDefaultBranch}
                      </span>
                    </div>
                  </div>

                  {canManage &&
                    detailSchedule.createdByUserId ===
                      session.data?.user.id && (
                      <>
                        <ScheduleDisclosures
                          key={detailSchedule.id}
                          workspaceId={workspaceId}
                          scheduleId={detailSchedule.id}
                        />
                        {!session.data?.impersonation && (
                          <ScheduleWebhook
                            key={`webhook-${detailSchedule.id}`}
                            scheduleActive={detailSchedule.status === "active"}
                            workspaceId={workspaceId}
                            scheduleId={detailSchedule.id}
                          />
                        )}
                      </>
                    )}
                  {detailNextRuns.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                      <div className="text-sm font-semibold">Next 3 runs</div>
                      <ul className="flex flex-col gap-1 font-mono text-2xs text-muted-foreground">
                        {detailNextRuns.map((iso) => (
                          <li
                            key={iso}
                            className="flex items-center justify-between gap-2"
                          >
                            <span>
                              {formatInTimezone(iso, detailSchedule.timezone)}
                            </span>
                            <span className="text-foreground">
                              {formatRelativeTime(iso)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-3 p-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold">
                      {selectedRunId ? "Selected run" : "Run history"}
                    </h3>
                    {detail && (
                      <span className="font-mono text-2xs text-muted-foreground">
                        {detail.totalRuns} run
                        {detail.totalRuns === 1 ? "" : "s"}
                      </span>
                    )}
                  </div>

                  {selectedRunId && (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => selectSchedule(detailSchedule.id)}
                    >
                      Show all runs
                    </Button>
                  )}
                  {detailQuery.isPending ? (
                    <ListSkeleton label="Loading schedule runs" rows={1} />
                  ) : detailQuery.isError &&
                    !detailQuery.isFetchNextPageError ? (
                    <ErrorAlert
                      title="Could not load schedule runs"
                      message={detailQuery.error.message}
                      onRetry={() => void detailQuery.refetch()}
                    />
                  ) : detailRuns.length === 0 ? (
                    <p className="py-4 text-xs text-muted-foreground">
                      {selectedRunId
                        ? "This run was not found."
                        : "No runs recorded yet."}
                    </p>
                  ) : (
                    <>
                      <ol className="flex flex-col gap-2.5">
                        {detailRuns.map((run) => {
                          const duration = formatDuration(
                            run.startedAt,
                            run.finishedAt,
                          );
                          const isActiveRun =
                            ACTIVE_SCHEDULE_RUN_STATUSES.includes(run.status);
                          const needsApproval =
                            run.pendingApprovalCount > 0 ||
                            run.statusReason
                              ?.toLowerCase()
                              .includes("approval");
                          const offerAction =
                            canManage &&
                            run.status === "waiting_for_attention" &&
                            !run.profileRestriction;

                          return (
                            <li
                              key={run.id}
                              className="flex flex-col gap-2 rounded-md border p-3 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <Badge
                                    variant={runStatusBadgeVariant(run.status)}
                                  >
                                    {runStatusLabel(run.status)}
                                  </Badge>
                                  <span className="text-muted-foreground">
                                    {run.triggerSource === "manual"
                                      ? `Manual${run.triggeredByName ? ` · ${run.triggeredByName}` : ""}`
                                      : run.triggerSource === "webhook"
                                        ? "Webhook"
                                        : "Scheduled"}
                                  </span>
                                  <span className="font-mono text-2xs text-muted-foreground">
                                    {formatRelativeTime(run.createdAt)}
                                  </span>
                                </div>
                                {duration && (
                                  <span className="font-mono text-2xs text-muted-foreground">
                                    {duration}
                                  </span>
                                )}
                              </div>

                              {run.statusReason && (
                                <p className="text-xs text-muted-foreground">
                                  {run.statusReason}
                                </p>
                              )}

                              <div className="flex flex-wrap items-center gap-2 font-mono text-2xs text-muted-foreground">
                                {run.worktreeCleaned && (
                                  <Badge variant="outline">
                                    No changes (cleaned)
                                  </Badge>
                                )}
                                {!run.worktreeCleaned &&
                                  run.changedFilesCount !== null &&
                                  run.changedFilesCount > 0 && (
                                    <Badge variant="outline">
                                      +{run.changedFilesCount}{" "}
                                      {run.changedFilesCount === 1
                                        ? "file"
                                        : "files"}
                                    </Badge>
                                  )}
                                {run.branch && !run.worktreeCleaned && (
                                  <span className="truncate">{run.branch}</span>
                                )}
                                {run.pullRequestNumber &&
                                  run.pullRequestUrl && (
                                    <a
                                      href={browserForgeUrl(run.pullRequestUrl)}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="inline-flex items-center gap-1 text-primary hover:underline"
                                    >
                                      PR #{run.pullRequestNumber}
                                      <ExternalLinkIcon className="size-3" />
                                    </a>
                                  )}
                              </div>

                              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                {run.threadNumber && (
                                  <Button
                                    size="xs"
                                    variant={
                                      offerAction ? "default" : "outline"
                                    }
                                    render={
                                      <Link
                                        to="/$workspaceSlug/workbench/$threadNumber"
                                        params={{
                                          workspaceSlug,
                                          threadNumber: String(
                                            run.threadNumber,
                                          ),
                                        }}
                                      />
                                    }
                                  >
                                    {offerAction
                                      ? needsApproval
                                        ? "Review command"
                                        : "Answer in Workbench"
                                      : "Open in Workbench"}
                                  </Button>
                                )}
                                {run.status === "missed" && canManage && (
                                  <Button
                                    size="xs"
                                    onClick={() =>
                                      handleRunNow(detailSchedule.id)
                                    }
                                    disabled={
                                      runNowMutation.isPending ||
                                      !canRunSchedule(detailSchedule)
                                    }
                                  >
                                    Run now
                                  </Button>
                                )}
                                {isActiveRun &&
                                  canManage &&
                                  run.profileRestriction !== "private" && (
                                    <Button
                                      size="xs"
                                      variant="ghost-destructive"

                                      onClick={() =>
                                        handleCancelRun(
                                          detailSchedule.id,
                                          run.id,
                                        )
                                      }
                                      disabled={cancelRunMutation.isPending}
                                    >
                                      <SquareIcon data-icon="inline-start" />
                                      Cancel
                                    </Button>
                                  )}
                              </div>
                            </li>
                          );
                        })}
                      </ol>
                      {detailQuery.isFetchNextPageError && (
                        <ErrorAlert
                          title="Could not load more runs"
                          message={detailQuery.error.message}
                          onRetry={() => void detailQuery.fetchNextPage()}
                        />
                      )}
                      {detailQuery.hasNextPage &&
                        !detailQuery.isFetchNextPageError && (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={detailQuery.isFetching}
                            onClick={() => void detailQuery.fetchNextPage()}
                          >
                            Show more runs
                          </Button>
                        )}
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="p-8 text-center text-xs text-muted-foreground">
                Select a Schedule to inspect its timing and Run history.
              </div>
            )}
          </div>
        </div>
      )}

      {canManage && (
        <ScheduleFormDialog
          key={`${dialogSessionKey}-${editingSchedule?.id ?? "new"}`}
          open={isDialogOpen}
          onOpenChange={handleDialogOpenChange}
          workspaceId={workspaceId}
          editing={editingSchedule}
          primaryDefaultBranch={primaryDefaultBranch}
          onSaved={async (savedId) => {
            await invalidateSchedules(savedId);
            setSelectedId(savedId);
            handleDialogOpenChange(false);
          }}
        />
      )}
    </div>
  );
}

function LedgerGroup({
  workspaceId,
  title,
  tone,
  items,
  selectedId,
  canManage,
  onSelect,
  onRunNow,
  canRunSchedule,
  onPause,
  onResume,
}: {
  workspaceId: string;
  title: string;
  tone: "attention" | "active" | "muted";
  items: ScheduleItem[];
  selectedId: string | null;
  canManage: boolean;
  onSelect: (id: string) => void;
  onRunNow: (id: string) => void;
  canRunSchedule: (schedule: ScheduleItem) => boolean;
  onPause: (id: string) => void;
  onResume: (id: string) => void;
}) {
  const workspaceSlug = useWorkspaceSlug(workspaceId);
  return (
    <section className="flex flex-col gap-1.5">
      <h2
        className={cn(
          "px-1 text-sm font-medium",
          tone === "attention" ? "text-warning" : "text-muted-foreground",
        )}
      >
        {title}
      </h2>
      <div className="divide-y overflow-hidden rounded-lg border bg-card">
        {items.map((item) => {
          const isSelected = item.id === selectedId;
          const dotColor = item.needsAttention
            ? "bg-warning"
            : item.status === "active"
              ? "bg-success"
              : "bg-muted-foreground/40";

          return (
            <div
              key={item.id}
              className={cn(
                "flex items-center justify-between gap-3 px-3.5 py-2.5 transition-colors",
                isSelected ? "bg-accent/60" : "hover:bg-muted/40",
              )}
            >
              <button
                type="button"
                onClick={() => onSelect(item.id)}
                aria-current={isSelected ? "true" : undefined}
                className="flex min-w-0 flex-1 items-start gap-2.5 rounded-sm text-start focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span
                  className={cn(
                    "mt-1.5 size-2 shrink-0 rounded-full",
                    dotColor,
                  )}
                />
                <div className="min-w-0 flex-1 flex flex-col gap-0.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                    <span className="wrap-anywhere text-sm font-medium">
                      {item.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {item.latestRun
                        ? `${runStatusLabel(item.latestRun.status)} · ${formatRelativeTime(item.latestRun.createdAt)}`
                        : item.status === "paused"
                          ? "Paused"
                          : "Never run"}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    <span className="truncate">{item.cadenceSummary}</span>
                    {item.nextRunAt && item.status === "active" && (
                      <span className="font-mono text-2xs">
                        · {formatRelativeTime(item.nextRunAt)}
                      </span>
                    )}
                    {item.status === "paused" &&
                      item.consecutiveFailures >= 3 && (
                        <span className="font-mono text-2xs text-destructive">
                          · Paused (3 fails)
                        </span>
                      )}
                  </div>
                </div>
              </button>

              <div className="flex shrink-0 items-center gap-1">
                {canManage &&
                item.needsAttention &&
                (item.attentionThreadNumber ?? item.latestRun?.threadNumber) &&
                (item.attentionKind === "question" ||
                  item.attentionKind === "approval") ? (
                  <Button
                    size="xs"
                    variant="outline"
                    render={
                      <Link
                        to="/$workspaceSlug/workbench/$threadNumber"
                        params={{
                          workspaceSlug,
                          threadNumber: String(
                            item.attentionThreadNumber ??
                              item.latestRun?.threadNumber,
                          ),
                        }}
                      />
                    }
                  >
                    {item.attentionProfileRestriction
                      ? "Open in Workbench"
                      : item.attentionKind === "approval"
                        ? "Review command"
                        : "Answer"}
                  </Button>
                ) : item.needsAttention &&
                  item.attentionKind === "auto_paused" &&
                  canManage ? (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={(e) => {
                      e.stopPropagation();
                      onResume(item.id);
                    }}
                  >
                    Resume
                  </Button>
                ) : item.needsAttention &&
                  (item.attentionKind === "missed" ||
                    item.attentionKind === "failed") &&
                  canManage ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={!canRunSchedule(item)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRunNow(item.id);
                    }}
                  >
                    Run now
                  </Button>
                ) : canManage ? (
                  <>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      title="Run now"
                      disabled={!canRunSchedule(item)}
                      aria-label={`Run ${item.name} now`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onRunNow(item.id);
                      }}
                    >
                      <PlayIcon />
                    </Button>
                    {item.status === "active" ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        title="Pause"
                        aria-label={`Pause ${item.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onPause(item.id);
                        }}
                      >
                        <PauseIcon />
                      </Button>
                    ) : item.status === "paused" ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        title="Resume"
                        aria-label={`Resume ${item.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onResume(item.id);
                        }}
                      >
                        <ClockIcon />
                      </Button>
                    ) : null}
                  </>
                ) : null}
                <ChevronRightIcon className="size-3.5 text-muted-foreground" />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function ScheduleFormDialog({
  open,
  onOpenChange,
  workspaceId,
  editing,
  primaryDefaultBranch,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  editing: ScheduleItem | null;
  primaryDefaultBranch: string;
  onSaved: (scheduleId: string) => Promise<void>;
}) {
  const browserTz = useMemo(() => getBrowserTimezone(), []);
  const [defaultValues] = useState(() => ({
    ...inferPresetFromSchedule(editing, browserTz),
    name: editing?.name ?? "",
    prompt: editing?.prompt ?? "",
    timezone: editing?.timezone ?? browserTz,
    agentProfileId: editing?.agentProfileId ?? "",
    modelOverride: editing?.modelOverride ?? "",
    baseBranch: editing?.baseBranch ?? "",
  }));
  const form = useForm({ defaultValues, onSubmit: saveSchedule });
  const {
    name,
    prompt,
    preset,
    minute,
    hour,
    weekday,
    customCron,
    runAtLocal,
    timezone,
    agentProfileId,
    modelOverride,
    baseBranch,
  } = useStore(form.store, (state) => state.values);
  const isSaving = useStore(form.store, (state) => state.isSubmitting);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [preview, setPreview] =
    useState<PostApiWorkspacesWorkspaceIdSchedulesPreview200 | null>(null);

  const promptRef = useRef<HTMLTextAreaElement | null>(null);
  const [cursor, setCursor] = useState(0);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [dismissedTriggerKey, setDismissedTriggerKey] = useState<string | null>(
    null,
  );

  const agentsQuery = useGetApiWorkspacesWorkspaceIdAgents(workspaceId, {
    query: { enabled: open },
  });
  const skillsQuery = useGetApiWorkspacesWorkspaceIdSkills(
    workspaceId,
    undefined,
    { query: { enabled: open } },
  );

  const botProfiles = useMemo(
    () =>
      (agentsQuery.data ?? []).filter(
        (p) => p.scope === "workspace_bot" && p.enabled,
      ),
    [agentsQuery.data],
  );
  const selectedBotProfileId = botProfiles.some(
    (profile) => profile.id === agentProfileId,
  )
    ? agentProfileId
    : editing
      ? ""
      : (botProfiles[0]?.id ?? "");

  const composerSkills = useMemo<ComposerSkill[]>(
    () =>
      (skillsQuery.data ?? [])
        .filter((s) => s.enabled)
        .map((s) => ({
          id:
            s.name
              .toLowerCase()
              .replace(/[^a-z0-9]+/g, "-")
              .replace(/^-+|-+$/g, "") || s.id,
          name: s.name,
          description: s.description ?? "",
          source: "workspace" as const,
          path: `workspace:${s.id}`,
        })),
    [skillsQuery.data],
  );

  const previewMutation = usePostApiWorkspacesWorkspaceIdSchedulesPreview();
  const createMutation = usePostApiWorkspacesWorkspaceIdSchedules();
  const updateMutation = usePatchApiWorkspacesWorkspaceIdSchedulesScheduleId();

  const effectiveTriggerKind: ScheduleTriggerKind =
    preset === "once" || preset === "webhook" ? preset : "recurring";
  const effectiveCron =
    effectiveTriggerKind === "recurring"
      ? buildCronFromPreset(preset, minute, hour, weekday, customCron)
      : null;
  const effectiveRunAt =
    effectiveTriggerKind === "once" && runAtLocal
      ? wallClockLocalToUtcIso(runAtLocal, timezone)
      : null;

  const previewRequest = useDebouncer(previewMutation.mutate, { wait: 150 });
  useEffect(() => {
    if (!open) return;
    let active = true;
    previewRequest.maybeExecute(
      {
        workspaceId,
        data: {
          triggerKind: effectiveTriggerKind,
          cronExpression: effectiveCron,
          runAt: effectiveRunAt,
          timezone,
        },
      },
      {
        onSuccess: (res) => {
          if (active) setPreview(res);
        },
        onError: () => {
          if (active) setPreview(null);
        },
      },
    );
    return () => {
      active = false;
      previewRequest.cancel();
    };
  }, [
    previewRequest,
    open,
    workspaceId,
    effectiveTriggerKind,
    effectiveCron,
    effectiveRunAt,
    timezone,
  ]);

  const timezoneOptions = useMemo(
    () => getAllIanaTimezones(browserTz, timezone),
    [browserTz, timezone],
  );

  const trigger = detectComposerTrigger(prompt, cursor);
  const triggerKey = trigger
    ? `${trigger.kind}:${trigger.rangeStart}:${trigger.query}`
    : null;
  const showSkillMenu =
    Boolean(trigger) &&
    triggerKey !== dismissedTriggerKey &&
    composerSkills.length > 0;
  const menuItems = useMemo(
    () =>
      trigger
        ? buildComposerMenuItems(trigger, composerSkills, {
            enableCompact: false,
          })
        : [],
    [composerSkills, trigger],
  );

  const handleSelectSkill = (item: ComposerMenuItem) => {
    if (!trigger || item.kind !== "skill") return;
    const next = replaceComposerTrigger(prompt, trigger, `$${item.skill.id} `);
    form.setFieldValue("prompt", next.text);
    setCursor(next.cursor);
    setDismissedTriggerKey(null);
    requestAnimationFrame(() => {
      promptRef.current?.focus();
      promptRef.current?.setSelectionRange(next.cursor, next.cursor);
    });
  };

  async function saveSchedule() {
    setSubmitError(null);
    if (!selectedBotProfileId) {
      setSubmitError(
        "Configure and enable a shared workspace bot in Agents & skills first.",
      );
      return;
    }
    try {
      const payload = {
        name: name.trim(),
        prompt: prompt.trim(),
        triggerKind: effectiveTriggerKind,
        cronExpression: effectiveCron,
        runAt: effectiveRunAt,
        timezone: timezone.trim(),
        agentProfileId: selectedBotProfileId,
        modelOverride: modelOverride.trim() || null,
        baseBranch: baseBranch.trim() || null,
      };
      if (editing) {
        const updated = await updateMutation.mutateAsync({
          workspaceId,
          scheduleId: editing.id,
          data: {
            ...payload,
            expectedUpdatedAt: editing.updatedAt,
          },
        });
        await onSaved(updated.id);
      } else {
        const created = await createMutation.mutateAsync({
          workspaceId,
          data: payload,
        });
        await onSaved(created.id);
      }
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : "Could not save schedule.",
      );
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <FormDialogContent
        title={editing ? "Edit schedule" : "New schedule"}
        description="Scheduled runs execute in fresh Workbench threads using a shared workspace bot."
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="schedule-form"
              disabled={
                isSaving ||
                botProfiles.length === 0 ||
                (preview !== null && !preview.valid)
              }
            >
              {isSaving
                ? "Saving…"
                : editing
                  ? "Save changes"
                  : "Create schedule"}
            </Button>
          </>
        }
      >
        <form
          id="schedule-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!isSaving) void form.handleSubmit();
          }}
          className="flex flex-col gap-4"
        >
          {submitError && (
            <Alert variant="destructive">
              <AlertTriangleIcon className="size-4" />
              <AlertDescription>{submitError}</AlertDescription>
            </Alert>
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="schedule-name">Name</Label>
            <Input
              id="schedule-name"
              required
              placeholder="Nightly test cleanup"
              value={name}
              onChange={(e) => form.setFieldValue("name", e.target.value)}
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <Label htmlFor="schedule-prompt">Prompt</Label>
              <span className="text-2xs text-muted-foreground">
                Type <code className="font-mono">/</code> or{" "}
                <code className="font-mono">$</code> for workspace skills
              </span>
            </div>
            <div className="relative">
              {showSkillMenu && (
                <ComposerSkillMenu
                  items={menuItems}
                  highlightedIndex={
                    highlightedIndex >= menuItems.length ? 0 : highlightedIndex
                  }
                  onHighlight={setHighlightedIndex}
                  onSelect={handleSelectSkill}
                />
              )}
              <Textarea
                ref={promptRef}
                id="schedule-prompt"
                required
                rows={5}
                placeholder="Audit flaky tests and open a PR if fixes are straightforward."
                value={prompt}
                onChange={(e) => {
                  form.setFieldValue("prompt", e.target.value);
                  setCursor(e.target.selectionStart ?? e.target.value.length);
                  setHighlightedIndex(0);
                  setDismissedTriggerKey(null);
                }}
                onKeyUp={(e) =>
                  setCursor(
                    (e.target as HTMLTextAreaElement).selectionStart ?? 0,
                  )
                }
                onClick={(e) =>
                  setCursor(
                    (e.target as HTMLTextAreaElement).selectionStart ?? 0,
                  )
                }
                onKeyDown={(e) => {
                  if (!showSkillMenu || e.nativeEvent.isComposing) return;
                  if (e.key === "Tab" && (e.shiftKey || !menuItems.length)) {
                    setDismissedTriggerKey(triggerKey);
                    return;
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setHighlightedIndex((i) =>
                      menuItems.length ? (i + 1) % menuItems.length : 0,
                    );
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setHighlightedIndex((i) =>
                      menuItems.length
                        ? (i - 1 + menuItems.length) % menuItems.length
                        : 0,
                    );
                  } else if (
                    (e.key === "Enter" || e.key === "Tab") &&
                    !e.shiftKey &&
                    menuItems.length > 0
                  ) {
                    e.preventDefault();
                    handleSelectSkill(
                      menuItems[highlightedIndex] ?? menuItems[0]!,
                    );
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setDismissedTriggerKey(triggerKey);
                  }
                }}
              />
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="schedule-cadence">Cadence</Label>
                <NativeSelect
                  id="schedule-cadence"
                  value={preset}
                  onChange={(e) => {
                    setPreview(null);
                    form.setFieldValue(
                      "preset",
                      e.target.value as CadencePreset,
                    );
                  }}
                >
                  <option value="hourly">Hourly</option>
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="custom">Custom cron</option>
                  <option value="once">One-off</option>
                  <option value="webhook">Webhook only</option>
                </NativeSelect>
              </div>

              {preset !== "webhook" && (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="schedule-timezone">Timezone (IANA)</Label>
                  <NativeSelect
                    id="schedule-timezone"
                    value={timezone}
                    onChange={(e) =>
                      form.setFieldValue("timezone", e.target.value)
                    }
                  >
                    {timezoneOptions.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              )}
            </div>

            {preset === "hourly" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="schedule-minute">Minute of hour (0–59)</Label>
                <Input
                  id="schedule-minute"
                  type="number"
                  min={0}
                  max={59}
                  value={minute}
                  onChange={(e) => form.setFieldValue("minute", e.target.value)}
                />
              </div>
            )}

            {(preset === "daily" || preset === "weekly") && (
              <div className="grid grid-cols-2 gap-3">
                {preset === "weekly" && (
                  <div className="col-span-2 flex flex-col gap-1.5">
                    <Label htmlFor="schedule-weekday">Day of week</Label>
                    <NativeSelect
                      id="schedule-weekday"
                      value={weekday}
                      onChange={(e) =>
                        form.setFieldValue("weekday", e.target.value)
                      }
                    >
                      {WEEKDAY_OPTIONS.map((w) => (
                        <option key={w.value} value={w.value}>
                          {w.label}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                )}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="schedule-hour">Hour (0–23)</Label>
                  <Input
                    id="schedule-hour"
                    type="number"
                    min={0}
                    max={23}
                    value={hour}
                    onChange={(e) => form.setFieldValue("hour", e.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="schedule-minute-dw">Minute (0–59)</Label>
                  <Input
                    id="schedule-minute-dw"
                    type="number"
                    min={0}
                    max={59}
                    value={minute}
                    onChange={(e) =>
                      form.setFieldValue("minute", e.target.value)
                    }
                  />
                </div>
              </div>
            )}

            {preset === "custom" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="schedule-cron">
                  Cron expression (5 fields)
                </Label>
                <Input
                  id="schedule-cron"
                  className="font-mono"
                  placeholder="0 2 * * 1-5"
                  value={customCron}
                  onChange={(e) =>
                    form.setFieldValue("customCron", e.target.value)
                  }
                />
              </div>
            )}

            {preset === "once" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="schedule-run-at">Run date and time</Label>
                <Input
                  id="schedule-run-at"
                  type="datetime-local"
                  value={runAtLocal}
                  onChange={(e) =>
                    form.setFieldValue("runAtLocal", e.target.value)
                  }
                />
              </div>
            )}

            <div className="rounded-md bg-muted/40 p-2.5 text-xs">
              {preview?.valid ? (
                <div className="flex flex-col gap-1.5">
                  <div className="font-medium text-foreground">
                    {preview.cadenceSummary}
                  </div>
                  {preset === "webhook" && (
                    <p>
                      After saving, open Webhook delivery to configure and
                      activate the trigger.
                    </p>
                  )}
                  <div className="flex flex-col gap-0.5 font-mono text-2xs text-muted-foreground">
                    {preview.nextRuns.map((iso) => (
                      <div key={iso}>{formatInTimezone(iso, timezone)}</div>
                    ))}
                  </div>
                </div>
              ) : preview?.error ? (
                <div className="text-destructive">{preview.error}</div>
              ) : (
                <div className="text-muted-foreground">Checking schedule…</div>
              )}
            </div>
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="schedule-bot">Workspace bot profile</Label>
              {botProfiles.length === 0 ? (
                <WorkspaceSetupHint
                  workspaceId={workspaceId}
                  missing="bot"
                  preserveTask
                />
              ) : (
                <NativeSelect
                  id="schedule-bot"
                  value={selectedBotProfileId}
                  onChange={(e) =>
                    form.setFieldValue("agentProfileId", e.target.value)
                  }
                >
                  {!selectedBotProfileId ? (
                    <option value="" disabled>
                      Select a workspace bot
                    </option>
                  ) : null}
                  {botProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.model})
                    </option>
                  ))}
                </NativeSelect>
              )}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="schedule-model">
                  Model override (optional)
                </Label>
                <Input
                  id="schedule-model"
                  placeholder="Default bot model"
                  value={modelOverride}
                  onChange={(e) =>
                    form.setFieldValue("modelOverride", e.target.value)
                  }
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="schedule-branch">Base branch (optional)</Label>
                <Input
                  id="schedule-branch"
                  className="font-mono"
                  placeholder={primaryDefaultBranch}
                  value={baseBranch}
                  onChange={(e) =>
                    form.setFieldValue("baseBranch", e.target.value)
                  }
                />
              </div>
            </div>
          </div>
        </form>
      </FormDialogContent>
    </Dialog>
  );
}
