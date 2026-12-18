#!/bin/bash
# Usage : scripts/mcp-call.sh outil '{"arg":1}'  — appelle un outil MCP du serveur local
cd "$(dirname "$0")/.."
TOKEN=$(python3 -c "import json;print(json.load(open('${GOGOAI_DATA:-data}/mcp.json'))['mcpServers']['goban']['headers']['Authorization'])")
curl -s -H "Authorization: $TOKEN" -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  localhost:${GOGOAI_PORT:-8787}/mcp -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":${2:-{\}}}}" \
  | python3 -c "import json,sys;d=json.load(sys.stdin);r=d.get('result') or d;print(('[ERREUR] ' if r.get('isError') else '')+'\n'.join(c.get('text','') for c in r.get('content',[])) if 'content' in r else d)"
