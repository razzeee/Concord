import { TanStackDevtools } from "@tanstack/react-devtools";
import { ReactQueryDevtoolsPanel } from "@tanstack/react-query-devtools";
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools";

export default function Devtools() {
  return (
    <TanStackDevtools
      plugins={[
        { name: "Query", render: <ReactQueryDevtoolsPanel /> },
        { name: "Router", render: <TanStackRouterDevtoolsPanel /> },
      ]}
    />
  );
}
