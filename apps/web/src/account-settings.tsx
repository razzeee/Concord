import * as werkli from "@/api/generated/werkli";
import { PersonalIdentity } from "@/personal-identity";
import { Link } from "@tanstack/react-router";
import { useDocumentTitle, pagePad, pageTitle } from "@/lib/page-primitives";
import { RouteNotFound } from "@/components/error-page";
import { toast } from "@/components/ui/toast";
import { useCallback, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import Cropper, { type Area } from "react-easy-crop";
import {
  MAX_CUSTOM_THEMES,
  type CustomTheme,
  type Session,
  type ThemePreference,
  type UpdateThemePreference,
} from "@werkli/contracts";
import {
  ArrowLeftIcon,
  UserRoundIcon,
  PaletteIcon,
  ShieldCheckIcon,
  LaptopIcon,
  PenToolIcon,
  CameraIcon,
  CopyIcon,
  DownloadIcon,
  MonitorIcon,
  MoonIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  SunIcon,
  Trash2Icon,
  UploadIcon,
  ZoomInIcon,
} from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Separator } from "@/components/ui/separator";
import { Slider } from "@/components/ui/slider";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  AccountGithubSection,
  AccountIdentitiesSection,
  AccountPasswordSection,
  AccountPenpotSection,
  AccountProfileSection,
  AccountRunnersSection,
} from "@/account-settings-sections";
import { ThemeImportDialog } from "@/components/theme-import-dialog";
import { ThemePreviewCard } from "@/components/theme-preview-card";
import { exportWerkliTheme } from "@/theme/import-export";
import {
  BUILTIN_THEMES,
  getCustomThemePolarities,
  getThemeLabel,
} from "@/theme/palettes";
import {
  getResolvedAppearance,
  useAccountTheme,
} from "@/theme/use-account-theme";

