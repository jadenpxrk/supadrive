import { createPublicKey, type JsonWebKey, verify } from "node:crypto";

export type VerifiedGoogleAccount = {
  email: string;
  name?: string;
  subject: string;
};

export type GoogleAccountVerifier = {
  verify(idToken: string): Promise<VerifiedGoogleAccount>;
};

type GoogleIDTokenVerifierOptions = {
  clientID: string;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

type GoogleCertsResponse = {
  keys: JsonWebKey[];
};

const maximumTokenLength = 16 * 1024;
const keyRequestTimeoutMs = 10_000;
const defaultKeyCacheSeconds = 5 * 60;
const maximumKeyCacheSeconds = 24 * 60 * 60;

type TokenHeader = {
  alg?: string;
  kid?: string;
};

type TokenPayload = {
  aud?: string | string[];
  email?: string;
  email_verified?: boolean | "true" | "false";
  exp?: number;
  iss?: string;
  name?: string;
  sub?: string;
};

export class GoogleIDTokenVerifier implements GoogleAccountVerifier {
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private cachedKeys?: { expiresAt: number; keys: Map<string, JsonWebKey> };

  constructor(private readonly options: GoogleIDTokenVerifierOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? (() => new Date());
  }

  async verify(idToken: string): Promise<VerifiedGoogleAccount> {
    if (idToken.length > maximumTokenLength) {
      throw new Error("Google ID token is too large");
    }
    const parts = idToken.split(".");
    if (parts.length !== 3 || parts.some((part) => part.length === 0)) {
      throw new Error("invalid Google ID token");
    }
    const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

    const header = parseTokenPart<TokenHeader>(headerPart);
    if (header.alg !== "RS256" || !header.kid) {
      throw new Error("unsupported Google ID token");
    }

    const jwk = await this.publicKey(header.kid);
    const signed = Buffer.from(`${headerPart}.${payloadPart}`);
    const signature = base64URLDecode(signaturePart);
    const valid = verify("RSA-SHA256", signed, createPublicKey({ key: jwk, format: "jwk" }), signature);
    if (!valid) {
      throw new Error("invalid Google ID token signature");
    }

    const payload = parseTokenPart<TokenPayload>(payloadPart);
    const issuer = payload.iss;
    if (issuer !== "https://accounts.google.com" && issuer !== "accounts.google.com") {
      throw new Error("invalid Google token issuer");
    }
    if (!audienceMatches(payload.aud, this.options.clientID)) {
      throw new Error("invalid Google token audience");
    }
    if (!payload.exp || payload.exp <= Math.floor(this.now().getTime() / 1000)) {
      throw new Error("expired Google ID token");
    }
    if (!payload.sub || !payload.email || (payload.email_verified !== true && payload.email_verified !== "true")) {
      throw new Error("Google account email is not verified");
    }

    return {
      email: payload.email.trim().toLowerCase(),
      name: payload.name,
      subject: payload.sub,
    };
  }

  private async publicKey(kid: string): Promise<JsonWebKey> {
    const currentTime = this.now().getTime();
    if (this.cachedKeys && this.cachedKeys.expiresAt > currentTime) {
      const cached = this.cachedKeys.keys.get(kid);
      if (!cached) {
        throw new Error("Google token key was not found");
      }
      return cached;
    }
    const response = await this.fetchImpl("https://www.googleapis.com/oauth2/v3/certs", {
      signal: AbortSignal.timeout(keyRequestTimeoutMs),
    });
    if (!response.ok) {
      throw new Error("Google token keys are unavailable");
    }
    const body = await response.json() as GoogleCertsResponse;
    if (!Array.isArray(body.keys)) {
      throw new Error("Google token keys are unavailable");
    }
    const keys = new Map(body.keys
      .filter((key): key is JsonWebKey & { kid: string } => (
        typeof key === "object"
        && key !== null
        && typeof key.kid === "string"
        && key.kid.length > 0
      ))
      .map((key) => [key.kid, key]));
    this.cachedKeys = {
      expiresAt: currentTime + keyCacheSeconds(response.headers.get("cache-control")) * 1_000,
      keys,
    };
    const jwk = keys.get(kid);
    if (!jwk) {
      throw new Error("Google token key was not found");
    }
    return jwk;
  }
}

function keyCacheSeconds(cacheControl: string | null): number {
  const match = cacheControl?.match(/(?:^|,)\s*max-age=(\d+)/i);
  const parsed = match ? Number(match[1]) : defaultKeyCacheSeconds;
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    return defaultKeyCacheSeconds;
  }
  return Math.min(parsed, maximumKeyCacheSeconds);
}

function audienceMatches(audience: string | string[] | undefined, clientID: string): boolean {
  return Array.isArray(audience) ? audience.includes(clientID) : audience === clientID;
}

function parseTokenPart<T>(part: string): T {
  return JSON.parse(base64URLDecode(part).toString("utf8")) as T;
}

function base64URLDecode(value: string): Buffer {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  return Buffer.from(padded, "base64");
}
