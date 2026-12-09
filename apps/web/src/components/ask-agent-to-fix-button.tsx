import { SparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";

export function AskAgentToFixButton({ onClick }: { onClick: () => void }) {
  return (
    <Button type="button" size="xs" variant="outline" onClick={onClick}>
      <SparklesIcon data-icon="inline-start" className="text-primary" />
      Ask agent to fix
    </Button>
  );
}
