export const MCP_SERVER_NAME = 'twiggy-genie-mcp';
export const MCP_SERVER_VERSION = '1.0.0';
export const MCP_DEFAULT_PATH = '/mcp';

export const MCP_REQUIRED_TOOL_NAMES = [
  'search_restaurants',
  'get_menu',
  'add_to_cart',
  'view_cart',
  'preview_order',
  'place_order',
  'track_order',
  'cancel_order',
] as const;

export type McpToolName = (typeof MCP_REQUIRED_TOOL_NAMES)[number];

export function resolveMcpPath(): string {
  const raw = process.env.MCP_SERVER_PATH?.trim();
  if (!raw) {
    return MCP_DEFAULT_PATH;
  }
  return raw.startsWith('/') ? raw : `/${raw}`;
}
