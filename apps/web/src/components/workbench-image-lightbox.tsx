import { useEffect } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface LightboxImageItem {
  src: string;
  alt: string;
}

export function WorkbenchImageLightbox({
  images,
  index,
  onIndexChange,
  onClose,
}: {
  images: readonly LightboxImageItem[];
  index: number | null;
  onIndexChange: (nextIndex: number) => void;
  onClose: () => void;
}) {
  const isOpen = index !== null && index >= 0 && index < images.length;
  const active = isOpen ? images[index]! : null;
  const canNavigate = images.length > 1;
  const step = (delta: -1 | 1) => {
    if (index === null || !canNavigate) return;
    onIndexChange((index + delta + images.length) % images.length);
  };

  useEffect(() => {
    if (!isOpen || !canNavigate || index === null) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        step(-1);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        step(1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isOpen, canNavigate, index, images.length, onIndexChange]);

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-[min(92vw,64rem)] gap-3 p-4 sm:max-w-[min(92vw,64rem)]">
        <DialogHeader className="pr-8">
          <DialogTitle className="truncate text-sm font-medium">
            {active?.alt ?? "Image preview"}
            {canNavigate && index !== null ? (
              <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">
                {index + 1} / {images.length}
              </span>
            ) : null}
          </DialogTitle>
        </DialogHeader>
        {active ? (
          <div className="relative flex items-center justify-center overflow-hidden rounded-lg bg-muted/40 p-2">
            <img
              src={active.src}
              alt={active.alt}
              className="max-h-[75vh] max-w-full rounded object-contain"
            />
            {canNavigate && index !== null ? (
              <>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="secondary"
                  aria-label="Previous image"
                  onClick={() => step(-1)}
                  className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full shadow-sm"
                >
                  <ChevronLeftIcon className="size-4" />
                </Button>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="secondary"
                  aria-label="Next image"
                  onClick={() => step(1)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full shadow-sm"
                >
                  <ChevronRightIcon className="size-4" />
                </Button>
              </>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
