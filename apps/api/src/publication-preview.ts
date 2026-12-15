import { createHash } from "node:crypto";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import sharp from "sharp";
import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { verifyRepositoryAccess } from "@concord/auth";
import { redactToolSecrets } from "@concord/agents/interactive";
import { publicationText } from "@concord/context";
import {
  attachmentLimits,
  attachmentPathSchema,
  type SnapshotAttachment,
  type PublicationPreview,
  type ProjectProgress,
} from "@concord/contracts";
import {
  type createDatabase,
  type contextIndexRuns,
  type repositoryConnections,
  contextDrafts,
  documentSuggestions,
  indexedContextArtifacts as artifacts,
  indexedContextLinks as links,
  indexedContextRelationships as relationships,
  users,
} from "@concord/database";

export function containsSecret(value: string) {
  return (
    redactToolSecrets(value) !== value ||
    /-----BEGIN [\w ]*PRIVATE KEY-----|\b(?:AKIA|ASIA)[A-Z0-9]{16}|\bgh[psour]_[\w-]{16,}|(?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*\S/i.test(
      value,
    )
  );
}

async function previewImage(file: SnapshotAttachment) {
  const bytes = Buffer.from(file.base64, "base64");
  if (bytes.length > attachmentLimits.bytes) return "attachment";
  if (containsSecret(bytes.toString("latin1").replaceAll("\0", "")))
    return "secret";
  const format = posix
    .extname(file.path)
    .slice(1)
    .toLowerCase()
    .replace(/^jpg$/, "jpeg");
  const signature = bytes.subarray(0, 12).toString("hex");
  if (
    !(format === "png" && signature.startsWith("89504e470d0a1a0a")) &&
    !(format === "jpeg" && signature.startsWith("ffd8ff")) &&
    !(format === "webp" && /^52494646.{8}57454250$/.test(signature))
  )
    return "attachment";
  if (format === "png") {
    for (let offset = 8; offset + 12 <= bytes.length;) {
      const chunk = bytes.toString("latin1", offset + 4, offset + 8);
      if (chunk === "acTL" || chunk === "zTXt") return "attachment";
      const size = bytes.readUInt32BE(offset);
      if (chunk === "iTXt") {
        const keyword = bytes.subarray(offset + 8, offset + 8 + size);
        const end = keyword.indexOf(0);
        if (end < 0 || keyword[end + 1] !== 0) return "attachment";
      }
      offset += size + 12;
    }
  }
  try {
    const source = sharp(bytes, {
      limitInputPixels: 4_000_000,
      failOn: "warning",
    });
    const metadata = await source.metadata();
    if (metadata.format !== format || (metadata.pages ?? 1) !== 1)
      return "attachment";
    if (
      metadata.comments?.some(({ keyword, text }) =>
        containsSecret(`${keyword}=${text}`),
      ) ||
      [metadata.exif, metadata.xmp, metadata.iptc, metadata.icc].some(
        (field) =>
          field && containsSecret(field.toString("utf8").replaceAll("\0", "")),
      )
    )
      return "secret";
    const png = await source.autoOrient().png().toBuffer();
    if (png.length > attachmentLimits.bytes) return "attachment";
    return {
      png: png.toString("base64"),
      digest: createHash("sha256").update(bytes).digest("hex"),
    };
  } catch {
    return "attachment";
  }
}

export async function publicationPreview(
  db: ReturnType<typeof createDatabase>["db"],
  userId: string,
  run: typeof contextIndexRuns.$inferSelect,
  connection: typeof repositoryConnections.$inferSelect,
  visible: SQL | undefined,
  readAttachments: (paths: string[]) => Promise<{
    files: SnapshotAttachment[];
    visible: SQL | undefined;
  } | null>,
  selection?: string[],
  project?: ProjectProgress,
): Promise<(PublicationPreview & { contributorIds: string[][] }) | null> {
  const isPublic = () =>
    verifyRepositoryAccess(db, undefined, run.workspaceId, {
      readUrl: connection.url!,
      requireTracked: true,
    });
  const publicContext = await isPublic();
  const loadCandidates = (visible: SQL | undefined) =>
    db
      .select()
      .from(artifacts)
      .where(
        and(
          eq(artifacts.runId, run.id),
          visible,
          eq(artifacts.authoritative, true),
        ),
      )
      .orderBy(asc(artifacts.id));
  const candidates = await loadCandidates(visible);
  const product = candidates.filter(
    (item) =>
      item.path.startsWith("context/product/") &&
      item.type &&
      (!project ||
        ["initiative", "feature", "requirement", "decision"].includes(
          item.type,
        )) &&
      item.status &&
      item.title,
  );
  const selected = new Set(
    selection ?? (publicContext ? product.map((item) => item.id) : []),
  );
  const included = product.filter((item) => selected.has(item.id));
  if (included.length !== selected.size) return null;
  const warnings = new Set<PublicationPreview["warnings"][number]>();
  const identifiers = new Set(candidates.map((item) => item.stableId));
  function clean(value: string) {
    return value
      .replace(/\S+/g, (word) => {
        if (
          /[\\/[\]<>]|[\w-]+\.(?:md|git|ts|tsx|js|json|png|jpe?g|webp|pdf)\b|[\da-f]{8}-[\da-f-]{27}|[\da-f]{40}/i.test(
            word,
          ) ||
          word
            .toLowerCase()
            .split(/[^a-z0-9-]+/)
            .some((part) => identifiers.has(part))
        ) {
          warnings.add("references");
          return "";
        }
        if (word.includes("@")) {
          warnings.add("personal");
          return "[email removed]";
        }
        return word;
      })
      .replace(/\+?\d[\d ().-]{7,}\d/g, () => {
        warnings.add("personal");
        return "[phone removed]";
      })
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
  }
  const choices = product.map((item) => ({
    id: item.id,
    title: containsSecret(item.title!)
      ? "Blocked title"
      : clean(item.title!) || "Untitled",
    selected: selected.has(item.id),
  }));
  const titles = new Map(
    choices
      .filter((choice) => choice.selected)
      .map((choice) => [choice.id, choice.title]),
  );
  const edges = await db
    .select()
    .from(relationships)
    .where(eq(relationships.runId, run.id))
    .orderBy(asc(relationships.id));
  const credits = await db
    .select({
      path: contextDrafts.path,
      id: users.id,
      name: users.name,
      avatarUrl: users.avatarDataUrl,
    })
    .from(contextDrafts)
    .leftJoin(
      documentSuggestions,
      and(
        sql`${documentSuggestions.acceptedChange}->>'requestId' = ${contextDrafts.id}::text`,
        eq(contextDrafts.publicationOperationId, contextDrafts.id),
        eq(documentSuggestions.publisherId, contextDrafts.createdByUserId),
      ),
    )
    .innerJoin(
      users,
      eq(
        users.id,
        sql`coalesce(${documentSuggestions.contributorId},${contextDrafts.createdByUserId})`,
      ),
    )
    .where(
      and(
        eq(contextDrafts.workspaceId, run.workspaceId),
        eq(contextDrafts.connectionId, connection.id),
        eq(contextDrafts.status, "published"),
        eq(contextDrafts.publishedRevision, run.revision),
      ),
    )
    .orderBy(asc(users.id));
  const images: { index: number; path: string; label: string }[] = [];
  const contributorIds: string[][] = [];
  const documents: PublicationPreview["documents"] = included.map(
    (item, index) => {
      const body = publicationText(item.markdown);
      for (const { target, label } of project ? [] : body.files) {
        if (containsSecret(label)) warnings.add("secret");
        const path = `${posix.dirname(item.path)}/${target.replace(/^\.\//, "")}`;
        if (
          !attachmentPathSchema.safeParse(path).success ||
          images.length >= attachmentLimits.count
        ) {
          warnings.add("attachment");
          break;
        }
        images.push({
          index,
          path,
          label: label === target ? "Image" : clean(label) || "Image",
        });
      }
      if (
        [
          item.title!,
          item.markdown,
          body.text,
          ...body.attachments.flatMap((a) => [a.label, a.text]),
        ].some(containsSecret)
      )
        warnings.add("secret");
      if (body.omitted) warnings.add("references");
      const authors = project
        ? []
        : credits.filter((credit) => credit.path === item.path);
      contributorIds.push(authors.map((author) => author.id));
      const contributors = authors.map(({ name, avatarUrl }) => {
        warnings.add("personal");
        if (containsSecret(name)) warnings.add("secret");
        return { name: clean(name), avatarUrl };
      });
      return {
        title: titles.get(item.id)!,
        type: item.type!,
        status: item.status!,
        text: clean(body.text),
        contributors,
        attachments: project
          ? []
          : body.attachments.map(({ label, text }) => ({
              label: clean(label),
              text: clean(text),
            })),
        relationships: edges.flatMap((edge) => {
          if (edge.sourceArtifactId !== item.id) return [];
          const title =
            edge.resolvedTargetArtifactId &&
            titles.get(edge.resolvedTargetArtifactId);
          return title ? [{ type: edge.type, title }] : [];
        }),
      };
    },
  );
  const digests: string[] = [];
  if (images.length && !warnings.has("secret") && !warnings.has("attachment")) {
    const snapshot = await readAttachments([
      ...new Set(images.map((image) => image.path)),
    ]);
    if (!snapshot || (await isPublic()) !== publicContext) return null;
    const current = await loadCandidates(snapshot.visible);
    if (!isDeepStrictEqual(current, candidates)) return null;
    for (const image of images) {
      const file = snapshot.files.find((file) => file.path === image.path);
      if (!file) {
        warnings.add("attachment");
        break;
      }
      const result = await previewImage(file);
      if (typeof result === "string") {
        warnings.add(result);
        break;
      }
      digests.push(result.digest);
      documents[image.index]!.attachments.push({
        label: image.label,
        text: "",
        png: result.png,
      });
      warnings.add("personal");
    }
  }
  if (warnings.has("secret") || warnings.has("attachment"))
    return {
      visibility: "private",
      publicContext,
      choices,
      warnings: [warnings.has("secret") ? "secret" : "attachment"],
      fingerprint: null,
      contributorIds: [],
      documents: [],
    };
  const embeds = await db
    .select({
      parent: links.sourceArtifactId,
      target: links.resolvedTargetArtifactId,
    })
    .from(links)
    .where(and(eq(links.runId, run.id), eq(links.kind, "embed")))
    .orderBy(asc(links.start));
  const byId = new Map(
    included.map((item, index) => [item.id, documents[index]!]),
  );
  for (const embed of embeds) {
    const parent = byId.get(embed.parent);
    const target = embed.target && byId.get(embed.target);
    if (!project && parent && target)
      parent.attachments.push({ label: target.title, text: target.text });
  }
  const fingerprint =
    documents.length || project?.delivery
      ? createHash("sha256")
          .update(
            JSON.stringify([
              userId,
              run.workspaceId,
              run.id,
              run.revision,
              digests,
              connection.sourceGeneration,
              publicContext,
              choices,
              contributorIds,
              documents,
            ]),
          )
          .digest("hex")
      : null;
  return {
    visibility: "private",
    publicContext,
    choices,
    warnings: [...warnings],
    fingerprint,
    contributorIds,
    documents,
  };
}
