# 12: Index application code and symbols

**What to build:** Let engineers and agents search files and symbols from the pinned primary application revision, with every result tied to the code snapshot that produced it.

**Blocked by:** 03: Register and pin Git repositories.

**Status:** completed

- [x] A revision-triggered job indexes permitted application files and supported language symbols from an isolated checkout.
- [x] Users can search file paths, source text, and symbols and open a result at its pinned revision.
- [x] Every result reports repository identity, revision, file path, and available symbol location.
- [x] Binary, oversized, generated, ignored, and policy-denied files are excluded with observable index coverage.
- [x] A later repository revision marks previous results stale rather than relabeling them as current.
- [x] Tests cover representative repositories, unsupported files, source changes, indexing failure, retries, and cross-workspace isolation.