async function cropImageToDataUrl(
  imageSrc: string,
  pixelCrop: Area,
  size = 256,
): Promise<string> {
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

function downloadThemeJson(theme: CustomTheme) {
  const json = exportWerkliTheme(theme);
  const blob = new Blob([json], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${theme.id}.werkli-theme.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function DeleteAccount({ email }: { email: string }) {
  const [confirming, setConfirming] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const deletion = werkli.usePostApiAccountDelete({
    mutation: { onSuccess: () => window.location.replace("/") },
  });
  function changeConfirmation(open: boolean) {
    if (deletion.isPending) return;
    setConfirming(open);
    setConfirmation("");
    deletion.reset();
  }
  return (
    <section
      className="flex flex-col items-start gap-3"
      aria-labelledby="delete-account-heading"
    >
      <h3 id="delete-account-heading" className="text-sm font-semibold">
        Delete account
      </h3>
      <p className="text-sm text-muted-foreground">
        Your messages, answers and workspace activity will stay visible to the
        same people under the name Ghost. Your profile and sign-in methods will
        be removed. Other servers may keep copies of your public replies that
        identify you.
      </p>
      <Button
        type="button"
        variant="destructive"
        size="sm"
        onClick={() => changeConfirmation(true)}
      >
        Delete account
      </Button>
      <Dialog open={confirming} onOpenChange={changeConfirmation}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete your account?</DialogTitle>
            <DialogDescription>
              Your messages, answers and workspace activity will remain under
              Ghost. Git commits keep their original authors. You will lose
              access to all workspaces, including recovery of deleted personal
              workspaces. You cannot undo this.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="delete-account-email">
                Confirm your email address
              </FieldLabel>
              <Input
                id="delete-account-email"
                type="email"
                placeholder={email}
                value={confirmation}
                onChange={(event) => setConfirmation(event.target.value)}
              />
            </Field>
          </FieldGroup>
          {deletion.error && (
            <Alert variant="destructive">
              <AlertDescription>{deletion.error.message}</AlertDescription>
            </Alert>
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="outline"
              disabled={deletion.isPending}
              onClick={() => changeConfirmation(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deletion.isPending || confirmation !== email}
              onClick={() => deletion.mutate({ data: { email: confirmation } })}
            >
              Permanently delete account
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

const sections = [
  { id: "profile", label: "Profile", icon: UserRoundIcon },
  { id: "appearance", label: "Appearance", icon: PaletteIcon },
  { id: "security", label: "Sign-in", icon: ShieldCheckIcon },
  { id: "runners", label: "Runners", icon: LaptopIcon },
  { id: "penpot", label: "Penpot", icon: PenToolIcon },
] as const;

export function AccountSettingsPage({
  section,
  user,
  isImpersonating = false,
  onPreviewTheme,
  onOpenThemeEditor,
}: {
  section: string;
  user: Session["user"];
  isImpersonating?: boolean;
  onPreviewTheme: (next: UpdateThemePreference | null) => void;
  onOpenThemeEditor: (theme: CustomTheme | null) => void;
}) {
  const client = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [sourceImage, setSourceImage] = useState<string | null>(null);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [croppedAreaPixels, setCroppedAreaPixels] = useState<Area | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const identitiesQuery = werkli.useGetApiAccountIdentities({
    query: { enabled: section === "security" },
  });

  const patchSessionUser = useCallback(
    async (patch: Partial<Session["user"]>) => {
      const queryKey = werkli.getGetApiSessionQueryKey();
      await client.cancelQueries({ queryKey });
      client.setQueryData<Session>(queryKey, (session) =>
        session ? { ...session, user: { ...session.user, ...patch } } : session,
      );
    },
    [client],
  );

  const initials =
    user.name
      .split(/\s+/)
      .map((p) => p[0])
      .join("")
      .slice(0, 2)
      .toUpperCase() || "U";

  const onCropComplete = useCallback(
    (_croppedArea: Area, croppedPixels: Area) => {
      setCroppedAreaPixels(croppedPixels);
    },
    [],
  );

  const accountTheme = useAccountTheme(user, {
    onOptimisticApply: (next) => {
      if (next) setLocalError(null);
      onPreviewTheme(next);
    },
    onError: (msg) => setLocalError(msg),
  });

  const updateAvatar = werkli.usePatchApiAccountAvatar({
    mutation: {
      onMutate: () => setLocalError(null),
      onSuccess: async ({ avatarUrl }) => {
        toast({ title: "Avatar updated" });
        setSourceImage(null);
        setZoom(1);
        setCrop({ x: 0, y: 0 });
        await patchSessionUser({ avatarUrl });
      },
      onError: (err) => setLocalError(err.message),
    },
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
      const dataUrl = await cropImageToDataUrl(
        sourceImage,
        croppedAreaPixels,
        256,
      );
      updateAvatar.mutate({ data: { avatarDataUrl: dataUrl } });
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : "Could not crop image.",
      );
    }
  };

  const selectedTheme =
    accountTheme.isPending && accountTheme.pendingThemePreference
      ? accountTheme.pendingThemePreference
      : accountTheme.themePreference;

  const activeConfig =
    accountTheme.isPending && accountTheme.pendingThemeConfig
      ? accountTheme.pendingThemeConfig
      : accountTheme.themeConfig;

  const displayAppearance = getResolvedAppearance(selectedTheme);
  const isCustomOrPresetActive =
    activeConfig.lightThemeId !== "default" ||
    activeConfig.darkThemeId !== "default";
  const customThemeIds = activeConfig.customThemes.map((t) => t.id);

  const current = sections.find((item) => item.id === section);
  useDocumentTitle(current?.label, "Account settings");
  if (!current) return <RouteNotFound />;
  return (
    <main
      aria-labelledby="account-settings-heading"
      className={`mx-auto max-w-5xl ${pagePad}`}
    >
      <Link
        to="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon className="size-3.5" />
        Workspaces
      </Link>
      <h1 id="account-settings-heading" className={`${pageTitle} mt-4 mb-6`}>
        Account settings
      </h1>
      <div className="grid items-start gap-6 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-10">
        <aside className="min-w-0 md:sticky md:top-20">
          <div className="mb-4 hidden items-center gap-2.5 border-b pb-4 md:flex">
            <Avatar className="size-9 shrink-0">
              {user.avatarUrl && <AvatarImage src={user.avatarUrl} alt="" />}
              <AvatarFallback>{initials}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{user.name}</p>
              <p
                className="truncate text-xs text-muted-foreground"
                title={user.email}
              >
                {user.email}
              </p>
            </div>
          </div>
          <nav
            aria-label="Account settings"
            className="grid grid-cols-3 gap-1 border-b pb-3 md:flex md:flex-col md:border-0"
          >
            {sections.map(({ id, label, icon: Icon }) => (
              <Link
                key={id}
                to="/-/settings/$section"
                params={{ section: id }}
                className="flex items-center justify-center gap-2.5 rounded-md px-1 py-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground aria-[current=page]:bg-primary/10 aria-[current=page]:text-primary md:justify-start md:px-3"
              >
                <Icon className="hidden size-4 md:block" />
                {label}
              </Link>
            ))}
          </nav>
        </aside>
        <div className="flex min-w-0 flex-col gap-5">
          {isImpersonating ? (
            <Alert>
              <AlertTitle>Read-only while impersonating</AlertTitle>
              <AlertDescription>
                Account profile, security, credential, and appearance changes
                are disabled during an impersonation session.
              </AlertDescription>
            </Alert>
          ) : null}

          {localError ? (
            <Alert variant="destructive">
              <AlertTitle>Could not update account</AlertTitle>
              <AlertDescription>{localError}</AlertDescription>
            </Alert>
          ) : null}

          <fieldset
            disabled={isImpersonating}
            className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0"
          >
            {section === "profile" && (
              <>
                <AccountProfileSection
                  user={user}
                  onPatchUser={patchSessionUser}
                  onError={setLocalError}
                />

                <Separator />

                <section
                  className="flex flex-col gap-3"
                  aria-labelledby="account-avatar-heading"
                >
                  <h3
                    id="account-avatar-heading"
                    className="text-sm font-semibold"
                  >
                    Avatar
                  </h3>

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
                          onValueChange={(next) =>
                            setZoom(Array.isArray(next) ? (next[0] ?? 1) : next)
                          }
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
                          disabled={
                            updateAvatar.isPending || !croppedAreaPixels
                          }
                          onClick={() => void handleSaveCrop()}
                        >
                          {updateAvatar.isPending ? (
                            <Spinner data-icon="inline-start" />
                          ) : null}
                          {updateAvatar.isPending ? "Saving..." : "Save avatar"}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center gap-4">
                      <Avatar className="size-14">
                        {user.avatarUrl ? (
                          <AvatarImage src={user.avatarUrl} alt={user.name} />
                        ) : null}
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
                            variant="ghost-destructive"

                            disabled={updateAvatar.isPending}
                            onClick={() =>
                              updateAvatar.mutate({
                                data: { avatarDataUrl: null },
                              })
                            }
                          >
                            <Trash2Icon data-icon="inline-start" />
                            Remove
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  )}
                </section>

                {!isImpersonating && (
                  <>
                    <PersonalIdentity key={user.id} userId={user.id} />
                    <Separator />
                    <DeleteAccount email={user.email} />
                  </>
                )}
              </>
            )}
            {section === "appearance" && (
              <section
                className="flex flex-col gap-4"
                aria-labelledby="account-theme-heading"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-col gap-0.5">
                    <h2
                      id="account-theme-heading"
                      className="text-xl font-semibold"
                    >
                      Appearance
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      Choose how Werkli looks on this account. Syncs across
                      devices.
                    </p>
                  </div>
                  {isCustomOrPresetActive ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={accountTheme.isPending}
                      onClick={() => accountTheme.resetToDefault()}
                    >
                      <RotateCcwIcon data-icon="inline-start" />
                      Reset to default
                    </Button>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <ToggleGroup
                    aria-label="Color theme"
                    value={[selectedTheme]}
                    onValueChange={(value) => {
                      const next = value[0] as ThemePreference | undefined;
                      if (next) accountTheme.setPreference(next);
                    }}
                    variant="outline"
                    size="sm"
                    spacing={0}
                    disabled={accountTheme.isPending}
                    className="w-fit"
                  >
                    {(["system", "light", "dark"] as const).map((theme) => {
                      const Icon =
                        theme === "system"
                          ? MonitorIcon
                          : theme === "light"
                            ? SunIcon
                            : MoonIcon;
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

                  {selectedTheme === "system" ? (
                    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <SunIcon aria-hidden className="size-3" />
                        Light:{" "}
                        <strong className="font-medium text-foreground">
                          {getThemeLabel(
                            activeConfig.lightThemeId,
                            activeConfig.customThemes,
                          )}
                        </strong>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <MoonIcon aria-hidden className="size-3" />
                        Dark:{" "}
                        <strong className="font-medium text-foreground">
                          {getThemeLabel(
                            activeConfig.darkThemeId,
                            activeConfig.customThemes,
                          )}
                        </strong>
                      </span>
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold">Color presets</h4>
                    <span className="text-2xs text-muted-foreground">
                      Use Sun / Moon to pair separate light and dark themes
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-3">
                    {BUILTIN_THEMES.map((preset) => (
                      <ThemePreviewCard
                        key={preset.id}
                        label={preset.label}
                        lightColors={preset.light}
                        darkColors={preset.dark}
                        displayAppearance={displayAppearance}
                        isLightActive={activeConfig.lightThemeId === preset.id}
                        isDarkActive={activeConfig.darkThemeId === preset.id}
                        disabled={accountTheme.isPending}
                        onSelectBoth={() =>
                          accountTheme.selectTheme(preset.id, "both")
                        }
                        onSelectLight={
                          preset.light
                            ? () => accountTheme.selectTheme(preset.id, "light")
                            : undefined
                        }
                        onSelectDark={
                          preset.dark
                            ? () => accountTheme.selectTheme(preset.id, "dark")
                            : undefined
                        }
                      />
                    ))}
                  </div>
                </div>

                <div className="flex flex-col gap-2.5 pt-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-sm font-semibold">
                      Custom themes ({activeConfig.customThemes.length}/
                      {MAX_CUSTOM_THEMES})
                    </h4>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={
                          accountTheme.isPending ||
                          activeConfig.customThemes.length >= MAX_CUSTOM_THEMES
                        }
                        onClick={() => setImportOpen(true)}
                      >
                        <UploadIcon data-icon="inline-start" />
                        Import theme
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={
                          accountTheme.isPending ||
                          activeConfig.customThemes.length >= MAX_CUSTOM_THEMES
                        }
                        onClick={() => {
                          onOpenThemeEditor(null);
                        }}
                      >
                        <PlusIcon data-icon="inline-start" />
                        New theme
                      </Button>
                    </div>
                  </div>

                  {activeConfig.customThemes.length === 0 ? (
                    <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                      Create a custom palette with live preview or import a VS
                      Code color theme JSON.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                      {activeConfig.customThemes.map((custom) => {
                        const { light: lightColors, dark: darkColors } =
                          getCustomThemePolarities(custom);
                        const isDeleting = confirmDeleteId === custom.id;

                        return (
                          <div
                            key={custom.id}
                            className="flex flex-col gap-1.5"
                          >
                            <ThemePreviewCard
                              label={custom.name}
                              lightColors={lightColors}
                              darkColors={darkColors}
                              displayAppearance={displayAppearance}
                              isLightActive={
                                activeConfig.lightThemeId === custom.id
                              }
                              isDarkActive={
                                activeConfig.darkThemeId === custom.id
                              }
                              disabled={accountTheme.isPending}
                              onSelectBoth={() =>
                                accountTheme.selectTheme(custom.id, "both")
                              }
                              onSelectLight={
                                lightColors
                                  ? () =>
                                      accountTheme.selectTheme(
                                        custom.id,
                                        "light",
                                      )
                                  : undefined
                              }
                              onSelectDark={
                                darkColors
                                  ? () =>
                                      accountTheme.selectTheme(
                                        custom.id,
                                        "dark",
                                      )
                                  : undefined
                              }
                            />

                            <div className="flex items-center justify-end gap-1 px-0.5">
                              {isDeleting ? (
                                <>
                                  <span className="mr-auto text-xs text-destructive">
                                    Delete theme?
                                  </span>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    onClick={() => setConfirmDeleteId(null)}
                                  >
                                    Cancel
                                  </Button>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="destructive"
                                    disabled={accountTheme.isPending}
                                    onClick={() => {
                                      accountTheme.deleteCustomTheme(custom.id);
                                      setConfirmDeleteId(null);
                                    }}
                                  >
                                    Confirm
                                  </Button>
                                </>
                              ) : (
                                <>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    aria-label={`Edit ${custom.name}`}
                                    onClick={() => {
                                      onOpenThemeEditor(custom);
                                    }}
                                  >
                                    <PencilIcon data-icon="inline-start" />
                                    Edit
                                  </Button>
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={`Duplicate ${custom.name}`}
                                    title="Duplicate"
                                    disabled={
                                      accountTheme.isPending ||
                                      activeConfig.customThemes.length >=
                                        MAX_CUSTOM_THEMES
                                    }
                                    onClick={() =>
                                      accountTheme.duplicateCustomTheme(
                                        custom.id,
                                      )
                                    }
                                  >
                                    <CopyIcon />
                                  </Button>
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="ghost"
                                    aria-label={`Export ${custom.name}`}
                                    title="Export JSON"
                                    onClick={() => downloadThemeJson(custom)}
                                  >
                                    <DownloadIcon />
                                  </Button>
                                  <Button
                                    type="button"
                                    size="icon-sm"
                                    variant="destructive"
                                    aria-label={`Delete ${custom.name}`}
                                    title="Delete"
                                    disabled={accountTheme.isPending}
                                    onClick={() =>
                                      setConfirmDeleteId(custom.id)
                                    }
                                  >
                                    <Trash2Icon />
                                  </Button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </section>
            )}
            {section === "security" && (
              <>
                <h2 className="text-xl font-semibold">Sign-in</h2>
                <AccountPasswordSection
                  hasLocalPassword={
                    identitiesQuery.data?.hasLocalPassword ?? false
                  }
                  loading={identitiesQuery.isPending}
                  error={identitiesQuery.error}
                />

                <Separator />

                {identitiesQuery.data?.github && (
                  <>
                    <AccountGithubSection
                      key={identitiesQuery.data.github.subject}
                      github={identitiesQuery.data.github}
                    />
                    <Separator />
                  </>
                )}
                <AccountIdentitiesSection
                  identities={identitiesQuery.data?.oidcIdentities ?? []}
                  loading={identitiesQuery.isPending}
                  loaded={identitiesQuery.isSuccess}
                  error={identitiesQuery.error}
                  onRetry={() => void identitiesQuery.refetch()}
                />
              </>
            )}
            {section === "runners" && <AccountRunnersSection />}
            {section === "penpot" && <AccountPenpotSection open />}
          </fieldset>
        </div>
      </div>
      <ThemeImportDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        existingIds={customThemeIds}
        isSaving={accountTheme.isPending}
        saveError={localError}
        onImport={(theme) =>
          accountTheme.saveCustomTheme(theme, { apply: true })
        }
      />
    </main>
  );
}
