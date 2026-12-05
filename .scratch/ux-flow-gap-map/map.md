# Concord workspace walkthrough

## What the walkthrough covered

A workspace admin tested commit `dfd2f425` at widths of 1440 and 390 pixels. The fixture had a fresh database, the API, worker, runner, and two disposable Git repositories. The publication receipt opened the exact commit in Git. The fixture had no Forgejo or GitLab connection, live AI provider, or Penpot instance. Those parts of the walkthrough covered setup and blocked actions only.

## Findings at that revision

| Area                   | Observation                                                                                                                                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Overview               | **New story** was available before context synchronization. Trying it produced an error with no link to Sources.                                                                                                                 |
| Sources and Import     | A registered source still needed synchronization. **Import Code** said provisioning was pending even when the deployment had disabled it.                                                                                        |
| Stories                | The admin could preview, publish, and open the pinned story. **All stories** discarded unsaved edits without asking. Reloading the Drafts tab showed Published instead.                                                          |
| Documents and Code     | The Documents collection showed only a breadcrumb. The Code collection reported a broken file link. Direct links to the Checkout requirement and `src/receipt.ts` worked.                                                        |
| Design                 | Before the admin connected the workspace to Penpot, the page showed personal account setup and a disabled create-account action.                                                                                                 |
| Agents and skills      | The draft editor linked to agent setup. The published story offered **Validate with AI** without an eligible agent and called the setup page “Agents & MCP”.                                                                     |
| Workbench              | A synchronized application repository supported code browsing but lacked the Git host connection needed to start a thread. The dialog accepted a prompt before showing the error. It showed a blank Model row and no setup link. |
| Delivery and Schedules | Schedules linked to Sources. Delivery suggested starting work in Workbench even though the same missing Git host blocked that action.                                                                                            |
| Navigation             | At 390 pixels, 13 workspace links and their group labels pushed the Workbench content about 398 pixels below the top of the screen.                                                                                              |
| Members and Settings   | The admin could assign roles and inspect capability and publication settings. The walkthrough did not cover other roles.                                                                                                         |

## Changes and verification

1. Restore the Documents and Code collections. Check sidebar links, command palette results, breadcrumbs, search filters, and direct links against empty and populated collections on desktop and narrow screens.
2. Show the prerequisite for the action the user chose. Story writing needs synchronized context. Workbench needs a supported application source and an eligible model. Distinguish manual registration, automatic provisioning, and one-time import. Link admins to setup and tell other members who can help. Preserve entered text and the selected story.
3. Connect the published revision to its Workbench thread and pull request. Offer **Start coding** or **Resume thread**, show the originating revision in Workbench, and link to the pull request and review state in Delivery. Check direct publication and publication by pull request against the receipt.
4. Collapse workspace navigation on narrow screens. Show the current section on the navigation button. Preserve the selected Stories tab and ask before discarding draft edits.
5. Verify the handoffs on desktop and at 390 pixels with a configured fixture. A product owner publishes or requests review, an engineer implements that revision, and a reviewer merges the pull request and returns to the story. A designer connects Penpot and links a retained board, then a product owner opens the evidence. Include a permission or synchronization failure and recovery in each journey. Check that the Schedule and Workbench thread both lead to the same run.
