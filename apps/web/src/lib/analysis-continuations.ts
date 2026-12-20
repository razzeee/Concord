import { sessionKey } from "@/lib/storage-key";
import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { idSchema } from "@werkli/contracts";
import { z } from "zod";

const continuationSchema = z.object({
  sessionId: idSchema,
  repositoryId: idSchema,
  requestId: idSchema,
  repositoryName: z.string(),
  sessionNumber: z.number().int().positive(),
});
type Continuation = z.infer<typeof continuationSchema>;

function readAttempts(key: string): Continuation[] | null {
  try {
    const saved: unknown = JSON.parse(
      sessionStorage.getItem(sessionKey(key)) ?? "[]",
    );
    if (Array.isArray(saved)) {
      return saved.flatMap((item) => {
        const parsed = continuationSchema.safeParse(item);
        return parsed.success ? [parsed.data] : [];
      });
    }
  } catch {
    return null;
  }
  return [];
}

export function useAnalysisContinuations(
  workspaceId: string,
  userId: string | undefined,
  storyId: string,
  revision: string | undefined,
) {
  const client = useQueryClient();
  const queryKey = [
    "werkli.analysis-continuations",
    workspaceId,
    userId,
    storyId,
    revision,
  ];
  const key = JSON.stringify(queryKey);
  const { data } = useQuery({
    queryKey,
    queryFn: skipToken,
    initialData: () => {
      const attempts = readAttempts(key);
      return {
        attempts: attempts ?? [],
        readFailed: attempts === null,
        storageFailed: false,
      };
    },
    gcTime: Infinity,
  });

  function update(change: (attempts: Continuation[]) => Continuation[]) {
    const current = client.getQueryData<NonNullable<typeof data>>(queryKey);
    const restored = current?.readFailed ? readAttempts(key) : [];
    const attempts = change([
      ...(restored ?? []),
      ...(current?.attempts ?? []),
    ]);
    if (restored === null) {
      client.setQueryData(queryKey, {
        attempts,
        readFailed: true,
        storageFailed: false,
      });
      return;
    }
    let storageFailed = false;
    try {
      if (attempts.length)
        sessionStorage.setItem(sessionKey(key), JSON.stringify(attempts));
      else sessionStorage.removeItem(sessionKey(key));
    } catch {
      storageFailed = true;
    }
    client.setQueryData(queryKey, {
      attempts,
      readFailed: false,
      storageFailed,
    });
  }
  return {
    attempts: data?.attempts ?? [],
    readFailed: data?.readFailed ?? false,
    storageFailed: data?.storageFailed ?? false,
    remember: (attempt: Continuation) =>
      update((current) => [...current, attempt]),
    forget: (requestId: string) =>
      update((current) =>
        current.filter((attempt) => attempt.requestId !== requestId),
      ),
  };
}
