import {
  activeInstance,
  isInstanceConfigured,
  loadConfig,
  type ExtensionConfig,
  type Instance,
} from "../core/config.js";

/** 当前生效的实例；没有配好的就返回 null（调用方自己决定要不要提示） */
export async function currentInstance(): Promise<{
  config: ExtensionConfig;
  instance: Instance | null;
}> {
  const config = await loadConfig();
  const instance = activeInstance(config);
  return { config, instance: isInstanceConfigured(instance) ? instance : null };
}
