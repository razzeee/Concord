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
        mutator: {
          path: "./src/lib/api-client.ts",
          name: "concordFetch",
        },
        fetch: {
          includeHttpResponseReturnType: false,
        },
        query: {
          useQuery: true,
          useMutation: true,
          version: 5,
        },
      },
    },
  },
});
