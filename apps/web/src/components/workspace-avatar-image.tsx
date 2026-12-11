import { getGetApiWorkspacesWorkspaceIdAvatarsIdentityUrl } from "@/api/generated/concord";
import { AvatarImage } from "@/components/ui/avatar";

export function WorkspaceAvatarImage({
  workspaceId,
  identity,
  avatarUrl,
}: {
  workspaceId: string;
  identity?: string | undefined;
  avatarUrl?: string | null | undefined;
}) {
  const src =
    avatarUrl === undefined && identity
      ? getGetApiWorkspacesWorkspaceIdAvatarsIdentityUrl(
          workspaceId,
          encodeURIComponent(identity),
        )
      : avatarUrl;
  return src ? <AvatarImage src={src} alt="" /> : null;
}
