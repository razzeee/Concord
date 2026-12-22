import * as werkli from "@/api/generated/werkli";
import { useRegistrationHandle } from "@/registration-handle";
import type { GetApiAuthOptions200OperatorLinks } from "@/api/generated/models";
import { useEffect, useState } from "react";
import { toast } from "@/components/ui/toast";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  BookOpenIcon,
  GitPullRequestIcon,
  PenToolIcon,
  TerminalSquareIcon,
} from "lucide-react";
import type { ThemeApplyInput } from "@/theme";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  displayTitle,
  ErrorAlert,
  useDocumentTitle,
  HorizontalLogo,
} from "@/lib/page-primitives";

function WorkflowShowcase() {
  const steps: Array<{
    icon: React.ReactNode;
    stage: string;
    title: string;
    detail: string;
    status: string;
  }> = [
    {
      icon: <BookOpenIcon className="size-4 text-primary" />,
      stage: "Story",
      title: "Retry a declined card payment",
      detail: "Customers can try another card without losing their cart.",
      status: "Approved",
    },
    {
      icon: <PenToolIcon className="size-4 text-primary" />,
      stage: "Design",
      title: "Checkout recovery flow",
      detail:
        "The linked Penpot screen shows the error and the option to try again.",
      status: "Synced",
    },
    {
      icon: <TerminalSquareIcon className="size-4 text-primary" />,
      stage: "Workbench",
      title: "Keep the cart on retry",
      detail: "A coding agent adds a test for a declined payment.",
      status: "Reviewed",
    },
    {
      icon: <GitPullRequestIcon className="size-4 text-primary" />,
      stage: "Delivery",
      title: "Payment retry",
      detail: "The team checks the pull request against the story.",
      status: "Merged",
    },
  ];
  return (
    <Card className="w-full max-w-xl">
      <CardHeader>
        <CardTitle>Example workspace: Checkout</CardTitle>
      </CardHeader>
      <CardContent className="divide-y divide-border/70 p-0">
        {steps.map((step) => (
          <div
            key={step.stage}
            className="flex items-start gap-3.5 px-5 py-3.5"
          >
            <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md border bg-background">
              {step.icon}
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium text-foreground">
                  <span className="block text-xs text-muted-foreground">
                    {step.stage}
                  </span>
                  {step.title}
                </p>
                <Badge variant="secondary">{step.status}</Badge>
              </div>
              <p className="mt-1 text-sm leading-5 text-muted-foreground">
                {step.detail}
              </p>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

type LinkProps = { links: GetApiAuthOptions200OperatorLinks | undefined };

function OperatorLinks({ links }: LinkProps) {
  if (!links) return null;
  const items = [
    ["Privacy policy", links.privacy],
    ["Terms", links.terms],
    ["Acceptable use", links.acceptableUse],
    ["Report abuse", links.abuse],
    ["Imprint", links.imprint],
  ] as const;
  return (
    <nav
      aria-label="Operator policies and contact"
      className="flex w-full flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground"
    >
      {items.map(([label, href]) =>
        href ? (
          <a
            key={label}
            className="py-1 underline underline-offset-4 hover:text-foreground"
            href={href}
            target="_blank"
            rel="noreferrer"
          >
            {label}
          </a>
        ) : null,
      )}
    </nav>
  );
}

function SignupPage({
  version,
  oidc,
  links,
}: LinkProps & { version: string; oidc: boolean }) {
  const signup = werkli.usePostApiAuthSignupRequest();
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            <h1 className="font-heading text-display font-medium">
              {signup.isSuccess ? "Check your email" : "Create an account"}
            </h1>
          </CardTitle>
          <CardDescription role="status">
            {signup.isSuccess
              ? "Follow the instructions in your email. Verification links expire in 30 minutes."
              : `Verify your email address to join ${window.location.host}.`}
          </CardDescription>
        </CardHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            signup.mutate({
              data: {
                version,
                email: String(new FormData(event.currentTarget).get("email")),
              },
            });
          }}
        >
          {!signup.isSuccess ? (
            <CardContent>
              <Field>
                <FieldLabel htmlFor="signup-email">Email</FieldLabel>
                <Input
                  id="signup-email"
                  type="email"
                  name="email"
                  autoComplete="email"
                  required
                />
              </Field>
              {signup.error ? (
                <ErrorAlert message={signup.error.message} />
              ) : null}
            </CardContent>
          ) : null}
          <CardFooter className="mt-6 flex-col gap-3">
            {!signup.isSuccess ? (
              <>
                <Button
                  type="submit"
                  className="w-full"
                  disabled={signup.isPending}
                >
                  {signup.isPending ? "Sending..." : "Send verification link"}
                </Button>
                {oidc ? (
                  <a
                    className={buttonVariants({
                      variant: "outline",
                      className: "w-full",
                    })}
                    href={`/api/auth/oidc/start?signup=${encodeURIComponent(version)}`}
                  >
                    Sign up with single sign-on
                  </a>
                ) : null}
              </>
            ) : null}
            <a className={buttonVariants({ variant: "ghost" })} href="/login">
              Sign in instead
            </a>
            <OperatorLinks links={links} />
          </CardFooter>
        </form>
      </Card>
    </main>
  );
}

function CreateAccountPage({
  token,
  onCreated,
  links,
}: LinkProps & {
  token: string | null;
  onCreated: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const choice = useRegistrationHandle(() => setError(""));
  const oidc = werkli.usePostApiAuthSignupOidc();
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            <h1 className="font-heading text-display font-medium">
              Create your account
            </h1>
          </CardTitle>
          <CardDescription>
            Create a Werkli account on {window.location.host}. You won&apos;t
            join any workspaces or gain repository access.
          </CardDescription>
        </CardHeader>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (!choice.ready || pending) return;
            const data = new FormData(event.currentTarget);
            setPending(true);
            setError("");
            try {
              if (token === null) {
                const result = await oidc.mutateAsync({
                  data: { handle: choice.handle },
                });
                window.location.replace(
                  result.signedIn ? "/" : "/login?oidc=created",
                );
                return;
              }
              await werkli.postApiAuthSignupVerify({
                token,
                handle: choice.handle,
                name: String(data.get("name")),
                email: String(data.get("email")),
                password: String(data.get("password")),
              });
              onCreated();
            } catch (cause) {
              setPending(false);
              setError(
                cause instanceof Error
                  ? cause.message
                  : "Werkli could not create your account.",
              );
            }
          }}
        >
          <CardContent>
            <FieldGroup>
              {token !== null && (
                <>
                  <Field>
                    <FieldLabel htmlFor="signup-name">Name</FieldLabel>
                    <Input
                      id="signup-name"
                      name="name"
                      autoComplete="name"
                      maxLength={120}
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="signup-email">Email</FieldLabel>
                    <Input
                      id="signup-email"
                      name="email"
                      type="email"
                      autoComplete="email"
                      required
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="signup-password">Password</FieldLabel>
                    <Input
                      id="signup-password"
                      name="password"
                      type="password"
                      autoComplete="new-password"
                      minLength={12}
                      maxLength={256}
                      required
                    />
                    <p className="text-xs text-muted-foreground">
                      Use at least 12 characters.
                    </p>
                  </Field>
                </>
              )}
              <fieldset disabled={pending}>{choice.field}</fieldset>
              {error ? <ErrorAlert message={error} /> : null}
            </FieldGroup>
          </CardContent>
          <CardFooter className="mt-6 flex-wrap gap-3">
            <Button type="submit" disabled={pending || !choice.ready}>
              {pending ? "Creating account..." : "Create account"}
            </Button>
            <a className={buttonVariants({ variant: "ghost" })} href="/login">
              Sign in instead
            </a>
            <OperatorLinks links={links} />
          </CardFooter>
        </form>
      </Card>
    </main>
  );
}

