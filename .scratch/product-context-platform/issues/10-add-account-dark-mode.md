# 10: Add account-level dark mode

**What to build:** Let Concord follow the operating-system color scheme by default while allowing each user to persist a Light, Dark, or System preference across browsers and devices.

**Blocked by:** 02: Enforce workspace roles and capabilities.

**Status:** ready-for-agent

- [ ] Every user has an account-level theme preference with the values `system`, `light`, and `dark`; existing and new users default to `system`.
- [ ] A signed-in user can change the preference from the Concord interface, and the API returns the effective preference without permitting one user to change another user's setting.
- [ ] The selected theme applies before authenticated application content renders and does not flash the wrong theme during navigation, reload, sign-in, or sign-out.
- [ ] `system` responds to `prefers-color-scheme` changes without a reload, while explicit Light and Dark choices remain stable.
- [ ] Concord's semantic colors, controls, focus states, status indicators, rendered artifacts, diffs, and code surfaces remain readable and meet WCAG AA contrast in both themes.
- [ ] The theme control works on desktop and mobile and exposes its current state and choices to assistive technology.
- [ ] Tests cover preference authorization and persistence, system changes, explicit overrides, first render, both authenticated and signed-out screens, and representative desktop and mobile visual states.
