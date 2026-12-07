# 04: Find the answer someone gave to a structured question

**What to build:** A teammate searching for a decision can find the structured question and the answer a participant actually submitted. Opening the result shows that exchange with the prompt and answer clearly distinguished.

**Blocked by:** 01: Find and open a newly submitted message.

**Status:** ready-for-agent

- [ ] Once answered, project the question text and the selected or free-text answer as one searchable exchange within seconds. Terms may match across the prompt and submitted answer. Use the answer time for recency.
- [ ] Identify the answering participant and distinguish their answer from the agent's prompt. Pending questions, unselected choices, and raw tool data do not contribute matches.
- [ ] Use the same interpretation and stable exchange identity when reading an existing journal and when processing a new answer. Opening the link after reload still resolves the visible exchange.
- [ ] Exercise HTTP search and link resolution for selected and free-text answers and a replayed journal; verify no duplicate result or match on an unselected option.
- [ ] In the browser, answer “Keep the legacy importer,” find the exchange, and open it. Verify the same search does not return a different exchange where those words appeared only as a rejected option.
