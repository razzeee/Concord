import { Button, buttonVariants } from "@/components/ui/button";
import { useDocumentTitle } from "@/lib/page-primitives";

export function RouteNotFound() {
  return <ErrorPage status={404} />;
}

export function ServerError({ onRetry }: { onRetry: () => void }) {
  return <ErrorPage status={500} onRetry={onRetry} />;
}

function ErrorPage({
  status,
  onRetry,
}: {
  status: 404 | 500;
  onRetry?: () => void;
}) {
  const missing = status === 404;
  const title = missing ? "404 Page not found" : "500 Server error";
  const illustration = `/brand/werkli-${status}`;
  useDocumentTitle(title);
  return (
    <main className="flex min-h-[calc(100dvh-3.25rem)] flex-col items-center justify-center px-3 py-8 text-center">
      <picture className="mb-2 w-full max-w-[min(37rem,78dvh)]">
        <source
          media="(prefers-reduced-motion: no-preference)"
          type="image/webp"
          srcSet={`${illustration}.webp`}
        />
        <img
          src={`${illustration}.svg`}
          width="1000"
          height="600"
          alt={
            missing
              ? "A sparrow chases a runaway page"
              : "A sparrow tumbles backwards after unplugging the server"
          }
        />
      </picture>
      <h1 className="text-3xl leading-tight font-extrabold tracking-tight sm:text-5xl">
        {title}
      </h1>
      <p className="mt-3 mb-7 max-w-xl text-balance text-muted-foreground sm:text-lg">
        {missing
          ? "Check the address or choose a workspace to open."
          : "Werkli couldn't load this page. Try again in a moment."}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        {onRetry && (
          <Button size="lg" onClick={onRetry}>
            Try again
          </Button>
        )}
        <a
          href="/"
          className={buttonVariants({
            size: "lg",
            variant: onRetry ? "outline" : "default",
          })}
        >
          Go to workspaces
        </a>
      </div>
    </main>
  );
}
