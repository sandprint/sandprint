import type { Row, ServiceResult, StorageTarget } from "../core/types.js";

export interface S3Options {
  bucket: string;
  key: (row: Row) => string | null | undefined;
  region?: string;
  endpoint?: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
  allVersions?: boolean;
  name?: string;
}

export function s3(options: S3Options): StorageTarget {
  async function client() {
    const sdk = await import("@aws-sdk/client-s3").catch(() => {
      throw new Error('Sandprint: install "@aws-sdk/client-s3" to use the s3 connector');
    });
    return { sdk, s3: new sdk.S3Client({ region: options.region ?? "auto", endpoint: options.endpoint, credentials: options.credentials }) };
  }

  return {
    name: options.name ?? `s3:${options.bucket}`,
    async erase(rows): Promise<ServiceResult> {
      const keys = rows.map(options.key).filter((k): k is string => typeof k === "string" && k.length > 0);
      if (keys.length === 0) return { state: "confirmed", note: "no files" };
      const { sdk, s3 } = await client();

      const objects: { Key: string; VersionId?: string }[] = [];
      if (options.allVersions) {
        for (const key of keys) {
          const listed = await s3.send(new sdk.ListObjectVersionsCommand({ Bucket: options.bucket, Prefix: key }));
          for (const v of [...(listed.Versions ?? []), ...(listed.DeleteMarkers ?? [])]) {
            if (v.Key === key) objects.push({ Key: key, VersionId: v.VersionId });
          }
        }
      } else {
        objects.push(...keys.map((Key) => ({ Key })));
      }

      const failed: string[] = [];
      for (let i = 0; i < objects.length; i += 1000) {
        const out = await s3.send(new sdk.DeleteObjectsCommand({
          Bucket: options.bucket,
          Delete: { Objects: objects.slice(i, i + 1000), Quiet: true },
        }));
        for (const e of out.Errors ?? []) failed.push(`${e.Key}: ${e.Code}`);
      }
      if (failed.length > 0) throw new Error(`S3 failed to delete ${failed.length} objects: ${failed.slice(0, 5).join(", ")}`);
      return { state: "confirmed", note: `${objects.length} objects deleted` };
    },
    async export(rows) {
      return rows.map(options.key).filter(Boolean);
    },
  };
}
