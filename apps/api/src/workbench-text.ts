import { redactToolSecrets } from "@concord/agents/interactive";
import { z } from "zod";
export const readPage = {
  textOffset: z.int().nonnegative().optional(),
  resultDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
};

const credentialName =
  /password|passwd|passphrase|pwd|secret|token|(?:api|access|private|secret|client|signing|encryption|account)[_ -]?key|cookies?|auths?\b|authorization|session(?:[_-]?id)?|credentials?/i;
const field = String.raw`\b[a-z0-9_-]*(?:${credentialName.source})(?:[_-]?(?:data|value|base64|json))?\b`;
const assignment = new RegExp(
  String.raw`${field}(?:["']?\s*[:=]|["']\s+[\w.-]+=|[ \t]+\S+)`,
  "i",
);
const continuedCredential = new RegExp(
  String.raw`${field}["']?[ \t]*(?:[:=][ \t]*["'|>\\]?)?[ \t]*\r?\n`,
  "i",
);

function redactCredentialMarkup(value: string, source: "patch" | "log") {
  const start = value.search(/<[a-z_][\w:.-]*(?:\s|>)/i);
  if (start < 0) return value;
  const markup = value.slice(start);
  const sensitive = credentialName.test(markup) || /<key\b/i.test(markup);
  if (sensitive) return value.slice(0, start) + "[REDACTED]";
  if (source === "log") {
    const tail = value.lastIndexOf("<");
    if (
      /^<[\w:.-]+\s+(?:[^>"']|"[^"]*"|'[^']*')*(?:"[^"]*|'[^']*)?$/.test(
        value.slice(tail),
      )
    )
      return value.slice(0, tail) + "[REDACTED]";
  }
  return value;
}

export function redactWorkbenchCredentials(
  value: string,
  source: "patch" | "log",
) {
  value = redactCredentialMarkup(value, source);
  const continued = value.search(continuedCredential);
  if (continued >= 0) value = value.slice(0, continued) + "[REDACTED]";
  return redactToolSecrets(
    value
      .replace(
        /-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?(?:-----END [\w ]*PRIVATE KEY-----|$)/gi,
        "[REDACTED]",
      )
      .replace(
        /PuTTY-User-Key-File-\d+:[\s\S]*?(?:Private-MAC:[^\r\n]*|$)/gi,
        "[REDACTED]",
      )
      .replace(/^.*$/gm, (line) =>
        (source === "log" &&
          (credentialName.test(line) || /\t(?:TRUE|FALSE)\t/i.test(line))) ||
        /^(?:[+ -])?[^:\r\n]*:(?:\*|\d*):[^:\r\n]*:[^:\r\n]*:.+/.test(
          line.replaceAll("\\\\", "_").replaceAll("\\:", "_"),
        ) ||
        assignment.test(line)
          ? "[REDACTED]"
          : line,
      ),
  );
}

export function workbenchTextPage(value: string, offset: number) {
  const text = redactToolSecrets(value);
  let end = Math.min(offset + 8000, text.length);
  while (
    end > offset &&
    Buffer.byteLength(JSON.stringify(text.slice(offset, end))) > 9000
  )
    end = offset + Math.floor((end - offset) / 2);
  if (end < text.length && /[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end--;
  return {
    text: text.slice(offset, end),
    ...(end < text.length ? { nextTextOffset: end } : {}),
  };
}
