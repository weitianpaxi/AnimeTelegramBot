import type {
  Env,
  McpJsonRpcResponse,
  McpToolContext,
} from "../types";
import { timingSafeEqual } from "../utils/security";
import { getMcpPrompt, MCP_PROMPTS } from "./prompts";
import { callMcpTool, listMcpTools } from "./registry";
import { MCP_RESOURCES, readMcpResource } from "./resources";

const LATEST_PROTOCOL_VERSION = "2025-03-26";
const LEGACY_PROTOCOL_VERSION = "2024-11-05";

const SERVER_INSTRUCTIONS =
  "115 Anime curation and auto-tracking MCP server. Read profile_get before recommending, verify releases with anime_search_resources, and always dry-run library_delete_anime before confirm: true.";

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, X-MCP-Token, MCP-Protocol-Version, Mcp-Session-Id",
  "MCP-Protocol-Version": LATEST_PROTOCOL_VERSION,
};

function buildHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers(CORS_HEADERS);
  headers.set("Cache-Control", "no-store");
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      headers.set(k, v);
    }
  }
  return headers;
}

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: buildHeaders({
      "Content-Type": "application/json; charset=utf-8",
      ...extraHeaders,
    }),
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractValidId(value: unknown): string | number | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown
): McpJsonRpcResponse {
  const error: McpJsonRpcResponse["error"] = { code, message };
  if (data !== undefined) {
    error.data = data;
  }
  return {
    jsonrpc: "2.0",
    id,
    error,
  };
}

function rpcResult(id: string | number | null, result: unknown): McpJsonRpcResponse {
  return {
    jsonrpc: "2.0",
    id,
    result,
  };
}

/**
 * Checks whether the Worker has a real MCP_AUTH_TOKEN configured (fail-closed).
 */
export function isMcpConfigured(env: Env): boolean {
  return (
    typeof env.MCP_AUTH_TOKEN === "string" &&
    env.MCP_AUTH_TOKEN.trim().length > 0 &&
    env.MCP_AUTH_TOKEN.trim() !== "YOUR_MCP_AUTH_TOKEN"
  );
}

/**
 * Extracts MCP token strictly from request headers (never URL query parameters).
 */
function extractMcpToken(request: Request): string {
  const authHeader = request.headers.get("Authorization") || "";
  const bearerMatch = authHeader.match(/^Bearer\s+(.+)$/i);
  if (bearerMatch) {
    return bearerMatch[1].trim();
  }
  const customHeader = request.headers.get("X-MCP-Token");
  if (customHeader) {
    return customHeader.trim();
  }
  return "";
}

