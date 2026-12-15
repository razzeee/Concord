import { Body, Head, Html, Link, Text, render, toPlainText } from "react-email";

export async function renderSignupEmail(webOrigin: string, token?: string) {
  const link = new URL("/login", webOrigin);
  if (token) link.hash = `verify=${token}`;

  const html = await render(
    <Html lang="en">
      <Head />
      <Body style={{ fontFamily: "Arial, sans-serif" }}>
        {token ? (
          <>
            <Text>
              Verify your email address and create your Concord account at{" "}
              {link.host}.
            </Text>
            <Link href={link.href}>Verify email address</Link>
            <Text>
              This link expires in 30 minutes. If you did not request it, ignore
              this message.
            </Text>
          </>
        ) : (
          <>
            <Text>You already have an account at {link.host}.</Text>
            <Link href={link.href}>Sign in to Concord</Link>
          </>
        )}
      </Body>
    </Html>,
  );
  return { subject: "Your Concord account", html, text: toPlainText(html) };
}
