import { AdminNav } from "@/components/admin-nav";
import {
  pagePad,
  pageTitle,
  sectionTitle,
  useDocumentTitle,
} from "@/lib/page-primitives";
import { version as webVersion } from "../../package.json";

declare const __CONCORD_BUILD_COMMIT__: string;

export function AdminSettingsPage() {
  useDocumentTitle("System settings");

  return (
    <main className={`mx-auto max-w-4xl ${pagePad}`}>
      <AdminNav showSystemSettings />

      <header className="pb-7">
        <div className="mb-1 text-xs font-medium text-muted-foreground">
          Admin
        </div>
        <h1 className={pageTitle}>System settings</h1>
      </header>

      <section
        aria-labelledby="web-build-heading"
        className="rounded-lg border border-border bg-card p-4 sm:p-6"
      >
        <h2 id="web-build-heading" className={sectionTitle}>
          Web build
        </h2>
        <dl className="mt-4 grid min-w-0 gap-4 text-sm">
          <div className="flex flex-col gap-1">
            <dt className="text-muted-foreground">Version</dt>
            <dd>{webVersion}</dd>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <dt className="text-muted-foreground">Commit</dt>
            <dd className="wrap-anywhere">
              {__CONCORD_BUILD_COMMIT__ ? (
                <code>{__CONCORD_BUILD_COMMIT__}</code>
              ) : (
                "Unknown"
              )}
            </dd>
          </div>
        </dl>
      </section>
    </main>
  );
}
