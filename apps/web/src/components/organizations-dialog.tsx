import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as concord from "@/api/generated/concord";
import type { GetApiOrganizations200OrganizationsItem as Organization } from "@/api/generated/models";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@/components/ui/native-select";
import { ErrorAlert } from "@/lib/page-primitives";

const roles = { member: "Member", admin: "Admin", owner: "Owner" };

function RoleOptions({ owner }: { owner: boolean }) {
  return (
    <>
      <NativeSelectOption value="member">Member</NativeSelectOption>
      <NativeSelectOption value="admin">Admin</NativeSelectOption>
      {owner ? (
        <NativeSelectOption value="owner">Owner</NativeSelectOption>
      ) : null}
    </>
  );
}

function OrganizationMembers({
  organization,
  refresh,
}: {
  organization: Organization;
  refresh: () => Promise<void>;
}) {
  const { id: organizationId, role, members } = organization;
  const owner = role === "owner";
  const [confirm, setConfirm] = useState(false);
  const [departure, setDeparture] = useState<{
    id: string;
    retained: string[];
  }>();
  const update = concord.usePutApiOrganizationsOrganizationIdMembers({
    mutation: { onSettled: refresh },
  });
  const remove = concord.useDeleteApiOrganizationsOrganizationId({
    mutation: { onSettled: refresh },
  });
  const [email, setEmail] = useState("");
  const [newRole, setNewRole] = useState<Organization["role"]>("member");
  return (
    <>
      <p className="text-sm">Your role: {roles[role]}</p>
      {role !== "member" ? (
        <>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              update.mutate(
                {
                  organizationId,
                  data: { email, role: newRole, expectedRole: null },
                },
                {
                  onSuccess: () => {
                    setEmail("");
                    setNewRole("member");
                  },
                },
              );
            }}
          >
            <FieldGroup className="flex flex-col gap-3 sm:flex-row sm:items-end">
              <Field>
                <FieldLabel htmlFor="organization-email">
                  Member email
                </FieldLabel>
                <Input
                  required
                  type="email"
                  id="organization-email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </Field>
              <div className="flex shrink-0 items-center gap-2">
                <NativeSelect
                  aria-label="New member role"
                  value={newRole}
                  onChange={(event) =>
                    setNewRole(event.target.value as Organization["role"])
                  }
                >
                  <RoleOptions owner={owner} />
                </NativeSelect>
                <Button type="submit" disabled={update.isPending}>
                  Add member
                </Button>
              </div>
            </FieldGroup>
          </form>
          {update.error ? <ErrorAlert message={update.error.message} /> : null}
          <ul className="divide-y">
            {members.map((member) => {
              const editable = owner || member.role !== "owner";
              return (
                <li
                  key={member.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                >
                  <span className="min-w-0 font-medium wrap-anywhere">
                    {member.name}
                  </span>
                  <div className="flex items-center gap-2">
                    <NativeSelect
                      aria-label={`Role for ${member.name}`}
                      disabled={!editable || update.isPending}
                      value={member.role}
                      onChange={(event) =>
                        update.mutate({
                          organizationId,
                          data: {
                            userId: member.id,
                            role: event.target.value as Organization["role"],
                            expectedRole: member.role,
                          },
                        })
                      }
                    >
                      <RoleOptions owner={owner || member.role === "owner"} />
                    </NativeSelect>
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove ${member.name}`}
                      disabled={!editable || update.isPending}
                      onClick={() =>
                        setDeparture({ id: member.id, retained: [] })
                      }
                    >
                      Remove
                    </Button>
                  </div>
                  {departure?.id === member.id ? (
                    <div className="grid w-full gap-3 rounded-md bg-muted p-3">
                      <p>
                        Remove {member.name} from {organization.name}? They will
                        lose inherited access to all its workspaces.
                      </p>
                      {member.directAssignments.length ? (
                        <fieldset className="grid gap-2">
                          <legend className="mb-2">
                            Select any direct assignments to keep as an Outside
                            collaborator.
                          </legend>
                          {member.directAssignments.map(
                            ({ id, name, roles }) => (
                              <FieldLabel key={id}>
                                <Checkbox
                                  checked={departure.retained.includes(id)}
                                  onCheckedChange={(checked) =>
                                    setDeparture({
                                      ...departure,
                                      retained: checked
                                        ? [...departure.retained, id]
                                        : departure.retained.filter(
                                            (item) => item !== id,
                                          ),
                                    })
                                  }
                                />
                                Keep {name}:{" "}
                                {roles.join(", ").replaceAll("_", " ")}
                              </FieldLabel>
                            ),
                          )}
                        </fieldset>
                      ) : null}
                      <div className="flex flex-wrap gap-2">
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={update.isPending}
                          onClick={() =>
                            update.mutate(
                              {
                                organizationId,
                                data: {
                                  userId: member.id,
                                  role: null,
                                  expectedRole: member.role,
                                  retainWorkspaceIds: departure.retained,
                                },
                              },
                              { onSuccess: () => setDeparture(undefined) },
                            )
                          }
                        >
                          Confirm removal
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setDeparture(undefined)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {owner ? (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-muted-foreground">
                Keep two active Owners so someone can manage access if one loses
                their account.
              </p>
              {remove.error ? (
                <ErrorAlert message={remove.error.message} />
              ) : null}
              {confirm ? (
                <>
                  <p className="text-sm">
                    Delete {organization.name} and remove all members? You
                    cannot undo this.
                  </p>
                  <div className="flex gap-2">
                    <Button
                      variant="destructive"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate({ organizationId })}
                    >
                      Confirm deletion
                    </Button>
                    <Button variant="outline" onClick={() => setConfirm(false)}>
                      Cancel
                    </Button>
                  </div>
                </>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setConfirm(true)}
                >
                  Delete organization
                </Button>
              )}
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}

export function OrganizationsDialog() {
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string>();
  const [name, setName] = useState("");
  const list = concord.useGetApiOrganizations({
    query: { refetchInterval: open ? 2500 : false },
  });
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({
        queryKey: concord.getGetApiOrganizationsQueryKey(),
      }),
      client.invalidateQueries({
        queryKey: concord.getGetApiWorkspacesQueryKey(),
      }),
      client.invalidateQueries({
        predicate: ({ queryKey }) =>
          typeof queryKey[2] === "string" &&
          concord
            .getGetApiWorkspacesWorkspaceIdMemberIdentitiesQueryKey(queryKey[2])
            .every((part, index) => queryKey[index] === part),
      }),
    ]);
  };
  const create = concord.usePostApiOrganizations({
    mutation: {
      onSuccess: async (created) => {
        await refresh();
        setName("");
        setSelected(created.id);
      },
    },
  });
  const organizations = list.data?.organizations ?? [];
  const current =
    selected === ""
      ? undefined
      : (organizations.find((org) => org.id === selected) ?? organizations[0]);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        Organizations
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Organizations</DialogTitle>
          <DialogDescription>
            Members can read shared workspaces. Admins manage members and
            workspaces. Owners can also change ownership and delete an empty
            organization.
          </DialogDescription>
        </DialogHeader>
        {list.error ? <ErrorAlert message={list.error.message} /> : null}
        {organizations.length ? (
          <NativeSelect
            aria-label="Organization"
            className="w-full"
            value={current?.id ?? ""}
            onChange={(event) => setSelected(event.target.value)}
          >
            {organizations.map((org) => (
              <NativeSelectOption key={org.id} value={org.id}>
                {org.name}
              </NativeSelectOption>
            ))}
            {list.data?.canCreate ? (
              <NativeSelectOption value="">New organization</NativeSelectOption>
            ) : null}
          </NativeSelect>
        ) : null}
        {current ? (
          <OrganizationMembers
            key={`${current.id}:${current.role}`}
            organization={current}
            refresh={refresh}
          />
        ) : list.data?.canCreate ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              create.mutate({ data: { name } });
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="organization-name">
                  Organization name
                </FieldLabel>
                <Input
                  id="organization-name"
                  required
                  minLength={2}
                  maxLength={100}
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              {create.error ? (
                <ErrorAlert message={create.error.message} />
              ) : null}
              <Button type="submit" disabled={create.isPending}>
                Create organization
              </Button>
            </FieldGroup>
          </form>
        ) : list.data ? (
          <p className="text-sm">
            Ask an organization Admin to add your account.
          </p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
