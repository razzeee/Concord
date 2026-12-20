import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Img,
  Text,
  render,
  toPlainText,
} from "react-email";

export async function renderSignupEmail(webOrigin: string, token?: string) {
  const link = new URL("/login", webOrigin);
  if (token) link.hash = `verify=${token}`;

  const html = await render(
    <Html lang="en">
      <Head />
      <Body
        style={{
          margin: 0,
          backgroundColor: "#f8f9fb",
          color: "#0f172a",
          fontFamily: "Arial, sans-serif",
        }}
      >
        <Container style={{ maxWidth: "520px", padding: "36px 24px" }}>
          <Text style={{ margin: 0, fontSize: "20px", fontWeight: 700 }}>
            <Img
              src={`${link.origin}/brand/werkli-icon-64.png`}
              alt=""
              width="32"
              height="32"
              style={{
                display: "inline",
                verticalAlign: "middle",
                marginRight: "8px",
              }}
            />
            Werkli
          </Text>
          <Heading
            style={{
              margin: "32px 0 12px",
              fontSize: "26px",
              lineHeight: "32px",
            }}
          >
            {token
              ? "Verify your email address"
              : "You already have an account"}
          </Heading>
          <Text
            style={{
              margin: "0 0 24px",
              fontSize: "16px",
              overflowWrap: "anywhere",
            }}
          >
            {token
              ? `Confirm your email address to finish creating your account at ${link.host}.`
              : `This email address is already registered at ${link.host}. Sign in to use your existing account.`}
          </Text>
          <Button
            href={link.href}
            style={{
              backgroundColor: "#0b463d",
              borderRadius: "6px",
              color: "#ffffff",
              fontSize: "16px",
              fontWeight: 600,
              padding: "14px 22px",
            }}
          >
            {token ? "Verify email address" : "Sign in to Werkli"}
          </Button>
          <Hr style={{ margin: "32px 0 16px", borderColor: "#dce1e9" }} />
          <Text style={{ margin: 0, color: "#526075", lineHeight: "21px" }}>
            {token && "This link expires in 30 minutes. "}
            If you did not try to create an account, you can ignore this email.
          </Text>
        </Container>
      </Body>
    </Html>,
  );
  return { subject: "Your Werkli account", html, text: toPlainText(html) };
}
