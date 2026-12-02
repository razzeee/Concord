import { toast } from "@/components/ui/toast";
import { useCallback, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import Cropper, { type Area } from "react-easy-crop";
import type { Session, ThemePreference } from "@concord/contracts";
import { CameraIcon, MonitorIcon, MoonIcon, SunIcon, Trash2Icon, ZoomInIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

type ApiFn = <T>(path: string, init?: RequestInit) => Promise<T>;

async function cropImageToDataUrl(imageSrc: string, pixelCrop: Area, size = 256): Promise<string> {
  const image = await new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not read the selected image."));
    img.src = imageSrc;
  });

  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas context is unavailable.");

  ctx.drawImage(
    image,
    pixelCrop.x,
    pixelCrop.y,
    pixelCrop.width,
    pixelCrop.height,
    0,
    0,
    size,
    size,
  );

  const webp = canvas.toDataURL("image/webp", 0.88);
  if (webp.startsWith("data:image/webp;base64,")) return webp;
  return canvas.toDataURL("image/jpeg", 0.88);
}

export function AccountSettingsDialog({
  open,
  onOpenChange,
  user,
  api,
  onPreviewTheme,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: Session["user"];
  api: ApiFn;
  onPreviewTheme: (preference: ThemePreference | null) => void;
}) {
  const client = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [sourceImage, setSourceImage] = useState<string | null>(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<Area | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const initials = user.name.split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase() || "U";

  const onCropComplete = useCallback((_croppedArea: Area, croppedPixels: Area) => {
    setCroppedAreaPixels(croppedPixels);
  }, []);

  const updateTheme = useMutation({
    mutationFn: (next: ThemePreference) =>
      api<{ themePreference: ThemePreference }>("/api/account/theme", {
        method: "PATCH",
        body: JSON.stringify({ themePreference: next }),
      }),
    onMutate: (next) => { setLocalError(null); onPreviewTheme(next); },
    onSettled: () => onPreviewTheme(null),
    onSuccess: async ({ themePreference }) => {
      toast.add({ title: "Appearance updated" });
      await client.cancelQueries({ queryKey: ["session"] });
      client.setQueryData<Session>(["session"], (session) =>
        session ? { user: { ...session.user, themePreference } } : session,
      );
    },
    onError: (err) => setLocalError(err.message),
  });

  const updateAvatar = useMutation({
    mutationFn: (avatarDataUrl: string | null) =>
      api<{ avatarUrl: string | null }>("/api/account/avatar", {
        method: "PATCH",
        body: JSON.stringify({ avatarDataUrl }),
      }),
    onMutate: () => setLocalError(null),
    onSuccess: async ({ avatarUrl }) => {
      toast.add({ title: "Avatar updated" });
      setSourceImage(null);
      setZoom(1);
      setCrop({ x: 0, y: 0 });
      await client.cancelQueries({ queryKey: ["session"] });
      client.setQueryData<Session>(["session"], (session) =>
        session ? { user: { ...session.user, avatarUrl } } : session,
      );
    },
    onError: (err) => setLocalError(err.message),
  });

  const handleFileSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setLocalError("Choose a PNG, JPEG, or WebP image.");
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setLocalError("Choose an image smaller than 10 MB.");
      return;
    }
    setLocalError(null);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setSourceImage(reader.result);
        setCrop({ x: 0, y: 0 });
        setZoom(1);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleSaveCrop = async () => {
    if (!sourceImage || !croppedAreaPixels) return;
    try {
      const dataUrl = await cropImageToDataUrl(sourceImage, croppedAreaPixels, 256);
      updateAvatar.mutate(dataUrl);
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : "Could not crop image.");
    }
  };

  const selectedTheme = updateTheme.isPending && updateTheme.variables ? updateTheme.variables : user.themePreference;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          setSourceImage(null);
          setLocalError(null);
        }
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Account settings</DialogTitle>
          <DialogDescription>{user.name} · {user.email}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-5 pt-2">
          {localError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not update account</AlertTitle>
              <AlertDescription>{localError}</AlertDescription>
            </Alert>
          ) : null}

          {/* Avatar section */}
          <section className="flex flex-col gap-3" aria-labelledby="account-avatar-heading">
            <h3 id="account-avatar-heading" className="text-sm font-semibold">Avatar</h3>

            {sourceImage ? (
              <div className="flex flex-col gap-3">
                <div className="relative h-64 w-full overflow-hidden rounded-lg border bg-muted">
                  <Cropper
                    image={sourceImage}
                    crop={crop}
                    zoom={zoom}
                    aspect={1}
                    cropShape="round"
                    showGrid={false}
                    onCropChange={setCrop}
                    onZoomChange={setZoom}
                    onCropComplete={onCropComplete}
                  />
                </div>
                <div className="flex items-center gap-3">
                  <ZoomInIcon className="size-4 shrink-0 text-muted-foreground" />
                  <Slider
                    aria-label="Zoom avatar"
                    min={1}
                    max={3}
                    step={0.05}
                    value={zoom}
                    onValueChange={(next) => setZoom(Array.isArray(next) ? (next[0] ?? 1) : next)}
                    className="flex-1"
                  />
                </div>
                <div className="flex items-center justify-end gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={updateAvatar.isPending}
                    onClick={() => setSourceImage(null)}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={updateAvatar.isPending || !croppedAreaPixels}
                    onClick={() => void handleSaveCrop()}
                  >
                    {updateAvatar.isPending ? <Spinner data-icon="inline-start" /> : null}
                    {updateAvatar.isPending ? "Saving..." : "Save avatar"}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-4">
                <Avatar className="size-14">
                  {user.avatarUrl ? <AvatarImage src={user.avatarUrl} alt={user.name} /> : null}
                  <AvatarFallback className="bg-primary/10 text-base font-semibold text-primary">
                    {initials}
                  </AvatarFallback>
                </Avatar>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={handleFileSelect}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={updateAvatar.isPending}
                    onClick={() => fileInputRef.current?.click()}
                  >
                    <CameraIcon data-icon="inline-start" />
                    {user.avatarUrl ? "Change image" : "Upload image"}
                  </Button>
                  {user.avatarUrl ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-destructive hover:text-destructive"
                      disabled={updateAvatar.isPending}
                      onClick={() => updateAvatar.mutate(null)}
                    >
                      <Trash2Icon data-icon="inline-start" />
                      Remove
                    </Button>
                  ) : null}
                </div>
              </div>
            )}
          </section>

          <Separator />

          {/* Appearance / Theme section */}
          <section className="flex flex-col gap-3" aria-labelledby="account-theme-heading">
            <div className="flex flex-col gap-0.5">
              <h3 id="account-theme-heading" className="text-sm font-semibold">Appearance</h3>
              <p className="text-xs text-muted-foreground">Choose how Concord looks on this account.</p>
            </div>
            <ToggleGroup
              aria-label="Color theme"
              value={[selectedTheme]}
              onValueChange={(value) => {
                const next = value[0] as ThemePreference | undefined;
                if (next) updateTheme.mutate(next);
              }}
              variant="outline"
              size="sm"
              spacing={0}
              disabled={updateTheme.isPending}
              className="w-fit"
            >
              {(["system", "light", "dark"] as const).map((theme) => {
                const Icon = theme === "system" ? MonitorIcon : theme === "light" ? SunIcon : MoonIcon;
                return (
                  <ToggleGroupItem
                    key={theme}
                    value={theme}
                    aria-label={`Use ${theme} theme`}
                    className="gap-1.5 px-3 capitalize aria-pressed:bg-primary aria-pressed:text-primary-foreground aria-pressed:hover:bg-primary aria-pressed:hover:text-primary-foreground aria-pressed:focus-visible:border-primary-foreground"
                  >
                    <Icon aria-hidden className="size-3.5" />
                    <span>{theme}</span>
                  </ToggleGroupItem>
                );
              })}
            </ToggleGroup>
          </section>
        </div>
      </DialogContent>
    </Dialog>
  );
}
