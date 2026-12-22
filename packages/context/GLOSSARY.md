# Canonical context glossary

Canonical context describes the product and the evidence behind its decisions. It distinguishes product intent from proposed edits and analysis findings.

## Language

**Feature**:
A larger product capability that can contain multiple stories.
_Avoid_: Story as a synonym for feature

**Story**:
A deliverable user outcome tracked in Werkli, optionally associated with a feature. An unlinked story is still a story. A linked [Forge issue](../../docs/delivery/GLOSSARY.md) tracks external collaboration.
_Avoid_: Feature, requirement, sprint task

**Requirement**:
A constraint or rule that can apply across features and stories.
_Avoid_: Story as a synonym for requirement

**Acceptance criteria**:
Observable conditions used to decide whether a story's user outcome has been delivered.
_Avoid_: Estimates, implementation steps

**Browser check**:
An attempt to verify one of a **Story**’s **acceptance criteria** in a browser against a specific application revision. Its result records what was observed or why the check was blocked; a pass does not mean a reviewer accepted the outcome.

**Story owner**:
A person accountable for the **Story**'s product intent, identified by their personal [**Handle**](../../docs/workspace-access/GLOSSARY.md#language). Ownership does not itself grant workspace permissions.
_Avoid_: Product owner or workspace admin as a synonym

**Part-of relationship**:
The association of a story with its parent feature. A story has at most one parent feature; a feature can contain many stories.
_Avoid_: Implements or depends-on as a synonym for containment

**Artifact status**:
The declared standing of product knowledge, such as proposed or approved. It is independent of whether an edit has been saved, published, or reviewed.
_Avoid_: Draft status, sprint status

**Context draft**:
A proposed artifact change saved against a recorded context revision. Werkli saves story edits automatically so other workspace editors can resume them. Saving leaves the **authoritative revision** unchanged.
_Avoid_: Unsaved edits, submitted review, published artifact

**Authoritative revision**:
The context revision accepted through the workspace's publication policy. A pending review does not replace it.
_Avoid_: Latest draft, review head

**Contribution proposal**:
A suggested change to a document or design that a contributor submits for review. Acceptance records the reviewer's decision but does not change the **authoritative revision**.
_Avoid_: Pull request as a synonym

**Gap**:
A finding backed by evidence that product knowledge is missing, incomplete, inconsistent or lacks a relevant link.

**Gap impact**:
The consequence of leaving a **Gap** unaddressed. It is independent of how strongly the evidence supports the finding.

**Gap dismissal**:
A workspace member's decision that a **Gap** requires no action given the current evidence.

**Gap resolution**:
Confirmation that the underlying **Gap** has been addressed. A **Context draft** alone records work in progress.

**Product idea**:
A suggestion for new product behavior. A suggestion alone does not establish a **Gap**.

**Story validation**:
An evidence-backed analysis of a story's feasibility, affected areas, gaps, and risks, with source provenance and uncertainty. It does not constitute acceptance of the delivered outcome.
_Avoid_: Schema validation, acceptance proof
