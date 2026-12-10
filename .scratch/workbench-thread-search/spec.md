# Workbench thread search

Status: ready-for-agent

## Problem Statement

A teammate remembers discussing the legacy importer but cannot remember the thread title or who started it. The Workbench rail filters the newest page of threads by metadata. It cannot find the passage where someone explained the importer or selected an answer about its future. Even if the teammate finds the right thread, sharing the thread alone leaves the next reader to find the passage again.

## Solution

Add **Search messages** to the Workbench rail and the command palette. Search the current workspace for passages the reader can open. Show who said what, when, and in which thread. Opening or sharing a result leads to that exchange in its original context, even in a long, archived thread. Keep the existing rail filter for people who already know the title, branch, or story.

## User Stories

1. As a workspace member, I want to start a message search from Workbench or `⌘K`, so that I can find a discussion without knowing its thread title.
2. As a returning contributor, I want to keep filtering the rail by thread metadata, so that finding a known thread remains quick.
3. As a teammate, I want to search user messages and completed assistant replies, including quoted code, so that I can find both a question and the explanation that followed.
4. As a teammate, I want to see an answered structured question and its submitted answer together, so that I can distinguish the choice someone made from alternatives they were offered.
5. As an engineer, I want `legacy importer` to match “the importer still uses the legacy format,” so that I need not remember the exact wording or capitalization.
6. As an engineer, I want to search an identifier such as `request_command` as typed, so that I can retrieve discussions about that specific tool.
7. As a reader, I want exact phrases first and newer matches first within each rank, so that the most useful passages are easy to scan.
8. As a teammate, I want separate results for distinct matching messages, each with a passage, speaker, date, and thread title, so that I can choose the right occurrence.
9. As a workspace member, I want older, archived, and Schedule-created threads included and their status or origin apparent, so that I can recover past work without guessing where it happened.
10. As a collaborator, I want a submitted message, completed reply, or newly answered question to appear within seconds, so that I can find it while the thread is still active.
11. As a reader, I want to know when older messages are still being indexed, so that I do not interpret a partial search as evidence that a discussion never happened.
12. As a reader, I want to open the highlighted exchange with surrounding messages, then go Back to my query and place in the results, so that I can compare several matches.
13. As a contributor, I want a link I can paste into a story that opens the exact exchange, so that another reader can verify it without repeating my search.
14. As a workspace member, I want current transcript permissions applied to searches and shared links, so that a thread listed in the rail does not expose a conversation I cannot read.

## Implementation Decisions

- Search is a workspace-scoped transcript read. Apply the same authorization as opening the transcript, including configured and active profile restrictions. Apply it before ranking, pagination, counts, snippets, or coverage reporting. Recheck access when opening a link.
- Workbench execution journals remain the source of conversation history. Keep searchable content in PostgreSQL as a rebuildable projection. Backfill existing journals beyond the first rail page, including archived threads. A backfill running alongside live updates, or retried after interruption, must neither lose nor duplicate exchanges.
- Index visible user text and completed assistant prose, preserving quoted code. For a structured question, project the question and its submitted answer as one exchange, including selected or free-text answers. Do not index pending questions, unselected choices, thinking, raw tool arguments or output, attachment contents, or system activity. Never present an option as something the participant said unless they submitted it.
- Require all query terms in one message or answered exchange, case-insensitively and in any order. Prefer a contiguous exact phrase, then sort by descending message or answer time within each rank. Use stable ordering for ties. Do not merge separate messages from a thread to satisfy a query.
- Return one result per matching unit, with enough text around the match to recognize it. Identify the speaker; for a structured question distinguish the prompt from the participant’s answer. Label archived and Schedule-created threads where applicable. When coverage is incomplete, show available results with “Older messages are still being indexed” rather than claiming a definitive empty result.
- Preserve Schedule origin when a Schedule is deleted. Threads whose Schedule and Run links were already erased have no reliable origin to recover.
- Address an exchange by thread and stable journal identity, not its position in a rendered list or a paging cursor. Resolve answered structured questions to the same visible exchange after reload. Load enough surrounding history to show the target without requiring the reader to page backward manually. A copied link works without the sender’s query and reveals no passage when the recipient lacks access.

## Testing Decisions

Test observable behavior at two existing boundaries. A change to the index storage, job layout, or UI component structure should not require rewriting these tests.

1. **Workbench HTTP API.** Follow the existing workspace authorization, transcript paging, and durable question test patterns. Exercise historical and newly submitted exchanges, incomplete and completed coverage, and overlapping backfill and live writes. Assert identifier matching, word order, phrase priority, recency, one result per exchange, and exclusion of rejected options and non-conversational text. Compare two users’ results, including the case where both can list a thread but only one can read it. Restricted history must not change observable counts, pages, or coverage for the other user. Revoke access and retry an existing message link.
2. **Workbench in a browser.** Extend the existing Playwright rail, navigation, question, and paging journeys on desktop and narrow screens. Exercise both entry points and preserve the existing rail filter. Find an exchange older than the initial transcript page, verify its passage and attribution, open it in context, and return to the same search position. Exercise copied links as authorized and unauthorized readers. Check that the incomplete-history message is distinct from a completed empty result.

## Out of Scope

Agent or MCP search tools, cross-workspace search, semantic or generated answers, searching tool logs or attachments, changing thread access, and browser QA evidence capture are separate work. Finding a passage does not publish it or make it authoritative product knowledge.

## Further Notes

“Keep the legacy importer” should be findable whether a teammate typed it as a message or submitted it as an answer to a structured question. If it appeared only as an unselected option, that exchange must not match on those words.
