import type {
  McpRegisteredTool,
  McpToolContext,
  McpToolDefinition,
  McpToolExecutionResult,
} from "../types";
import { getDiscoveryTools } from "./tools/discovery";
import { getDriveTools } from "./tools/drive";
import { getProfileTools } from "./tools/profile";
import { getSubscriptionTools } from "./tools/subscriptions";
import { validateToolArguments } from "./validator";

let cachedTools: McpRegisteredTool[] | null = null;
let cachedToolMap: Map<string, McpRegisteredTool> | null = null;

function ensureRegistry(): {
  tools: McpRegisteredTool[];
  toolMap: Map<string, McpRegisteredTool>;
} {
  if (!cachedTools || !cachedToolMap) {
    cachedTools = [
      ...getDiscoveryTools(),
      ...getProfileTools(),
      ...getSubscriptionTools(),
      ...getDriveTools(),
    ];
    cachedToolMap = new Map<string, McpRegisteredTool>();
    for (const tool of cachedTools) {
      cachedToolMap.set(tool.definition.name, tool);
    }
  }
  return { tools: cachedTools, toolMap: cachedToolMap };
}

export function listMcpTools(): McpToolDefinition[] {
  return ensureRegistry().tools.map((tool) => tool.definition);
}

export async function callMcpTool(
  name: string,
  args: Record<string, unknown>,
  ctx: McpToolContext
): Promise<{ found: boolean; result?: McpToolExecutionResult }> {
  const tool = ensureRegistry().toolMap.get(name);
  if (!tool) {
    return { found: false };
  }
  const validation = validateToolArguments(tool.definition.inputSchema, args);
  if (!validation.valid) {
    return {
      found: true,
      result: {
        isError: true,
        data: {
          error: "INVALID_ARGUMENT",
          message: `参数校验失败 (${name}): ${validation.errors.join("; ")}`,
          details: validation.errors,
        },
      },
    };
  }
  const result = await tool.handler(args, ctx);
  return { found: true, result };
}
