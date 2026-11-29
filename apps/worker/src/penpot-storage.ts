import { CreateBucketCommand, DeleteObjectCommand, HeadBucketCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { createHash } from "node:crypto";
import type { PenpotDocumentStorage } from "./penpot.js";

export async function createPenpotDocumentStorage(env: NodeJS.ProcessEnv = process.env): Promise<PenpotDocumentStorage> {
  const { S3_ENDPOINT: endpoint, S3_BUCKET: bucket, S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey } = env;
  let client: S3Client | undefined;
  let bucketReady = false;
  const configuredClient = () => {
    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) throw new Error("Penpot object storage is not configured");
    return client ??= new S3Client({ endpoint, region: env.S3_REGION ?? "us-east-1", credentials: { accessKeyId, secretAccessKey }, forcePathStyle: true });
  };
  return {
    retention: endpoint && bucket && accessKeyId && secretAccessKey ? {
      async *expired(cutoff) {
        let token: string | undefined;
        do {
          const page = await configuredClient().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: "penpot/", ContinuationToken: token }), { abortSignal: AbortSignal.timeout(30_000) })
            .catch(error => { if (error.name === "NoSuchBucket") return undefined; throw error; });
          for (const object of page?.Contents ?? []) {
            if (object.Key && object.ETag && object.LastModified && object.LastModified < cutoff) yield { key: object.Key, etag: object.ETag };
          }
          token = page?.NextContinuationToken;
        } while (token);
      },
      async remove(key, etag) {
        await configuredClient().send(new DeleteObjectCommand({ Bucket: bucket, Key: key, IfMatch: etag }), { abortSignal: AbortSignal.timeout(30_000) });
      },
    } : undefined,
    async put(key, document) {
      const client = configuredClient();
      const abortSignal = AbortSignal.timeout(30_000);
      try {
        // Bucket availability belongs to the import attempt, not global worker startup.
        if (!bucketReady) {
          try { await client.send(new HeadBucketCommand({ Bucket: bucket }), { abortSignal }); }
          catch (error) {
            if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 404) throw error;
            try { await client.send(new CreateBucketCommand({ Bucket: bucket }), { abortSignal }); }
            catch (error) { if ((error as { name?: string }).name !== "BucketAlreadyOwnedByYou") throw error; }
          }
          bucketReady = true;
        }
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: document, ContentType: "application/json", IfNoneMatch: "*", ChecksumSHA256: createHash("sha256").update(document).digest("base64") }), { abortSignal });
      } catch (error) {
        if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode !== 412) throw new Error("Penpot snapshot document could not be stored");
      }
    },
  };
}
