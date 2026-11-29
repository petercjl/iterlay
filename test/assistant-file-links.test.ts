// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AssistantResponse } from "../src/components/assistant/AssistantMessage";

vi.mock("framer-motion", () => ({ useReducedMotion: () => true }));
const showAssistantFileMenu = vi.fn(async (_path: string) => {});
vi.mock("@/lib/image-workbench-api", () => ({ getImageWorkbenchApi: () => ({ showAssistantFileMenu }) }));

it("routes local Markdown targets to the file menu on left and right click and preserves the web link warning", async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(AssistantResponse, { content: [
      "[规划](/Users/example/%E7%94%BB%E6%9D%BF/plan%20draft.html)",
      "[数据](file:///C:/Project/plan.json)",
      "[本地引用][plan]",
      "- [网页](https://example.com/plan.html)",
      "",
      "[plan]: /Users/example/plan.json"
    ].join("\n\n") })));
    const button = (text: string) => [...host.querySelectorAll("button")].find(item => item.textContent === text)!;
    await act(async () => button("规划").click());
    await act(async () => button("规划").dispatchEvent(new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true })));
    await act(async () => button("数据").click());
    await act(async () => button("本地引用").click());
    expect(showAssistantFileMenu.mock.calls).toEqual([
      ["/Users/example/画板/plan draft.html"], ["/Users/example/画板/plan draft.html"],
      ["C:/Project/plan.json"], ["/Users/example/plan.json"]
    ]);
    await act(async () => button("网页").click());
    expect(showAssistantFileMenu).toHaveBeenCalledTimes(4);
    expect(document.body.textContent).toContain("Open external link?");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
