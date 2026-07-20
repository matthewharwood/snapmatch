import { z } from "zod";

export const LiteRtRuntimeOptionsSchema = z
  .strictObject({
    jspi: z.boolean().optional(),
    threads: z.boolean().optional(),
  })
  .refine(({ jspi, threads }) => !(jspi && threads), {
    message: "LiteRT.js cannot load its JSPI and threaded Wasm builds together.",
  });

export type LiteRtRuntimeOptions = z.infer<typeof LiteRtRuntimeOptionsSchema>;

export function buildLiteRtWasmPath(basePath: string): string {
  const normalizedBase = basePath.endsWith("/") ? basePath : `${basePath}/`;
  return `${normalizedBase}litert/wasm/`;
}

export async function loadLiteRtRuntime(options: LiteRtRuntimeOptions = {}) {
  const parsedOptions = import.meta.env.DEV ? LiteRtRuntimeOptionsSchema.parse(options) : options;
  const { getGlobalLiteRtPromise, loadLiteRt } = await import("@litertjs/core");
  const loadOptions = {
    ...(parsedOptions.jspi === undefined ? {} : { jspi: parsedOptions.jspi }),
    ...(parsedOptions.threads === undefined ? {} : { threads: parsedOptions.threads }),
  };

  return (
    getGlobalLiteRtPromise() ??
    loadLiteRt(buildLiteRtWasmPath(import.meta.env.BASE_URL), loadOptions)
  );
}
