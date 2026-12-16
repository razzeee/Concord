import { expect, type Locator } from "@playwright/test";
import { wcagContrast } from "culori";

export async function expectContrast(
  locator: Locator,
  property = "color",
  minimum = 4.5,
  against?: Locator,
) {
  await expect(locator).toBeVisible();
  const backgroundElement = against ? await against.elementHandle() : null;
  await expect
    .poll(
      async () => {
        const { background, foreground } = await locator.evaluate(
          (element, { property, backgroundElement }) => {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 1;
            const context = canvas.getContext("2d", {
              willReadFrequently: true,
            })!;
            const ancestors: Element[] = [];
            for (
              let current: Element | null =
                backgroundElement ??
                (property === "background-color"
                  ? element.parentElement
                  : element);
              current;
              current = current.parentElement
            )
              ancestors.unshift(current);
            context.fillStyle = "white";
            context.fillRect(0, 0, 1, 1);
            for (const ancestor of ancestors) {
              context.fillStyle = getComputedStyle(ancestor).backgroundColor;
              context.fillRect(0, 0, 1, 1);
            }
            const sample = () => {
              const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
              return {
                mode: "rgb" as const,
                r: r! / 255,
                g: g! / 255,
                b: b! / 255,
              };
            };
            const background = sample();
            const color = getComputedStyle(element).getPropertyValue(property);
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            return { background, foreground: sample() };
          },
          { property, backgroundElement },
        );
        return wcagContrast(foreground, background);
      },
      { message: `${locator} ${property} contrast` },
    )
    .toBeGreaterThanOrEqual(minimum)
    .finally(() => backgroundElement?.dispose());
}
