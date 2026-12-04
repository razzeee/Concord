import { Link } from "@tanstack/react-router";
import { ArrowLeftIcon, ShieldCheckIcon, UsersIcon } from "lucide-react";

export function AdminNav({ active }: { active: "users" | "auth" }) {
  return (
    <div className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-border/80 pb-3">
      <div className="flex items-center gap-1">
        <Link
          to="/admin/users"
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            active === "users"
              ? "bg-muted text-foreground"
              : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
          }`}
        >
          <UsersIcon className="size-3.5" />
          Users
        </Link>
        <Link
          to="/admin/auth"
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
            active === "auth"
              ? "bg-muted text-foreground"
              : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
          }`}
        >
          <ShieldCheckIcon className="size-3.5" />
          Authentication
        </Link>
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
