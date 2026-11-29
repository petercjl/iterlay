import type { ToolDefinition } from "./coding-runtime.js";

/** Tuda owns media routing; Pi executes the tool with the user's selected model. */
export function bindTudaAgentMediaTools(tools: ToolDefinition[]): ToolDefinition[] {
  return tools.map((tool) => {
    if (tool.name === "generate_video") {
      const schema = tool.parameters as { properties?: Record<string, unknown> };
      const properties = { ...schema.properties };
      delete properties.providerId;
      delete properties.firstFramePath;
      delete properties.lastFramePath;
      return {
        ...tool,
        parameters: { ...tool.parameters, properties },
        description: "生成视频并添加到画板。model 使用用户在设置中配置的模型名称，省略时使用默认模型。引用画板图片时优先使用 referenceNodeIds，其他全能参考使用 referenceImagePaths、referenceVideoPaths 和 referenceAudioPaths。仅使用用户指定的参考素材，纯文字生成设置 textOnly=true。提交后通过原任务 ID 查询结果。",
        execute: async (id, raw, signal, update, context) => {
          const args = { ...(raw as Record<string, unknown>) };
          delete args.providerId;
          return tool.execute(id, { ...args, useVideoRouting: true }, signal, update, context);
        }
      } as ToolDefinition;
    }
    if (tool.name !== "generate_image" && tool.name !== "edit_image") return tool;
    const schema = tool.parameters as { properties?: Record<string, unknown>; required?: string[] };
    const properties = { ...schema.properties };
    delete properties.providerId;
    properties.model = {
      type: "string",
      description: "用户明确指定型号时使用完整的 Tuda 模型名称。未指定时省略，使用图片类默认模型。"
    };
    const operation = tool.name === "generate_image"
      ? "按提示词生成图片并添加到目标画板。引用素材时传入 Tuda 托管路径。"
      : "编辑画板上的源图并另存结果，保留原图。处理已认领的修改请求时，须传入 modificationRequestId 和 claimToken，成功后用 finish_modification_request 交付。";
    return {
      ...tool,
      parameters: { ...tool.parameters, properties, required: (schema.required ?? []).filter(key => key !== "model" && key !== "providerId") },
      description: operation + "Tuda 按型号及请求参数选择已配置的渠道。收到 generationId 后用 get_generation_status 查询原任务。",
      execute: async (id, raw, signal, update, context) => {
        const args = { ...(raw as Record<string, unknown>) };
        delete args.providerId;
        return tool.execute(id, { ...args, useImageRouting: true }, signal, update, context);
      }
    } as ToolDefinition;
  });
}
