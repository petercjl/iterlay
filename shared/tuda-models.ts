import type { TextProviderConfig } from "./types.js";

export function defaultTudaTextProvider(providers: readonly TextProviderConfig[], selected?: string, defaultModel?: string): string {
  return providers.find((provider) => provider.id === selected)?.id
    ?? providers.find((provider) => /deepseek/i.test(provider.model) && /dashscope/i.test(`${provider.id} ${provider.name} ${provider.baseUrl}`))?.id
    ?? providers.find((provider) => provider.model === defaultModel || provider.id.endsWith(`/${defaultModel}`))?.id
    ?? providers[0]?.id ?? "";
}
