import { Link } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  FlagIcon,
  SettingsIcon,
  ShieldCheckIcon,
  UsersIcon,
} from "lucide-react";

const adminLinkClass =
  "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground aria-[current=page]:bg-muted aria-[current=page]:text-foreground";

export function AdminNav({
  showSystemSettings,
}: {
  showSystemSettings: boolean;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-border/80 pb-3">
      <div className="flex flex-wrap items-center gap-1">
        <Link to="/admin/users" className={adminLinkClass}>
          <UsersIcon className="size-3.5" />
          Users
        </Link>
        <Link to="/admin/auth" className={adminLinkClass}>
          <ShieldCheckIcon className="size-3.5" />
          Authentication
        </Link>
        {showSystemSettings ? (
          <Link to="/admin/reports" className={adminLinkClass}>
            <FlagIcon className="size-3.5" />
            Reports
          </Link>
        ) : null}
        {showSystemSettings ? (
          <Link to="/admin/settings" className={adminLinkClass}>
            <SettingsIcon className="size-3.5" />
            System settings
          </Link>
        ) : null}
      </div>
      <Link
        to="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeftIcon className="size-3.5" />
        Back to workspaces
      </Link>
    </div>
  );
}
