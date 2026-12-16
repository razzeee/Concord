// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import { QuestionComposer } from "./question-composer";

afterEach(cleanup);

test("number shortcuts leave typed answers and hidden questions alone", async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <QuestionComposer
        workspaceId="workspace"
        threadId="thread"
        pending={{
          taskId: "scope",
          createdAt: "2026-01-01T00:00:00Z",
          questions: [
            {
              id: "views",
              header: "Views",
              question: "Which views should we check?",
              options: [{ label: "Desktop" }, { label: "Mobile" }],
              multiSelect: true,
              allowCustomAnswer: true,
            },
          ],
        }}
        canDelegate={false}
        attached={false}
        refresh={vi.fn()}
        stop={vi.fn()}
        modelPicker={null}
        queuedInputs={0}
      >
        <textarea aria-label="Message" />
      </QuestionComposer>
    </QueryClientProvider>,
  );
  const desktop = () => screen.getByRole("checkbox", { name: /Desktop/ });
  const mobile = () => screen.getByRole("checkbox", { name: /Mobile/ });
  fireEvent.keyDown(document.body, { key: "1", isComposing: true });
  expect(desktop()).not.toBeChecked();
  const dialog = document.createElement("dialog");
  document.body.append(dialog);
  dialog.open = true;
  await user.keyboard("1");
  dialog.remove();
  expect(desktop()).not.toBeChecked();
  await user.keyboard("1");
  expect(desktop()).toBeChecked();
  const custom = () => screen.getByRole("textbox", { name: "Custom answer" });
  await user.type(custom(), "12");
  expect(custom()).toHaveValue("12");
  expect(desktop()).toBeChecked();
  expect(mobile()).not.toBeChecked();
  await user.click(screen.getByRole("button", { name: "Hide question" }));
  await user.keyboard("2");
  await user.click(screen.getByRole("button", { name: "Show question" }));
  expect(mobile()).not.toBeChecked();
  expect(custom()).toHaveValue("12");
  await user.keyboard("2");
  expect(mobile()).toBeChecked();
  await user.click(mobile());
  expect(mobile()).not.toBeChecked();
});
