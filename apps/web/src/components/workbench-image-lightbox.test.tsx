// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test } from "vitest";
import { WorkbenchImageLightbox } from "./workbench-image-lightbox";

afterEach(cleanup);

function Gallery() {
  const [index, setIndex] = useState<number | null>(0);
  return (
    <WorkbenchImageLightbox
      images={[
        { src: "/first.png", alt: "First capture" },
        { src: "/middle.png", alt: "Middle capture" },
        { src: "/last.png", alt: "Last capture" },
      ]}
      index={index}
      onIndexChange={setIndex}
      onClose={() => setIndex(null)}
    />
  );
}

test("Workbench image navigation wraps across buttons and arrow keys", async () => {
  render(<Gallery />);
  const image = await screen.findByAltText("First capture");
  fireEvent.click(screen.getByLabelText("Previous image"));
  expect(image).toHaveAccessibleName("Last capture");
  fireEvent.keyDown(window, { key: "ArrowRight" });
  expect(image).toHaveAccessibleName("First capture");
  fireEvent.keyDown(window, { key: "ArrowLeft" });
  expect(image).toHaveAccessibleName("Last capture");
  fireEvent.click(screen.getByLabelText("Next image"));
  expect(image).toHaveAccessibleName("First capture");
});
