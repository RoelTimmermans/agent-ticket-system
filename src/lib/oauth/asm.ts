import { NextResponse, type NextRequest } from "next/server";
import { publicOrigin, resourceMetadataUrl } from "./config";

/**
 * /.well-known/oauth-authorization-server (RFC 8414) op deze host: bewust een 404.
 *
 * Deze app is geen autorisatieserver; dat is Supabase Auth (`<supabase>/auth/v1`), en
 * het Protected Resource Metadata-document (RFC 9728) wijst daarheen. Sommige MCP-clients
 * proberen eerst dit pad op de host van de MCP-server (het oudere schema waarin de
 * MCP-server zelf de autorisatieserver was). Voorheen stuurde de proxy dat met een 307
 * naar /login: een HTML-pagina die een client als kapotte metadata leest. Een 404 is het
 * signaal dat de MCP-specificatie verwacht om door te gaan naar de juiste weg. Eigen
 * metadata hier serveren kan niet: de issuer moet dan deze host zijn, en dat is hij niet.
 */
export function GET(request: NextRequest) {
  const origin = publicOrigin(request.headers, request.url);
  return NextResponse.json(
    {
      error: "not_found",
      error_description: "This host is not an OAuth authorization server; see the protected resource metadata.",
      resource_metadata: resourceMetadataUrl(origin),
    },
    {
      status: 404,
      headers: {
        "Cache-Control": "public, max-age=300",
        "Access-Control-Allow-Origin": "*",
      },
    },
  );
}
