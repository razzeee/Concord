# 02: Refresh linked forge issues live

**What to build:** A teammate can link or unlink an external forge issue in a Workbench thread. Participants viewing the thread or its Story see the change without reloading.

**Blocked by:** None (can start immediately)

**Status:** completed

- [x] With two signed-in participants, linking an issue updates both views once. Reconnecting restores the current links without duplicates.
- [x] Unlinking removes the association without closing the issue. A Story retains the link if another readable thread still references it.
- [x] The server checks access and repository generation before returning links. A participant who loses access receives no private issue details.
- [x] Test Forgejo and GitLab links with matching issue numbers in different repositories. Verify the actor and outcome for each change.

## Comments

The API test used PostgreSQL. Browser tests simulated the event stream and forge responses. Live provider checks remain open.
