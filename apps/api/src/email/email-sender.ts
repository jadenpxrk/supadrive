import type { EmailConfig } from "../config.js";

const emailRequestTimeoutMs = 10_000;

export type LoginCodeEmail = {
  email: string;
  code: string;
  expiresAt: string;
};

export type WorkspaceInviteEmail = {
  email: string;
  teamName: string;
  invitedByEmail: string;
};

export type EmailSender = {
  sendLoginCode(input: LoginCodeEmail): Promise<void>;
  sendWorkspaceInvite?(input: WorkspaceInviteEmail): Promise<void>;
};

export class ConsoleEmailSender implements EmailSender {
  async sendLoginCode(input: LoginCodeEmail): Promise<void> {
    console.log(`supadrive login code email=${input.email} code=${input.code} expiresAt=${input.expiresAt}`);
  }

  async sendWorkspaceInvite(input: WorkspaceInviteEmail): Promise<void> {
    console.log(`supadrive workspace invite email=${input.email} team=${input.teamName} invitedBy=${input.invitedByEmail}`);
  }
}

export class ResendEmailSender implements EmailSender {
  constructor(
    private readonly config: Required<Pick<EmailConfig, "apiKey" | "from">>,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async sendLoginCode(input: LoginCodeEmail): Promise<void> {
    const response = await this.fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(emailRequestTimeoutMs),
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: this.config.from,
        to: [input.email],
        subject: "Your Supadrive sign-in code",
        text: loginCodeText(input),
      }),
    });
    if (!response.ok) {
      throw new Error(`Resend email delivery failed with status ${response.status}.`);
    }
  }

  async sendWorkspaceInvite(input: WorkspaceInviteEmail): Promise<void> {
    const response = await this.fetchImpl("https://api.resend.com/emails", {
      method: "POST",
      signal: AbortSignal.timeout(emailRequestTimeoutMs),
      headers: {
        Authorization: `Bearer ${this.config.apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: this.config.from,
        to: [input.email],
        subject: `${input.invitedByEmail} invited you to ${input.teamName} on Supadrive`,
        text: workspaceInviteText(input),
      }),
    });
    if (!response.ok) {
      throw new Error(`Resend email delivery failed with status ${response.status}.`);
    }
  }
}

export class PostmarkEmailSender implements EmailSender {
  constructor(
    private readonly config: Required<Pick<EmailConfig, "apiKey" | "from">>,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async sendLoginCode(input: LoginCodeEmail): Promise<void> {
    const response = await this.fetchImpl("https://api.postmarkapp.com/email", {
      method: "POST",
      signal: AbortSignal.timeout(emailRequestTimeoutMs),
      headers: {
        "Content-Type": "application/json",
        "X-Postmark-Server-Token": this.config.apiKey,
      },
      body: JSON.stringify({
        From: this.config.from,
        To: input.email,
        Subject: "Your Supadrive sign-in code",
        TextBody: loginCodeText(input),
      }),
    });
    if (!response.ok) {
      throw new Error(`Postmark email delivery failed with status ${response.status}.`);
    }
  }

  async sendWorkspaceInvite(input: WorkspaceInviteEmail): Promise<void> {
    const response = await this.fetchImpl("https://api.postmarkapp.com/email", {
      method: "POST",
      signal: AbortSignal.timeout(emailRequestTimeoutMs),
      headers: {
        "Content-Type": "application/json",
        "X-Postmark-Server-Token": this.config.apiKey,
      },
      body: JSON.stringify({
        From: this.config.from,
        To: input.email,
        Subject: `${input.invitedByEmail} invited you to ${input.teamName} on Supadrive`,
        TextBody: workspaceInviteText(input),
      }),
    });
    if (!response.ok) {
      throw new Error(`Postmark email delivery failed with status ${response.status}.`);
    }
  }
}

export function createEmailSender(config: EmailConfig): EmailSender {
  if (config.provider === "console") {
    return new ConsoleEmailSender();
  }
  if (!config.apiKey || !config.from) {
    throw new Error("Email provider API key and from address are required.");
  }
  if (config.provider === "postmark") {
    return new PostmarkEmailSender({ apiKey: config.apiKey, from: config.from });
  }
  return new ResendEmailSender({ apiKey: config.apiKey, from: config.from });
}

function loginCodeText(input: LoginCodeEmail): string {
  return [
    `Your Supadrive sign-in code is ${input.code}.`,
    "",
    `It expires at ${formatLoginCodeExpiry(input.expiresAt)}.`,
    "",
    "If you did not request this code, ignore this email.",
  ].join("\n");
}

function workspaceInviteText(input: WorkspaceInviteEmail): string {
  return [
    `${input.invitedByEmail} invited you to ${input.teamName} on Supadrive.`,
    "",
    "Sign in with this email in the Supadrive app to accept the invite.",
    "",
    "If you were not expecting this invite, ignore this email.",
  ].join("\n");
}

export function formatLoginCodeExpiry(expiresAt: string): string {
  const date = new Date(expiresAt);
  if (!Number.isFinite(date.getTime())) {
    return expiresAt;
  }
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
    timeZoneName: "short",
  }).format(date);
}
