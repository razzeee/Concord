import { expect, type Locator } from "@playwright/test";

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
      () =>
        locator.evaluate(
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
            const luminance = () => {
              const channels = [...context.getImageData(0, 0, 1, 1).data]
                .slice(0, 3)
                .map((channel) => {
                  const value = channel / 255;
                  return value <= 0.04045
                    ? value / 12.92
                    : ((value + 0.055) / 1.055) ** 2.4;
                });
              return (
                channels[0]! * 0.2126 +
                channels[1]! * 0.7152 +
                channels[2]! * 0.0722
              );
            };
            const background = luminance();
            const color = getComputedStyle(element).getPropertyValue(property);
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
            const foreground = luminance();
            return (
              (Math.max(foreground, background) + 0.05) /
              (Math.min(foreground, background) + 0.05)
            );
          },
          { property, backgroundElement },
        ),
      { message: `${locator} ${property} contrast` },
    )
    .toBeGreaterThanOrEqual(minimum)
    .finally(() => backgroundElement?.dispose());
}
