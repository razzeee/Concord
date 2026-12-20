# Werkli branding

Use the [original SVGs](../apps/web/public/brand/) for new artwork. The lettering consists of paths, so you can open the files in a vector editor without installing a font. Keep the proportions and the space between the sparrow and the lettering.

## Choose the artwork

| Artwork              | Light background                                                        | Dark background                                                         | Where to use it                                                                                       |
| -------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Horizontal logo      | [Outlined bird](../apps/web/public/brand/werkli-on-light.svg)           | [Cream bird](../apps/web/public/brand/werkli-on-dark.svg)               | Sign-in screen, workspace header and README. Use this when the name needs to be visible.              |
| Sparrow              | [Outlined](../apps/web/public/brand/werkli-mark-on-light.svg)           | [Cream](../apps/web/public/brand/werkli-mark-on-dark.svg)               | Compact spaces where the name already appears nearby.                                                 |
| Wordmark             | [Pine lettering](../apps/web/public/brand/werkli-wordmark-on-light.svg) | [Cream lettering](../apps/web/public/brand/werkli-wordmark-on-dark.svg) | Text-only layouts or artwork that already includes the sparrow.                                       |
| Mascot               | [Outlined](../apps/web/public/brand/werkli-mascot-on-light.svg)         | [Cream](../apps/web/public/brand/werkli-mascot-on-dark.svg)             | The perched bird welcomes people to an empty workspace list. Use it for onboarding and illustrations. |
| Single-color logo    | [Black](../apps/web/public/brand/werkli-black.svg)                      | [White](../apps/web/public/brand/werkli-white.svg)                      | Single-ink printing and monochrome backgrounds.                                                       |
| Single-color sparrow | [Black](../apps/web/public/brand/werkli-mark-black.svg)                 | [White](../apps/web/public/brand/werkli-mark-white.svg)                 | Stamps and other small single-ink applications.                                                       |

![Werkli app icon](../apps/web/public/brand/werkli-icon.svg)

Use the [app icon](../apps/web/public/brand/werkli-icon.svg) when the background is unknown. The pine square keeps the cream bird visible. Export it at [64 pixels](../apps/web/public/brand/werkli-icon-64.png) for email and [180 pixels](../apps/web/public/brand/werkli-icon-180.png) for the Apple touch icon.

Use the [favicon](../apps/web/public/brand/werkli-favicon.svg) for browser tabs. The larger eye and single-color wing stay legible at 16 pixels. When the favicon changes, regenerate [favicon.ico](../apps/web/public/favicon.ico) with 16, 24, 32 and 48 pixel images.

## Color and accessibility

The sparrow uses pine `#0B463D`, cream `#FFF1CF`, mint `#ACEEB7`, green `#58D3A1`, orange `#FA9951` and gold `#FFB940`. The light logo uses `#103C36` for the lettering and `#E76D2D` for the feather above the i.

The default app theme uses pine for actions and focus rings in light mode and green in dark mode. Choose the logo for the background behind the image. In the app, follow the active account theme. Give the logo the accessible name "Werkli". Use an empty alt attribute for decorative illustrations or an icon beside the visible name.

On the [error pages](../apps/web/src/components/error-page.tsx), the sparrow [chases a runaway page](../apps/web/public/brand/werkli-404.webp) for 404 and [unplugs the server](../apps/web/public/brand/werkli-500.webp) for 500. Each animation plays once. For reduced motion, use the final pose from the editable [404](../apps/web/public/brand/werkli-404.svg) and [500](../apps/web/public/brand/werkli-500.svg) illustrations.

Edit the [animation source](../scripts/werkli-error-art.py) to change the chase in `getaway` or the tumble in `unplug`. Both functions take time in seconds. Run `python3 scripts/werkli-error-art.py` from the repository root to regenerate both WebPs and their final SVG poses. The script needs Pycairo, PyGObject with librsvg 2.0 and Pillow with animated WebP support.

## Architecture diagram

Edit the [overview SVG](werkli-overview.svg) with Liberation Sans and Liberation Serif installed. Export the full page at 2400 by 1560 pixels to update the [PNG in the README](werkli-overview.png).

## Existing installations

Werkli uses `WERKLI_` environment variables, `@werkli/` packages, the `werkli-acp` command, `ghcr.io/razzeee/werkli-*` images and `X-Werkli-` headers. For an existing Concord installation, follow the [one-time upgrade](reference-recovery.md#concord-cutover). Existing theme files still import.

New branches use `werkli/`. Keep existing `concord/` branches in place for open reviews and retries. If your Git host has rules for `concord/*`, apply the same rules to `werkli/*`.

New context documents use `werkli_version`. Editing an existing document preserves `concord_version`. Browser checks prefer `werkli-draft-preview.json` and skill adoption uses `.werkli/skill-adoptions.json`. Werkli reads the corresponding Concord file when the new file is absent.

Session exports use `werkli-session-archive-v1`. New Workbench reports use `application/vnd.werkli.report+json`. Existing reports still open.
