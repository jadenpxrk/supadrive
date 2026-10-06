import { shell } from "electron";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";

type CallbackServer = {
  code: Promise<string>;
  close: () => void;
  redirectURI: string;
};

type TokenResponse = {
  error?: string;
  error_description?: string;
  id_token?: string;
};

const tokenRequestTimeoutMs = 30_000;

export class GoogleAuthService {
  constructor(private readonly clientID = process.env.SUPADRIVE_GOOGLE_CLIENT_ID) {}

  isConfigured(): boolean {
    return Boolean(this.clientID);
  }

  async signIn(): Promise<string> {
    if (!this.clientID) {
      throw new Error("Google sign-in is not configured.");
    }

    const state = randomBytes(16).toString("base64url");
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const callback = await this.listenForCallback(state);

    try {
      const authURL = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      authURL.searchParams.set("client_id", this.clientID);
      authURL.searchParams.set("code_challenge", challenge);
      authURL.searchParams.set("code_challenge_method", "S256");
      authURL.searchParams.set("prompt", "select_account");
      authURL.searchParams.set("redirect_uri", callback.redirectURI);
      authURL.searchParams.set("response_type", "code");
      authURL.searchParams.set("scope", "openid email profile");
      authURL.searchParams.set("state", state);

      await shell.openExternal(authURL.toString());
      const code = await callback.code;
      return await this.exchangeCode(code, verifier, callback.redirectURI);
    } finally {
      callback.close();
    }
  }

  private async exchangeCode(code: string, verifier: string, redirectURI: string): Promise<string> {
    const response = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      signal: AbortSignal.timeout(tokenRequestTimeoutMs),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.clientID!,
        code,
        code_verifier: verifier,
        grant_type: "authorization_code",
        redirect_uri: redirectURI,
      }),
    });
    const body = await response.json() as TokenResponse;
    if (!response.ok || !body.id_token) {
      throw new Error(body.error_description ?? body.error ?? "Google sign-in failed.");
    }
    return body.id_token;
  }

  private async listenForCallback(state: string): Promise<CallbackServer> {
    let redirectURI = "";
    const server = createServer();
    const code = new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Google sign-in timed out.")), 5 * 60 * 1000);
      server.on("request", (request, response) => {
        const url = new URL(request.url ?? "/", redirectURI);
        const error = url.searchParams.get("error");
        const returnedState = url.searchParams.get("state");
        const returnedCode = url.searchParams.get("code");

        response.setHeader("Content-Type", "text/html; charset=utf-8");
        // Any local process or web page can hit this port. Only a request that
        // carries our state may settle the sign-in; ignore everything else.
        if (url.pathname !== new URL(redirectURI).pathname || returnedState !== state) {
          response.statusCode = 404;
          response.end();
          return;
        }
        if (error) {
          response.end("Google sign-in was cancelled. You can return to Supadrive.");
          clearTimeout(timeout);
          reject(new Error(error));
          return;
        }
        if (!returnedCode) {
          response.statusCode = 400;
          response.end("Google sign-in failed. You can return to Supadrive.");
          clearTimeout(timeout);
          reject(new Error("Google sign-in callback was invalid."));
          return;
        }

        response.end("Google sign-in finished. You can return to Supadrive.");
        clearTimeout(timeout);
        resolve(returnedCode);
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });

    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("Google sign-in callback server did not start.");
    }
    redirectURI = `http://127.0.0.1:${address.port}/oauth/google/callback`;
    return {
      code,
      redirectURI,
      close: () => server.close(),
    };
  }
}
