import { defineConfig } from "orval";

export default defineConfig({
  concord: {
    input: {
      target: "./openapi.json",
    },
    output: {
      mode: "split",
      target: "./src/api/generated/concord.ts",
      schemas: "./src/api/generated/models",
      client: "react-query",
      httpClient: "fetch",
      clean: true,
      override: {
        urlEncodeParameters: true,
        operations: {
          GetApiWorkspacesWorkspaceIdSchedulesScheduleId: {
            query: { useInfinite: true, useInfiniteQueryParam: "offset" },
          },
          PostApiWorkspacesWorkspaceIdDraftsDraftIdAiReviewPreflight: {
            query: { useQuery: true, useMutation: false },
          },
        },
        mutator: {
          path: "./src/lib/api-client.ts",
          name: "concordFetch",
        },
        fetch: {
          includeHttpResponseReturnType: false,
        },
        query: {
          shouldSplitQueryKey: true,
          version: 5,
        },
      },
    },
  },
});
