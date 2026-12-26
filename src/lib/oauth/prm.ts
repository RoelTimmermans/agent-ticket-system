import { NextResponse, type NextRequest } from "next/server";
import { protectedResourceMetadata, publicOrigin } from "./config";

/**
 * Het Protected Resource Metadata-document (RFC 9728). Claude leest dit na een 401 van
 * /mcp om te weten bij welke autorisatieserver het moet aankloppen. Openbaar, zonder
 * geheimen; staat op /.well-known/oauth-protected-resource én op .../mcp.
 */
export function GET(request: NextRequest) {
  const origin = publicOrigin(request.headers, request.url);
  return NextResponse.json(protectedResourceMetadata(origin), {
    headers: {
      "Cache-Control": "public, max-age=300",
      "Access-Control-Allow-Origin": "*",
    },
  });
}