async function dispatchJsonRpcMessage(
  rawMessage: unknown,
  ctx: McpToolContext
): Promise<McpJsonRpcResponse | null> {
  if (!isPlainObject(rawMessage)) {
    return rpcError(null, -32600, "Invalid Request");
  }

  const hasId = Object.prototype.hasOwnProperty.call(rawMessage, "id") && rawMessage.id !== undefined;
  const id = extractValidId(rawMessage.id);

  if (
    rawMessage.jsonrpc !== "2.0" ||
    typeof rawMessage.method !== "string" ||
    rawMessage.method.length === 0
  ) {
    return rpcError(id, -32600, "Invalid Request");
  }

  // Notifications carry no `id` and MUST NOT produce a JSON-RPC response object.
  if (!hasId) {
    return null;
  }

  const method = rawMessage.method;
  const rawParams = rawMessage.params;
  if (rawParams !== undefined && !isPlainObject(rawParams)) {
    return rpcError(id, -32602, "Invalid params: expected object");
  }
  const params: Record<string, unknown> = rawParams ?? {};

  try {
    switch (method) {
      case "initialize": {
        const requestedVersion =
          typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
        const protocolVersion =
          requestedVersion === LEGACY_PROTOCOL_VERSION
            ? LEGACY_PROTOCOL_VERSION
            : LATEST_PROTOCOL_VERSION;

        return rpcResult(id, {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo: {
            name: "anime-115-mcp",
            version: "2.0.0",
          },
          instructions: SERVER_INSTRUCTIONS,
        });
      }

      case "ping": {
        return rpcResult(id, {});
      }

      case "tools/list": {
        return rpcResult(id, { tools: listMcpTools() });
      }

      case "tools/call": {
        const toolName =
          typeof params.name === "string" ? params.name.trim() : "";
        if (!toolName) {
          return rpcError(id, -32602, "Invalid params: tool name must be a non-empty string");
        }
        if (params.arguments !== undefined && !isPlainObject(params.arguments)) {
          return rpcError(id, -32602, "Invalid params: arguments must be an object");
        }
        const toolArgs = (params.arguments as Record<string, unknown> | undefined) ?? {};

        try {
          const execution = await callMcpTool(toolName, toolArgs, ctx);
          if (!execution.found || !execution.result) {
            return rpcError(id, -32602, `Unknown tool: ${toolName}`);
          }

          const data = execution.result.data;
          const resultPayload: Record<string, unknown> = {
            content: [
              {
                type: "text",
                text: JSON.stringify(data ?? null, null, 2),
              },
            ],
            structuredContent: isPlainObject(data) ? data : { result: data ?? null },
          };
          if (execution.result.isError) {
            resultPayload.isError = true;
          }
          return rpcResult(id, resultPayload);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return rpcResult(id, {
            content: [{ type: "text", text: JSON.stringify({ error: message }) }],
            isError: true,
          });
        }
      }

      case "resources/list": {
        return rpcResult(id, { resources: MCP_RESOURCES });
      }

      case "resources/read": {
        const uri = typeof params.uri === "string" ? params.uri.trim() : "";
        if (!uri) {
          return rpcError(id, -32602, "Invalid params: resource uri must be a non-empty string");
        }
        const item = await readMcpResource(uri, ctx);
        if (!item) {
          return rpcError(id, -32602, `Unknown resource: ${uri}`);
        }
        return rpcResult(id, { contents: [item] });
      }

      case "prompts/list": {
        return rpcResult(id, { prompts: MCP_PROMPTS });
      }

      case "prompts/get": {
        const promptName =
          typeof params.name === "string" ? params.name.trim() : "";
        if (!promptName) {
          return rpcError(id, -32602, "Invalid params: prompt name must be a non-empty string");
        }
        if (params.arguments !== undefined && !isPlainObject(params.arguments)) {
          return rpcError(id, -32602, "Invalid params: arguments must be an object");
        }
        const stringArgs: Record<string, string> = {};
        if (isPlainObject(params.arguments)) {
          for (const [key, value] of Object.entries(params.arguments)) {
            if (typeof value === "string") {
              stringArgs[key] = value;
            } else if (value !== null && value !== undefined) {
              stringArgs[key] = String(value);
            }
          }
        }
        const prompt = getMcpPrompt(promptName, stringArgs);
        if (!prompt) {
          return rpcError(id, -32602, `Unknown prompt: ${promptName}`);
        }
        return rpcResult(id, prompt);
      }

      default:
        return rpcError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return rpcError(id, -32603, `Internal error: ${message}`);
  }
}

/**
 * Handles stateless MCP 2025-03-26 Streamable HTTP requests on `/mcp`.
 */
export async function handleMcpRequest(
  request: Request,
  env: Env,
  detectedHost: string
): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: buildHeaders(),
    });
  }

  // Fail-closed auth gate for all non-OPTIONS methods.
  if (!isMcpConfigured(env)) {
    return jsonResponse(
      { error: "MCP endpoint is disabled: MCP_AUTH_TOKEN secret is not configured." },
      503
    );
  }

  const providedToken = extractMcpToken(request);
  const authorized = await timingSafeEqual(providedToken, env.MCP_AUTH_TOKEN!.trim());
  if (!authorized) {
    return jsonResponse({ error: "Unauthorized" }, 401, {
      "WWW-Authenticate": 'Bearer realm="anime-mcp"',
    });
  }

  if (request.method === "DELETE") {
    return new Response(null, {
      status: 204,
      headers: buildHeaders(),
    });
  }

  if (request.method !== "POST") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: buildHeaders({
        Allow: "POST, DELETE, OPTIONS",
      }),
    });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(rpcError(null, -32700, "Parse error"), 400);
  }

  let isBatch = false;
  let messages: unknown[];
  if (Array.isArray(body)) {
    if (body.length === 0) {
      return jsonResponse(rpcError(null, -32600, "Invalid Request"), 400);
    }
    isBatch = true;
    messages = body;
  } else {
    messages = [body];
  }

  const ctx: McpToolContext = { env, detectedHost };
  const responses: McpJsonRpcResponse[] = [];

  for (const msg of messages) {
    const res = await dispatchJsonRpcMessage(msg, ctx);
    if (res !== null) {
      responses.push(res);
    }
  }

  if (responses.length === 0) {
    return new Response(null, {
      status: 202,
      headers: buildHeaders(),
    });
  }

  return jsonResponse(isBatch ? responses : responses[0], 200);
}
