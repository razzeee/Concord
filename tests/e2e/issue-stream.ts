import type { Page } from "@playwright/test";

export async function issueStream(page: Page, suffix: string) {
  await page.addInitScript((suffix) => {
    window.EventSource = class extends EventSource {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        if (String(url).endsWith(suffix)) {
          super.close();
          window.addEventListener("issue-stream", this.receive);
        }
      }

      receive = (event: Event) => {
        this.dispatchEvent(
          new MessageEvent((event as CustomEvent<string>).detail, {
            data: "{}",
          }),
        );
      };

      close() {
        window.removeEventListener("issue-stream", this.receive);
        super.close();
      }
    };
  }, suffix);
  return (type: string) =>
    page.evaluate((detail) => {
      window.dispatchEvent(new CustomEvent("issue-stream", { detail }));
    }, type);
}
