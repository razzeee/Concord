# Give every account a permanent personal handle

People editing Markdown through Git need stable names for artifact owners and Story Assignees, including on installations with federation disabled. Use the full ActivityPub [Handle](../workspace-access/GLOSSARY.md#language), such as `@alice@werkli.example`. Having a handle grants no permission to federate posts or replies.

## Consequences

New users choose an available handle at registration. For existing accounts without one, run a one-time migration using the part of the email address before `@`. Normalize it to the handle rules, reserve claimed and retired names, and add numeric suffixes to resolve collisions. Later email changes leave handles intact.

Anyone who can read the repository can see handles in committed files and history. A generated handle can reveal part of an email address and link a person's contributions across projects. Keep legacy owner references readable and preserve unresolved names until someone explicitly maps them.
