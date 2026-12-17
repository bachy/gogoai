// Serveur MCP intégré au serveur Node (transport HTTP « streamable », sans état).
import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { ToolDef } from './tools.js';

export function makeMcpHandler(getTools: () => ToolDef[], onCall?: (name: string, args: unknown, result: string, ms: number) => void) {
  return async (req: IncomingMessage, res: ServerResponse, body: unknown) => {
    const server = new McpServer({ name: 'goban', version: '1.0.0' });
    for (const t of getTools()) {
      server.registerTool(t.name, { description: t.description, inputSchema: t.shape }, async (args: any) => {
        const t0 = Date.now();
        try {
          const text = await t.run(args ?? {});
          onCall?.(t.name, args, text, Date.now() - t0);
          return { content: [{ type: 'text' as const, text }] };
        } catch (e: any) {
          const text = `erreur : ${e?.message ?? e}`;
          onCall?.(t.name, args, text, Date.now() - t0);
          return { content: [{ type: 'text' as const, text }], isError: true };
        }
      });
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req as any, res, body);
  };
}
