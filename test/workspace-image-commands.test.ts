import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ImageSubmissionError } from "../electron/providers/errors";
import { WorkspaceCommands } from "../electron/application/workspace-commands";
import type { WorkspaceApi } from "../electron/application/workbench-api";
import { workspaceFixture } from "./helpers/workspace-fixture";
describe("typed workspace image tasks", () => {
  it("generates with user-owned provider and stores results outside the renderer", async () => {
    const f = workspaceFixture();
    const task = await f.commands.call("generate_image", { boardId: "board", prompt: "test" }) as { generationId: string; status: string };
    expect(task.status).toBe("running");
    await vi.waitFor(() => expect(f.mocks.appendBoardNodes).toHaveBeenCalledOnce());
    await vi.waitFor(async () => {
      expect(await f.commands.call("get_generation_status", { generationId: task.generationId })).toMatchObject({ status: "succeeded" });
    });
    expect(f.mocks.generateImage).toHaveBeenCalledWith(expect.objectContaining({ providerId: "custom", n: 1, background: "auto" }));
    expect(f.flush).toHaveBeenCalledTimes(2);
  });
  it.each([
    { tool: "generate_image", outcome: "rejected" as const, expected: "succeeded", attempts: ["first", "second"] },
    { tool: "generate_image", outcome: "unknown" as const, expected: "unknown", attempts: ["first"] },
    { tool: "edit_image", outcome: "rejected" as const, expected: "succeeded", attempts: ["first", "second"] },
    { tool: "edit_image", outcome: "unknown" as const, expected: "unknown", attempts: ["first"] }
  ])("handles $tool with $outcome status using one logical task", async ({ tool, outcome, expected, attempts }) => {
    const f = workspaceFixture();
    f.mocks.getSettings.mockResolvedValue({
      activeProviderId: "second",
      providers: ["first", "second"].map(id => ({ id, name: id, type: "openai-compatible", model: "same-model", supportsReferenceImages: true })),
      providerKeyStatus: { first: true, second: true },
      imageRouting: { defaultModel: "configured-model", models: [{ name: "configured-model", channels:
        ["first", "second"].map(providerId => ({ providerId, model: "same-model" })) }] }
    });
    f.mocks.generateImage.mockRejectedValueOnce(new ImageSubmissionError(outcome, "TEST_FAILURE", "test failure"));
    const task = await f.commands.call(tool, { boardId: "board", prompt: "test", useImageRouting: true,
      ...(tool === "edit_image" ? { sourcePath: "/managed/source.png" } : {})
    }) as { generationId: string };
    await vi.waitFor(async () => {
      const status = await f.commands.call("get_generation_status", { generationId: task.generationId });
      expect(status).toMatchObject({ status: expected });
      if (expected === "succeeded") expect(status).toMatchObject({ warnings: expect.arrayContaining([expect.stringContaining("second")]) });
    });
    expect(f.mocks.generateImage.mock.calls.map(([request]) => (request as { providerId: string }).providerId)).toEqual(attempts);
    expect(f.mocks.appendBoardNodes).toHaveBeenCalledTimes(expected === "succeeded" ? 1 : 0);
  });

  it.each(["", "   "])("generates without a template for blank template ID %j", async (templateId) => {
    const f = workspaceFixture();
    f.mocks.getTemplate.mockRejectedValue(new Error("模板不存在。"));
    const task = await f.commands.call("generate_image", { boardId: "board", prompt: "test", templateId }) as { generationId: string };
    expect(f.mocks.getTemplate).not.toHaveBeenCalled();
    await vi.waitFor(async () => expect(await f.commands.call("get_generation_status", { generationId: task.generationId }))
      .toMatchObject({ status: "succeeded" }));
    expect(f.mocks.generateImage).toHaveBeenCalledWith(expect.objectContaining({ prompt: "test", sceneId: undefined }));
  });

  it("reports a missing template when an explicit ID is supplied", async () => {
    const f = workspaceFixture();
    f.mocks.getTemplate.mockRejectedValue(new Error("模板不存在。"));
    await expect(f.commands.call("generate_image", { boardId: "board", prompt: "test", templateId: "custom:missing" }))
      .rejects.toThrow("模板不存在。");
    expect(f.mocks.getTemplate).toHaveBeenCalledWith("custom:missing");
    expect(f.mocks.generateImage).not.toHaveBeenCalled();
  });

  it.each(["generate_image", "edit_image"])("preserves transparent PNG parameters for %s", async (name) => {
    const f = workspaceFixture();
    const task = await f.commands.call(name, { boardId: "board", sourcePath: "/managed/source.png",
      prompt: "Isolate the subject", model: "gpt-image-2.5-flare", background: "transparent" }) as { generationId: string };
    await vi.waitFor(async () => expect(await f.commands.call("get_generation_status", { generationId: task.generationId }))
      .toMatchObject({ status: "succeeded" }));
    expect(f.mocks.generateImage).toHaveBeenCalledWith(expect.objectContaining({
      workflowMode: name === "edit_image" ? "edit" : "generate",
      model: "gpt-image-2.5-flare", background: "transparent", outputFormat: "png"
    }));
  });

  it("uses the configured default for raw generation calls and persists the images there", async () => {
    const f = workspaceFixture();
    f.mocks.getSettings.mockResolvedValue({ cliDefaultBoardId: "configured", activeProviderId: "custom", providers: [{ id: "custom", type: "openai-compatible", model: "fixture" }] });
    const task = await f.commands.call("generate_image", { prompt: "default" });
    expect(task).toMatchObject({ boardId: "configured" });
    await vi.waitFor(() => expect(f.mocks.appendBoardNodes).toHaveBeenCalledWith("configured", expect.arrayContaining([expect.objectContaining({ imagePath: "/managed/result.png" })])));
    const explicit = await f.commands.call("generate_image", { boardId: "override", prompt: "explicit" });
    expect(explicit).toMatchObject({ boardId: "override" });
    await vi.waitFor(() => expect(f.mocks.appendBoardNodes).toHaveBeenCalledWith("override", expect.any(Array)));
  });
  it("rejects a deleted default before any provider request but allows an explicit target", async () => {
    const f = workspaceFixture();
    f.mocks.getSettings.mockResolvedValue({ cliDefaultBoardId: "deleted" });
    f.mocks.getBoard.mockImplementation(async (id) => id === "deleted" ? null : { id, nodes: [] });
    await expect(f.commands.call("generate_image", { prompt: "test" })).rejects.toThrow("CLI 默认画板");
    expect(f.mocks.generateImage).not.toHaveBeenCalled();
    expect(await f.commands.call("resolve_generation_board", { boardId: "valid" })).toEqual({ boardId: "valid" });
  });
  it("reuses CLI 创作 when unset and creates only one board for concurrent first use", async () => {
    const f = workspaceFixture();
    f.mocks.listBoards.mockResolvedValue([{ id: "existing", name: "CLI 创作" }]);
    expect(await f.commands.call("resolve_generation_board", {})).toEqual({ boardId: "existing" });
    expect(f.mocks.createBoard).not.toHaveBeenCalled();
    f.mocks.listBoards.mockResolvedValue([]);
    f.mocks.createBoard.mockResolvedValue({ id: "new", name: "CLI 创作" });
    const results = await Promise.all([f.commands.call("resolve_generation_board", {}), f.commands.call("resolve_generation_board", {})]);
    expect(results).toEqual([{ boardId: "new" }, { boardId: "new" }]);
    expect(f.mocks.createBoard).toHaveBeenCalledOnce();
    expect(f.emit).toHaveBeenCalledWith({ type: "board-created", boardId: "new", name: "CLI 创作" });
  });
  it("rejects obsolete official provider before submitting", async () => {
    const f = workspaceFixture();
    f.mocks.getSettings.mockResolvedValue({ activeProviderId: "official", providers: [{ id: "official", type: "official" }] });
    await expect(f.commands.call("generate_image", { boardId: "board", prompt: "test" })).rejects.toThrow("自有");
    expect(f.mocks.generateImage).not.toHaveBeenCalled();
  });
  it("validates an edit target and appends versions to the captured node", async () => {
    const f = workspaceFixture();
    await expect(f.commands.call("edit_image", { boardId: "board", sourcePath: "/other.png", prompt: "test" })).rejects.toThrow("编辑目标");
    const task = await f.commands.call("edit_image", { boardId: "board", sourcePath: "/managed/source.png", prompt: "test" }) as { generationId: string };
    await vi.waitFor(() => expect(f.mocks.appendBoardNodes).toHaveBeenCalledWith("board", expect.arrayContaining([expect.objectContaining({source:"generated"})])));
    expect(f.mocks.appendBoardNodeVersions).not.toHaveBeenCalled();
    await vi.waitFor(async () => expect(await f.commands.call("get_generation_status", { generationId: task.generationId })).toMatchObject({ status: "succeeded" }));
  });
  it("keeps an unconfirmed provider result unknown rather than reporting failure or success", async () => {
    const f = workspaceFixture();
    f.mocks.generateImage.mockRejectedValue(new Error("provider unavailable"));
    const task = await f.commands.call("generate_image", { boardId: "board", prompt: "test" }) as { generationId: string };
    await vi.waitFor(async () => expect(await f.commands.call("get_generation_status", { generationId: task.generationId })).toMatchObject({ status: "unknown", error: "provider unavailable" }));
  });
  it("loads completed operation metadata after constructing a new runtime", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "tuda-mcp-task-"));
    try {
      const f = workspaceFixture();
      const api = f.mocks as unknown as WorkspaceApi;
      const commands = new WorkspaceCommands({ api, emit: f.emit, flush: f.flush, taskDirectory: directory });
      const task = await commands.call("generate_image", { boardId: "board", prompt: "test" }) as { generationId: string };
      await vi.waitFor(async () => expect(await commands.call("get_generation_status", { generationId: task.generationId })).toMatchObject({ status: "succeeded" }));
      const resumed = new WorkspaceCommands({ api, emit: f.emit, flush: f.flush, taskDirectory: directory });
      await vi.waitFor(async () => expect(await resumed.call("get_generation_status", { generationId: task.generationId })).toMatchObject({ status: "succeeded", previewImageDataUrls: ["data:image/png;base64,AA=="] }));
    } finally { await rm(directory, { recursive: true, force: true }); }
  });
  it("deduplicates concurrent image submissions and rejects changed parameters", async () => {
    const f = workspaceFixture();
    const args = { boardId: "board", prompt: "test", requestId: "stable-request" };
    const [first, second] = await Promise.all([f.commands.call("generate_image", args), f.commands.call("generate_image", args)]);
    expect(first).toMatchObject({ generationId: "stable-request" });
    expect(second).toMatchObject({ generationId: "stable-request" });
    await vi.waitFor(() => expect(f.mocks.generateImage).toHaveBeenCalledOnce());
    await expect(f.commands.call("generate_image", { ...args, prompt: "changed" })).rejects.toThrow("不同参数");
    expect(f.mocks.generateImage).toHaveBeenCalledOnce();
  });
  it("returns a provider projection without secrets or raw settings", async () => {
    const f = workspaceFixture();
    f.mocks.getSettings.mockResolvedValue({ activeProviderId: "custom", providers: [{ id: "custom", name: "My service", type: "openai-compatible", model: "fixture", apiKey: "secret" }], providerKeyStatus: { custom: true }, encryptedApiKeys: { custom: "encrypted" } });
    const response = await f.commands.call("list_providers", { kind: "image" });
    expect(response).toEqual([expect.objectContaining({ id: "custom", isDefault: true, authConfigured: true })]);
    expect(JSON.stringify(response)).not.toContain("secret");
    expect(JSON.stringify(response)).not.toContain("encrypted");
  });

});
