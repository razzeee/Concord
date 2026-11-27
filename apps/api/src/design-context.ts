import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { and, eq } from "drizzle-orm";
import { createDatabase, penpotConnections, penpotSnapshots, penpotSources, storyDesignLinks } from "@concord/database";
import { extractPenpotDesignBrief, formatDesignBriefsForPrompt, type PenpotDesignBrief, type PenpotObject } from "@concord/penpot";

type Database = ReturnType<typeof createDatabase>["db"];

let cachedS3: S3Client | null | undefined;

function getS3Client(): { client: S3Client; bucket: string } | null {
  const endpoint = process.env.S3_ENDPOINT;
  const bucket = process.env.S3_BUCKET;
  const accessKeyId = process.env.S3_ACCESS_KEY_ID;
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY;
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  if (!cachedS3) {
    cachedS3 = new S3Client({
      endpoint,
      region: process.env.S3_REGION ?? "us-east-1",
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: true,
    });
  }
  return { client: cachedS3, bucket };
}

async function readSnapshotDocument(documentKey: string): Promise<Record<string, unknown> | null> {
  const s3 = getS3Client();
  if (!s3) return null;
  try {
    const res = await s3.client.send(new GetObjectCommand({ Bucket: s3.bucket, Key: documentKey }), {
      abortSignal: AbortSignal.timeout(8_000),
    });
    const text = await res.Body?.transformToString();
    if (!text) return null;
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export interface LoadedWorkspaceDesignContext {
  briefs: PenpotDesignBrief[];
  promptBlock: string;
  linkedCount: number;
}

export async function loadWorkspaceDesignContext(
  db: Database,
  workspaceId: string,
  options?: { storyArtifactId?: string },
): Promise<LoadedWorkspaceDesignContext> {
  const sources = await db.select({
    sourceId: penpotSources.id,
    sourceName: penpotSources.name,
    fileId: penpotSources.fileId,
    currentSnapshotId: penpotSources.currentSnapshotId,
  })
    .from(penpotSources)
    .innerJoin(penpotConnections, eq(penpotSources.connectionId, penpotConnections.id))
    .where(eq(penpotConnections.workspaceId, workspaceId));

  if (sources.length === 0) return { briefs: [], promptBlock: "", linkedCount: 0 };

  const links = options?.storyArtifactId
    ? await db.select().from(storyDesignLinks).where(and(
        eq(storyDesignLinks.workspaceId, workspaceId),
        eq(storyDesignLinks.storyArtifactId, options.storyArtifactId),
      ))
    : [];
  const preferredBySource = new Map<string, string[]>();
  const pinnedSnapshotBySource = new Map<string, string>();
  for (const link of links) {
    const arr = preferredBySource.get(link.penpotSourceId) ?? [];
    arr.push(link.penpotObjectId);
    preferredBySource.set(link.penpotSourceId, arr);
    if (link.pinnedSnapshotId && !pinnedSnapshotBySource.has(link.penpotSourceId)) {
      pinnedSnapshotBySource.set(link.penpotSourceId, link.pinnedSnapshotId);
    }
  }

  const briefs: PenpotDesignBrief[] = [];
  for (const src of sources) {
    const snapshotId = pinnedSnapshotBySource.get(src.sourceId) ?? src.currentSnapshotId;
    if (!snapshotId) continue;
    const [snap] = await db.select().from(penpotSnapshots).where(eq(penpotSnapshots.id, snapshotId)).limit(1);
    if (!snap) continue;
    const document = await readSnapshotDocument(snap.documentKey);
    const brief = extractPenpotDesignBrief({
      sourceName: src.sourceName,
      fileId: src.fileId,
      snapshotId: snap.id,
      revision: snap.sourceRevision,
      objects: (snap.objects as PenpotObject[] | null) ?? [],
      document,
      preferredObjectIds: preferredBySource.get(src.sourceId) ?? [],
    });
    briefs.push(brief);
  }

  return {
    briefs,
    promptBlock: formatDesignBriefsForPrompt(briefs),
    linkedCount: links.length,
  };
}
