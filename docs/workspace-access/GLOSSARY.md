# Workspace access

Ownership identifies who controls a workspace. Membership and roles describe what a person can do there.

## Language

**Concord organization**:
A group of people that can own workspaces and share resources and policies across them.
_Avoid_: GitHub organization, GitLab group or Forgejo organization as a synonym

**Workspace owner**:
The single person or **Concord organization** responsible for a workspace, its transfer and its resource usage.
_Avoid_: Story owner, workspace administrator

**Workspace administrator**:
A person who manages a workspace on behalf of its **Workspace owner**.

**Organization role**:
A person's authority within a **Concord organization**. Member grants read access across the organization, Admin adds resource and membership management, and Owner adds control of transfers and deletion.

**Inherited access**:
Workspace permissions a person receives through an **Organization role**.

**Direct assignment**:
A workspace role granted to one person independently of **Inherited access**.

**Outside collaborator**:
A person with a **Direct assignment** in a workspace whose **Concord organization** they have not joined.

**Workspace transfer**:
A change of **Workspace owner** that preserves the workspace's identity. Ownership of linked repositories stays with their Git host accounts.

**Public workspace**:
A workspace where anonymous visitors can read content made public in Concord. Its visibility is independent of repository visibility.

**Public revision**:
A revision that anonymous visitors may read in a **Public workspace**. An authoritative revision can remain private.

**Withdrawal**:
The end of public access to previously visible content in Concord. It does not erase copies held elsewhere.

**Remote participant**:
A person who interacts with a **Public workspace** through an account on another instance.
