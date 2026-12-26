import { createMcpRoute } from "@/lib/mcp/route";

// De MCP-server voor de Claude-connector. Openbaar voor de proxy (een redirect naar
// /login zou een MCP-client breken); de route controleert het token zelf.
const handler = createMcpRoute();

export { handler as DELETE, handler as GET, handler as POST };

export const maxDuration = 30;
