import { beforeEach, describe, expect, it } from "vitest";
import {
  CLAUDE_REDIRECT_URI,
  authorizationServer,
  isRedirectTo,
  isTrustableRedirectUri,
  protectedResourceMetadata,
  publicOrigin,
  resourceMetadataUrl,
} from "@/lib/oauth/config";

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://exampleref.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
});

const CHATGPT = "https://chatgpt.com/connector/oauth/example_chatgpt_id";
const CODEX = "http://127.0.0.1:33418/callback/example_codex_id";

describe("isRedirectTo", () => {
  it("accepteert de callback met code of fout, zoals Supabase hem bouwt", () => {
    for (const expected of [CLAUDE_REDIRECT_URI, CHATGPT, CODEX]) {
      expect(isRedirectTo(`${expected}?code=abc&state=xyz`, expected), expected).toBe(true);
      expect(isRedirectTo(`${expected}?error=access_denied&state=xyz`, expected), expected).toBe(true);
      expect(isRedirectTo(expected, expected), expected).toBe(true);
    }
  });

  it("weigert alles wat er alleen op lijkt", () => {
    for (const raw of [
      "https://claude.ai/api/mcp/auth_callback/extra?code=1",
      "https://claude.ai.evil.example/api/mcp/auth_callback?code=1",
      "https://evil.example/?u=https://claude.ai/api/mcp/auth_callback",
      "http://claude.ai/api/mcp/auth_callback?code=1",
      "https://user:pw@claude.ai/api/mcp/auth_callback?code=1",
      "https://claude.ai/api/mcp/auth_callback#code=1",
      "https://claude.com/api/mcp/auth_callback?code=1",
      "/api/mcp/auth_callback?code=1",
      "javascript:alert(1)",
      "",
      null,
      42,
    ]) {
      expect(isRedirectTo(raw, CLAUDE_REDIRECT_URI), String(raw)).toBe(false);
    }
  });

  it("houdt een ChatGPT- of Codex-callback bij zijn eigen adres", () => {
    expect(isRedirectTo("https://chatgpt.com/connector/oauth/anderId?code=1", CHATGPT)).toBe(false);
    expect(isRedirectTo(`${CHATGPT}?code=1`, CLAUDE_REDIRECT_URI)).toBe(false);
    expect(isRedirectTo("http://127.0.0.1:9999/callback/example_codex_id?code=1", CODEX)).toBe(false);
    expect(isRedirectTo("http://localhost:33418/callback/example_codex_id?code=1", CODEX)).toBe(false);
  });

  it("vertrouwt nooit een verwachte redirect met een vorm die de database weigert", () => {
    expect(isRedirectTo("https://evil.example/cb?code=1", "https://evil.example/cb,https://claude.ai/x")).toBe(false);
    expect(isRedirectTo("http://evil.example/cb?code=1", "http://evil.example/cb")).toBe(false);
  });
});

describe("isTrustableRedirectUri", () => {
  it("laat de vorm door die oauth_trusted_redirects_shape ook toelaat", () => {
    for (const uri of [CLAUDE_REDIRECT_URI, CHATGPT, CODEX, "http://localhost:33418/callback/example_codex_id"]) {
      expect(isTrustableRedirectUri(uri), uri).toBe(true);
    }
  });

  it("weigert een lijst, query, fragment, gebruikersnaam, http buiten de eigen machine of loopback zonder poort", () => {
    for (const uri of [
      `${CLAUDE_REDIRECT_URI},https://evil.example/cb`,
      `${CLAUDE_REDIRECT_URI}?x=1`,
      `${CLAUDE_REDIRECT_URI}#x`,
      "https://user@claude.ai/api/mcp/auth_callback",
      "http://evil.example/callback",
      "http://127.0.0.1/callback",
      "http://127.0.0.2:33418/callback",
      "https://Claude.ai/api/mcp/auth_callback",
      "",
      null,
    ]) {
      expect(isTrustableRedirectUri(uri), String(uri)).toBe(false);
    }
  });
});

describe("publicOrigin", () => {
  it("neemt de origin achter Vercel uit x-forwarded-host en -proto", () => {
    const headers = new Headers({ "x-forwarded-host": "tracker.example.com", "x-forwarded-proto": "https" });
    expect(publicOrigin(headers, "http://localhost:3000/x")).toBe("https://tracker.example.com");
  });

  it("valt terug op de URL van het verzoek bij ontbrekende of rare headers", () => {
    expect(publicOrigin(new Headers(), "http://localhost:3000/x")).toBe("http://localhost:3000");
    const odd = new Headers({ "x-forwarded-host": "evil.example/pad", "x-forwarded-proto": "https" });
    expect(publicOrigin(odd, "http://localhost:3000/x")).toBe("http://localhost:3000");
    const proto = new Headers({ "x-forwarded-host": "a.example", "x-forwarded-proto": "javascript" });
    expect(publicOrigin(proto, "http://localhost:3000/x")).toBe("http://localhost:3000");
  });
});

describe("protectedResourceMetadata", () => {
  it("wijst naar de autorisatieserver van dit project, met de MCP-URL als resource", () => {
    expect(authorizationServer()).toBe("https://exampleref.supabase.co/auth/v1");
    expect(protectedResourceMetadata("https://tracker.example.com")).toEqual({
      resource: "https://tracker.example.com/mcp",
      authorization_servers: ["https://exampleref.supabase.co/auth/v1"],
      bearer_methods_supported: ["header"],
      resource_name: "Tracker",
    });
    expect(resourceMetadataUrl("https://t.example")).toBe("https://t.example/.well-known/oauth-protected-resource/mcp");
  });

  it("de issuer is dezelfde als in het discovery-document van Supabase (uitvoer van Alice)", () => {
    expect(authorizationServer()).toBe("https://exampleref.supabase.co/auth/v1");
  });
});
