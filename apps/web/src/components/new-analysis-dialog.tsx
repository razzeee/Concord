import { StartAnalysisForm } from "@/components/start-analysis-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function NewAnalysisDialog({
  workspaceId,
  open,
  onOpenChange,
  onCreated,
}: {
  workspaceId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (sessionId: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>New analysis session</DialogTitle>
          <DialogDescription>
            Analyze a task or artifact with an agent against a fixed snapshot of
            workspace sources.
          </DialogDescription>
        </DialogHeader>
        <StartAnalysisForm
          workspaceId={workspaceId}
          idPrefix="workbench-analysis"
          enabled={open}
          compact
          onCreated={(sessionId) => {
            onOpenChange(false);
            onCreated(sessionId);
          }}
          renderActions={(submitButton) => (
            <DialogFooter className="mt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              {submitButton}
            </DialogFooter>
          )}
        />
      </DialogContent>
    </Dialog>
  );
}
