import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it } from "vitest";
import { GET as rootGet } from "@/app/.well-known/oauth-protected-resource/route";
import { GET as mcpGet } from "@/app/.well-known/oauth-protected-resource/mcp/route";
import { GET as asRootGet } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as asMcpGet } from "@/app/.well-known/oauth-authorization-server/mcp/route";

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://exampleref.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
});

describe("/.well-known/oauth-protected-resource", () => {
  for (const [name, get] of [["root", rootGet], ["/mcp", mcpGet]] as const) {
    it(`${name}: geeft RFC 9728-metadata met de MCP-URL van de host zelf`, async () => {
      const request = new NextRequest("http://127.0.0.1:3000/.well-known/oauth-protected-resource", {
        headers: { "x-forwarded-host": "tracker.example.com", "x-forwarded-proto": "https" },
      });
      const response = get(request);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/application\/json/);
      expect(await response.json()).toEqual({
        resource: "https://tracker.example.com/mcp",
        authorization_servers: ["https://exampleref.supabase.co/auth/v1"],
        bearer_methods_supported: ["header"],
        resource_name: "Tracker",
      });
    });
  }
});

describe("/.well-known/oauth-authorization-server (TKT-777)", () => {
  for (const [name, get] of [["root", asRootGet], ["/mcp", asMcpGet]] as const) {
    it(`${name}: een 404 met JSON, geen redirect, en een wijzer naar de PRM`, async () => {
      const request = new NextRequest("http://127.0.0.1:3000/.well-known/oauth-authorization-server", {
        headers: { "x-forwarded-host": "tracker.example.com", "x-forwarded-proto": "https" },
      });
      const response = get(request);
      expect(response.status).toBe(404);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("content-type")).toMatch(/application\/json/);
      const body = await response.json();
      expect(body).toMatchObject({
        error: "not_found",
        resource_metadata: "https://tracker.example.com/.well-known/oauth-protected-resource/mcp",
      });
      // Geen metadata die deze host als autorisatieserver opgeeft.
      expect(body).not.toHaveProperty("issuer");
      expect(body).not.toHaveProperty("authorization_endpoint");
    });
  }
});
