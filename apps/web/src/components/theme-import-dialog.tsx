import { useMemo, useRef, useState } from "react";
import { MAX_THEME_NAME_LENGTH, type CustomTheme } from "@concord/contracts";
import { UploadIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { parseImportedTheme, slugifyThemeId } from "@/theme/import-export";
import { ThemeWireframe } from "./theme-preview-card";

export function ThemeImportDialog({
  open,
  onOpenChange,
  existingIds,
  isSaving,
  saveError,
  onImport,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingIds: readonly string[];
  isSaving: boolean;
  saveError?: string | null;
  onImport: (theme: CustomTheme) => Promise<boolean> | boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [rawText, setRawText] = useState("");
  const [fileNameHint, setFileNameHint] = useState("Imported Theme");
  const [customName, setCustomName] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);

  const parsed = useMemo(() => {
    if (!rawText.trim()) return null;
    return parseImportedTheme(rawText, existingIds, fileNameHint);
  }, [rawText, existingIds, fileNameHint]);

  const effectiveName =
    customName ?? (parsed?.ok ? parsed.theme.name : fileNameHint);

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      setFileError("Choose a theme JSON file smaller than 2 MB.");
      return;
    }
    setFileError(null);
    const derivedName =
      file.name
        .replace(/(\.(?:concord|werkli)-theme|-color-theme)?\.jsonc?$/i, "")
        .replace(/[-_]+/g, " ")
        .trim() || "Imported Theme";
    setFileNameHint(derivedName);
    setCustomName(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setRawText(reader.result);
      }
    };
    reader.onerror = () => setFileError("Could not read the selected file.");
    reader.readAsText(file);
  };

  const reset = () => {
    setRawText("");
    setFileNameHint("Imported Theme");
    setCustomName(null);
    setFileError(null);
  };

  const handleConfirm = async () => {
    if (!parsed?.ok) return;
    const trimmed = effectiveName.trim() || parsed.theme.name;
    const id =
      trimmed === parsed.theme.name
        ? parsed.theme.id
        : slugifyThemeId(trimmed, existingIds);
    const saved = await onImport({
      ...parsed.theme,
      id,
      name: trimmed.slice(0, MAX_THEME_NAME_LENGTH),
    });
    if (saved) {
      reset();
      onOpenChange(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import color theme</DialogTitle>
          <DialogDescription>
            Upload or paste a VS Code <code>*-color-theme.json</code> (comments
            and trailing commas supported) or a Werkli theme file.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4 py-1">
          <div className="flex items-center gap-2">
            <input
              ref={fileRef}
              type="file"
              accept=".json,.jsonc,application/json"
              className="hidden"
              onChange={handleFileChange}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => fileRef.current?.click()}
            >
              <UploadIcon data-icon="inline-start" />
              Upload JSON file
            </Button>
            <span className="text-xs text-muted-foreground">
              or paste JSON below
            </span>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="theme-import-json" className="text-xs">
              Theme JSON
            </Label>
            <Textarea
              id="theme-import-json"
              value={rawText}
              onChange={(e) => {
                setFileError(null);
                setRawText(e.target.value);
              }}
              placeholder='{"name": "My VS Code Theme", "type": "dark", "colors": { "editor.background": "#1e1e2e", ... }}'
              rows={6}
              className="font-mono text-xs"
            />
          </div>

          {fileError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not read file</AlertTitle>
              <AlertDescription>{fileError}</AlertDescription>
            </Alert>
          ) : null}

          {saveError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not import theme</AlertTitle>
              <AlertDescription>{saveError}</AlertDescription>
            </Alert>
          ) : null}

          {parsed && !parsed.ok ? (
            <Alert variant="destructive">
              <AlertTitle>Invalid theme file</AlertTitle>
              <AlertDescription>{parsed.error}</AlertDescription>
            </Alert>
          ) : null}

          {parsed?.ok ? (
            <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">Preview</span>
                <div className="flex items-center gap-1.5">
                  <Badge variant="secondary">
                    {parsed.source === "vscode"
                      ? "VS Code theme"
                      : "Werkli theme"}
                  </Badge>
                  <Badge variant="outline" className="capitalize">
                    {parsed.theme.appearance}
                  </Badge>
                </div>
              </div>
              <ThemeWireframe colors={parsed.theme.colors} className="h-24" />
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="theme-import-name" className="text-xs">
                  Theme name
                </Label>
                <Input
                  id="theme-import-name"
                  value={effectiveName}
                  maxLength={MAX_THEME_NAME_LENGTH}
                  onChange={(e) => setCustomName(e.target.value)}
                />
              </div>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!parsed?.ok || isSaving || !effectiveName.trim()}
            onClick={() => void handleConfirm()}
          >
            {isSaving ? "Importing…" : "Import & apply"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