function verificationToken() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  return fragment.has("invite") ? null : (fragment.get("verify") ?? undefined);
}

export function LoginPage({
  onApplyTheme,
}: {
  onApplyTheme: (next: ThemeApplyInput) => void;
}) {
  const [token, setToken] = useState(verificationToken);
  const [form, setForm] = useState<{ version: string; oidc: boolean } | null>(
    null,
  );
  useEffect(() => {
    function readFragment() {
      const next = verificationToken();
      if (next !== undefined) {
        setForm(null);
        setToken(next);
        window.history.replaceState(window.history.state, "", "/login");
      }
    }
    readFragment();
    window.addEventListener("hashchange", readFragment);
    return () => window.removeEventListener("hashchange", readFragment);
  }, []);
  const signup = werkli.useGetApiAuthSignup({
    query: { enabled: !token, retry: false, refetchInterval: 10_000 },
  });
  useDocumentTitle(token || form ? "Create an account" : "Sign in");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: options } = werkli.useGetApiAuthOptions();
  const [message, setMessage] = useState(() =>
    new URLSearchParams(window.location.search).get("github") === "failed"
      ? "GitHub sign-in failed. Sign in another way and check your GitHub link in Account settings."
      : new URLSearchParams(window.location.search).get("oidc") === "failed"
        ? "Single sign-on failed. Try again, use your password, or ask your administrator to check your account link."
        : "",
  );
  const login = werkli.usePostApiAuthLogin({
    mutation: {
      onSuccess: async (session) => {
        onApplyTheme({
          themePreference: session.user.themePreference,
          themeConfig: session.user.themeConfig,
        });
        queryClient.setQueryData(werkli.getGetApiSessionQueryKey(), session);
        await navigate({ to: "/" });
      },
      onError: (error) => setMessage(error.message),
    },
  });
  if (token || new URLSearchParams(location.search).get("oidc") === "handle")
    return (
      <CreateAccountPage
        token={token ?? null}
        links={options?.operatorLinks}
        onCreated={() => {
          setToken(null);
          toast({ title: "Account created. Sign in to continue." });
        }}
      />
    );
  if (form) return <SignupPage {...form} links={options?.operatorLinks} />;
  const version = !signup.error && signup.data?.version;
  return (
    <main className="grid min-h-dvh grid-cols-1 content-center gap-6 bg-sidebar px-5 py-8 lg:grid-cols-[1.1fr_minmax(420px,.9fr)] lg:gap-0 lg:p-0">
      <div className="flex flex-col items-center justify-center gap-8 lg:min-h-dvh lg:items-start lg:border-e lg:px-[clamp(2.5rem,6vw,6rem)] lg:py-10">
        <HorizontalLogo large />
        <div className="hidden max-w-xl flex-col gap-6 lg:flex">
          <p className={`${displayTitle} max-w-[22ch]`}>
            Follow a story through design and code.
          </p>
          <WorkflowShowcase />
        </div>
      </div>
      <div className="flex items-center justify-center lg:bg-background lg:p-10">
        <Card className="w-full max-w-md">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (login.isPending) return;
              setMessage("");
              const data = new FormData(event.currentTarget);
              login.mutate({
                data: {
                  email: String(data.get("email")),
                  password: String(data.get("password")),
                },
              });
            }}
          >
            <CardHeader className="pb-6">
              <CardTitle>
                <h1 className="font-heading text-display font-medium tracking-[-.02em]">
                  Sign in
                </h1>
              </CardTitle>
              <CardDescription>
                {new URLSearchParams(location.search).get("oidc") === "created"
                  ? "Account created. Sign in with single sign-on to continue."
                  : "Use your Werkli account to open your workspaces."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <Field>
                  <FieldLabel htmlFor="login-email">Email</FieldLabel>
                  <Input
                    id="login-email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    readOnly={login.isPending}
                    required
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="login-password">Password</FieldLabel>
                  <Input
                    id="login-password"
                    name="password"
                    type="password"
                    autoComplete="current-password"
                    readOnly={login.isPending}
                    required
                  />
                </Field>
                {message ? <ErrorAlert message={message} /> : null}
              </FieldGroup>
            </CardContent>
            <CardFooter className="mt-6 flex-col gap-3 border-t-0 bg-transparent">
              <Button
                type="submit"
                size="lg"
                className="w-full"
                disabled={login.isPending}
              >
                {login.isPending ? "Signing in..." : "Sign in"}
              </Button>
              {options?.githubEnabled && (
                <a
                  className={buttonVariants({
                    variant: "outline",
                    size: "lg",
                    className: "w-full",
                  })}
                  href="/api/auth/github/start"
                >
                  Sign in with GitHub
                </a>
              )}
              {options?.oidcEnabled && (
                <a
                  className={buttonVariants({
                    variant: "outline",
                    size: "lg",
                    className: "w-full",
                  })}
                  href="/api/auth/oidc/start"
                >
                  Sign in with single sign-on
                </a>
              )}
              {version ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() =>
                    setForm({ version, oidc: signup.data?.oidc === true })
                  }
                >
                  Create an account
                </Button>
              ) : null}
              <OperatorLinks links={options?.operatorLinks} />
            </CardFooter>
          </form>
        </Card>
      </div>
    </main>
  );
}
