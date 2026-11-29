import { DeleteObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";

export function createObjectRetention(env: NodeJS.ProcessEnv, bucket: string | undefined, prefix: string) {
  if (!bucket || !env.S3_ENDPOINT || !env.S3_ACCESS_KEY_ID || !env.S3_SECRET_ACCESS_KEY) return undefined;
  const client = new S3Client({ endpoint: env.S3_ENDPOINT, region: env.S3_REGION ?? "us-east-1", forcePathStyle: true,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY } });
  return {
    async *expired(cutoff: Date) {
      let token: string | undefined;
      do {
        const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }), { abortSignal: AbortSignal.timeout(30_000) })
          .catch(error => { if (error.name === "NoSuchBucket") return undefined; throw error; });
        for (const object of page?.Contents ?? []) {
          if (object.Key && object.ETag && object.LastModified && object.LastModified < cutoff) yield { key: object.Key, etag: object.ETag };
        }
        token = page?.NextContinuationToken;
      } while (token);
    },
    async remove(key: string, etag: string) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key, IfMatch: etag }), { abortSignal: AbortSignal.timeout(30_000) });
    },
  };
}
