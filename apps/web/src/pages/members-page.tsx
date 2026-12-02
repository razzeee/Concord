import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { AddWorkspaceMember, Workspace, WorkspaceRole } from "@concord/contracts";
import { Button } from "@/components/ui/button";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  deleteApiWorkspacesWorkspaceIdMembersMemberId,
  getApiWorkspaces,
  getApiWorkspacesWorkspaceIdMembers,
  patchApiWorkspacesWorkspaceIdMembersMemberId,
  postApiWorkspacesWorkspaceIdMembers,
} from "@/api/generated/concord";
import { ErrorAlert, pagePad, sessionQuery, WorkspaceShell } from "@/lib/page-primitives";

const roleOptions: { value: WorkspaceRole; label: string }[] = [
  { value: "owner", label: "Owner" },
  { value: "product_contributor", label: "Product contributor" },
  { value: "designer", label: "Designer" },
  { value: "engineer", label: "Engineer" },
  { value: "reviewer", label: "Reviewer" },
  { value: "viewer", label: "Viewer" },
];

function RoleOptions() {
  return roleOptions.map((role) => (
    <NativeSelectOption key={role.value} value={role.value}>{role.label}</NativeSelectOption>
  ));
}

export function MembersPage({ workspaceId }: { workspaceId: string }) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const session = useQuery(sessionQuery());
  const workspaces = useQuery({
    queryKey: ["workspaces"],
    queryFn: ({ signal }) => getApiWorkspaces({ signal }) as Promise<Workspace[]>,
  });
  const workspace = workspaces.data?.find((item) => item.id === workspaceId);
  const canManageMembers = workspace?.actions.includes("members.manage") ?? false;
  const members = useQuery({
    queryKey: ["workspaces", workspaceId, "members"],
    queryFn: ({ signal }) => getApiWorkspacesWorkspaceIdMembers(workspaceId, { signal }),
    enabled: canManageMembers,
  });
  const refreshMembers = () => client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "members"] });
  const refreshAccess = () => Promise.all([refreshMembers(), client.invalidateQueries({ queryKey: ["workspaces"] })]);
  const add = useMutation({
    mutationFn: (input: AddWorkspaceMember) => postApiWorkspacesWorkspaceIdMembers(workspaceId, input),
    onSuccess: refreshMembers,
  });
  const changeRole = useMutation({
    mutationFn: ({ userId, role }: { userId: string; role: WorkspaceRole }) =>
      patchApiWorkspacesWorkspaceIdMembersMemberId(workspaceId, userId, { role }),
    onSuccess: async (_member, input) => {
      await refreshAccess();
      if (input.userId === session.data?.user.id && input.role !== "owner") {
        await navigate({ to: "/workspaces/$workspaceId", params: { workspaceId } });
      }
    },
  });
  const remove = useMutation({
    mutationFn: (userId: string) => deleteApiWorkspacesWorkspaceIdMembersMemberId(workspaceId, userId),
    onSuccess: async (_result, userId) => {
      await refreshAccess();
      if (userId === session.data?.user.id) await navigate({ to: "/" });
    },
  });
  const error = members.error ?? add.error ?? changeRole.error ?? remove.error;
  return (
    <WorkspaceShell workspace={workspace} active="members">
      <section className={`${pagePad} max-w-5xl`}>
        <h1 className="sr-only">Members</h1>
        {workspaces.isSuccess && !canManageMembers ? <div className="mt-6"><ErrorAlert message="You do not have permission to manage this workspace." /></div> : null}
        {error ? <div className="mt-6"><ErrorAlert message={error.message} /></div> : null}
        {canManageMembers ? (
          <>
            <form
              className="py-8"
              onSubmit={(event) => {
                event.preventDefault();
                const form = event.currentTarget;
                const data = new FormData(form);
                add.mutate(
                  { email: String(data.get("email")), role: String(data.get("role")) as WorkspaceRole },
                  { onSuccess: () => form.reset() },
                );
              }}
            >
              <FieldGroup className="grid grid-cols-1 items-end gap-4 md:grid-cols-[1fr_220px_auto]">
                <Field>
                  <FieldLabel htmlFor="member-email">Email</FieldLabel>
                  <Input id="member-email" name="email" type="email" required />
                </Field>
                <Field>
                  <FieldLabel htmlFor="member-role">Role</FieldLabel>
                  <NativeSelect id="member-role" name="role" defaultValue="viewer" className="w-full"><RoleOptions /></NativeSelect>
                </Field>
                <Button type="submit" disabled={add.isPending}>Add member</Button>
              </FieldGroup>
            </form>
            <Separator />
            <div className="member-list">
              {members.isPending ? (
                <div className="flex flex-col gap-3 py-4">
                  <Skeleton className="h-14 w-full rounded-md" />
                  <Skeleton className="h-14 w-full rounded-md" />
                </div>
              ) : members.data?.map((member) => (
                <article key={member.id} className="grid grid-cols-1 items-center gap-4 border-b py-4 md:grid-cols-[1fr_180px_auto]">
                  <div>
                    <h2 className="text-sm font-semibold font-medium">{member.name}</h2>
                    <p className="text-xs text-muted-foreground">{member.email}</p>
                  </div>
                  <Field>
                    <FieldLabel htmlFor={`role-${member.id}`}>Role</FieldLabel>
                    <NativeSelect
                      id={`role-${member.id}`}
                      aria-label={`Role for ${member.email}`}
                      value={member.role}
                      disabled={changeRole.isPending}
                      onChange={(event) => changeRole.mutate({ userId: member.id, role: event.target.value as WorkspaceRole })}
                      className="w-full"
                    >
                      <RoleOptions />
                    </NativeSelect>
                  </Field>
                  <Button variant="outline" disabled={remove.isPending} onClick={() => remove.mutate(member.id)}>Remove</Button>
                </article>
              ))}
            </div>
          </>
        ) : null}
      </section>
    </WorkspaceShell>
  );
}
