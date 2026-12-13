# 13: Shared tasks

**What to build:** Show participants which children, commands, watches and Runs still need attention before a parent reports completion.

**Blocked by:** 09: Structured results; 10: Structured questions; 12: Command progress

**Status:** completed

- [x] Use existing identities. Show owner, current state, last update and authorized evidence links. Distinguish running, waiting for input, blocked and completed work.
- [x] Show attributed answers and cancellations live and after reconnect. Require the parent to report unresolved work before claiming completion.
- [x] Test concurrent participants, permission loss and restart with missing journals. Verify desktop and narrow layouts, keyboard access and reduced motion.

## Comments

At `b84b1b7f`, 102 database, 12 browser, 16 agent and 97 Git tests passed. Parent replies listed unresolved work first. Structured submissions failed without the current report. A missing journal blocked the child. Permission loss hid the child and its watch. Two participants saw who answered and cancelled after reconnect. Desktop and narrow browser tests covered keyboard access and reduced motion. The guest and live forge integration tests did not run.
