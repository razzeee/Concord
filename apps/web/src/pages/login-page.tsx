import * as concord from "@/api/generated/concord";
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
  Wordmark,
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
      detail:
        "Clear goals, acceptance criteria, and AI review before engineering starts.",
      status: "Approved",
    },
    {
      icon: <PenToolIcon className="size-4 text-primary" />,
      stage: "Design",
      title: "Checkout recovery flow",
      detail:
        "Live Penpot screens linked directly to the story so nothing gets lost in handoff.",
      status: "Synced",
    },
    {
      icon: <TerminalSquareIcon className="size-4 text-primary" />,
      stage: "Workbench",
      title: "AI coding session + human review",
      detail:
        "Agents build in isolated branches with full context from your stories and designs.",
      status: "PR #42",
    },
    {
      icon: <GitPullRequestIcon className="size-4 text-primary" />,
      stage: "Delivery",
      title: "Reviewed and shipped together",
      detail:
        "Code, design, and product status stay in sync from first draft to production.",
      status: "Merged",
    },
  ];
  return (
    <Card className="w-full max-w-xl border-border/80 bg-card/80 backdrop-blur">
      <CardHeader className="border-b pb-3.5">
        <CardDescription className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
          How teams ship in Concord
        </CardDescription>
        <CardTitle className="text-base font-semibold">
          One connected workspace from idea to release
        </CardTitle>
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
                  <span className="text-muted-foreground">{step.stage} · </span>
                  {step.title}
                </p>
                <Badge variant="secondary" className="text-2xs">
                  {step.status}
                </Badge>
              </div>
              <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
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
  const signup = concord.usePostApiAuthSignupRequest();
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
  invited,
  onAccepted,
  links,
}: LinkProps & {
  token: string;
  invited: boolean;
  onAccepted: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    window.history.replaceState(window.history.state, "", "/login");
  }, []);
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>
            <h1 className="font-heading text-display font-medium">
              {invited ? "Accept invitation" : "Create your account"}
            </h1>
          </CardTitle>
          <CardDescription>
            Create a Concord account on {window.location.host}. You won&apos;t
            join any workspaces or gain repository access.
          </CardDescription>
        </CardHeader>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            setPending(true);
            try {
              const submit = invited
                ? concord.postApiAuthInvitationsAccept
                : concord.postApiAuthSignupVerify;
              await submit({
                token,
                name: String(data.get("name")),
                email: String(data.get("email")),
                password: String(data.get("password")),
              });
              onAccepted();
            } catch (cause) {
              setPending(false);
              setError(
                cause instanceof Error
                  ? cause.message
                  : "Concord could not create your account.",
              );
            }
          }}
        >
          <CardContent>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="invite-name">Name</FieldLabel>
                <Input
                  id="invite-name"
                  name="name"
                  autoComplete="name"
                  maxLength={120}
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="invite-email">
                  {invited ? "Invited email address" : "Email"}
                </FieldLabel>
                <Input
                  id="invite-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  required
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="invite-password">Password</FieldLabel>
                <Input
                  id="invite-password"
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
              {error ? <ErrorAlert message={error} /> : null}
            </FieldGroup>
          </CardContent>
          <CardFooter className="mt-6 flex-wrap gap-3">
            <Button type="submit" disabled={pending}>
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

export function LoginPage({
  onApplyTheme,
}: {
  onApplyTheme: (next: ThemeApplyInput) => void;
}) {
  const [link, setLink] = useState(() => {
    const fragment = new URLSearchParams(location.hash.slice(1));
    const invitation = fragment.get("invite");
    const token = invitation || fragment.get("verify");
    return token ? { token, invited: Boolean(invitation) } : null;
  });
  const signup = concord.useGetApiAuthSignup({
    query: { enabled: !link, retry: false, refetchInterval: 10_000 },
  });
  const [form, setForm] = useState<{ version: string; oidc: boolean } | null>(
    null,
  );
  useDocumentTitle(
    link?.invited
      ? "Accept invitation"
      : link || form
        ? "Create an account"
        : "Sign in",
  );
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { data: options } = concord.useGetApiAuthOptions();
  const [message, setMessage] = useState(() =>
    new URLSearchParams(window.location.search).get("github") === "failed"
      ? "GitHub sign-in failed. Sign in another way and check your GitHub link in Account settings."
      : new URLSearchParams(window.location.search).get("oidc") === "failed"
        ? "Single sign-on failed. Try again, use your password, or ask your administrator to check your account link."
        : "",
  );
  const login = concord.usePostApiAuthLogin({
    mutation: {
      onSuccess: async (session) => {
        onApplyTheme({
          themePreference: session.user.themePreference,
          themeConfig: session.user.themeConfig,
        });
        queryClient.setQueryData(concord.getGetApiSessionQueryKey(), session);
        await navigate({ to: "/" });
      },
      onError: (error) => setMessage(error.message),
    },
  });
  if (link)
    return (
      <CreateAccountPage
        {...link}
        links={options?.operatorLinks}
        onAccepted={() => {
          setLink(null);
          toast({ title: "Account created. Sign in to continue." });
        }}
      />
    );
  if (form) return <SignupPage {...form} links={options?.operatorLinks} />;
  const version = !signup.error && signup.data?.version;
  return (
    <main className="grid min-h-dvh grid-cols-1 overflow-x-hidden lg:grid-cols-[1.25fr_minmax(380px,.75fr)]">
      <section className="flex flex-col justify-between gap-10 border-border bg-sidebar px-6 py-8 sm:px-10 lg:min-h-dvh lg:border-r lg:px-[clamp(2.5rem,6vw,6rem)] lg:py-12">
        <Wordmark large />
        <div className="my-auto flex max-w-xl flex-col gap-8 py-6">
          <div className="flex flex-col gap-4">
            <h1 className={`${displayTitle} max-w-[16ch]`}>
              Product, design, and code in sync.
            </h1>
            <p className="max-w-[50ch] text-base leading-7 text-muted-foreground sm:text-lg">
              Write stories, link live designs, and ship with AI coding
              agents—all in one workspace so everyone knows what&apos;s being
              built and why.
            </p>
          </div>
          <WorkflowShowcase />
        </div>
        <p className="text-xs text-muted-foreground">
          Self-hosted collaborative workspace for product teams.
        </p>
      </section>
      <div className="flex items-center justify-center bg-background p-6 sm:p-10 lg:p-12">
        <Card className="w-full max-w-md bg-card">
          <form
            onSubmit={(event) => {
              event.preventDefault();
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
                <h2 className="font-heading text-display font-medium tracking-[-.02em]">
                  Sign in
                </h2>
              </CardTitle>
              <CardDescription>
                {new URLSearchParams(location.search).get("oidc") === "created"
                  ? "Account created. Sign in with single sign-on to continue."
                  : "Use your Concord account to open your workspaces."}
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
