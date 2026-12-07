# 02: Find a passage from remembered words or a code identifier

**What to build:** A reader can find a message without remembering the original word order or capitalization. A reader who remembers a phrase or identifier can quickly distinguish the best match from other passages.

**Blocked by:** 01: Find and open a newly submitted message.

**Status:** ready-for-agent

- [ ] Match all query terms case-insensitively within one searchable exchange. Searching for “legacy importer” finds “the importer still uses the legacy format,” but does not combine words from different messages in the same thread.
- [ ] Preserve identifiers such as `request_command` as typed, including inside quoted code.
- [ ] Rank contiguous exact phrases first, then sort by descending message or answer time within each rank. Break ties consistently; a reader paging through unchanged results sees no missing or duplicate matches.
- [ ] Exercise HTTP search with reordered terms, an identifier, an older exact phrase, a newer non-phrase match, and tied timestamps across a page boundary. Only readable exchanges affect result order and pages.
- [ ] In the browser, search using remembered words and an identifier, distinguish individual passages from the same thread, and open the intended occurrence.
