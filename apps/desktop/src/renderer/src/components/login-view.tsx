import {
  Button,
  ButtonRow,
  Heading,
  Input,
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
  Paragraph,
  ScreenHeader,
  ScreenPage,
  Stack,
  sx,
} from "@supadrive/ui";
import { useRef, useState } from "react";

import type { LoginCodeResult, ProductFeatureFlags } from "../../../shared/product-types";
import { app } from "../styles/app.stylex";
import {
  useGoogleSignInMutation,
  useRequestLoginCodeMutation,
  useVerifyLoginCodeMutation,
} from "../queries";
import { ErrorMessage } from "./error-message";

const supadriveMarkUrl = new URL("../../../../resources/icon.png", import.meta.url).href;

export function LoginView({ flags }: { flags: ProductFeatureFlags }) {
  const [mode, setMode] = useState<"supadrive" | "s3">("supadrive");
  const visibleMode = flags.showAdvancedSettings ? mode : "supadrive";

  if (flags.showAdvancedSettings && visibleMode === "s3") {
    return (
      <ScreenPage width="narrow">
        <ScreenHeader title="Storage Details" />
        <StorageDetailsLogin />
        <ButtonRow>
          <Button variant="link" onClick={() => setMode("supadrive")}>
            Sign in to Supadrive Account
          </Button>
        </ButtonRow>
      </ScreenPage>
    );
  }

  return (
    <div {...sx(app.centerFill)}>
      <SupadriveLogin flags={flags} />
      {flags.showAdvancedSettings && (
        <Button
          sx={app.advancedLink}
          variant="link"
          onClick={() => setMode("s3")}
        >
          Use Storage Details
        </Button>
      )}
    </div>
  );
}

export function SupadriveLogin({ flags }: { flags: ProductFeatureFlags }) {
  const requestLoginCode = useRequestLoginCodeMutation();
  const verifyLoginCode = useVerifyLoginCodeMutation();
  const googleSignIn = useGoogleSignInMutation();
  const loginCodeRequestInFlight = useRef(false);
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [loginCode, setLoginCode] = useState<LoginCodeResult | null>(null);

  const waiting = requestLoginCode.isPending || verifyLoginCode.isPending || googleSignIn.isPending;
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedCode = code.replace(/\D/g, "").slice(0, 6);
  const canSubmitCode = normalizedCode.length === 6 && !waiting;

  async function requestCode(targetEmail: string) {
    if (loginCodeRequestInFlight.current) {
      return;
    }
    loginCodeRequestInFlight.current = true;
    try {
      const result = await requestLoginCode.mutateAsync(targetEmail);
      setLoginCode(result);
      setCode("");
    } finally {
      loginCodeRequestInFlight.current = false;
    }
  }

  async function submitEmail() {
    if (!normalizedEmail || waiting) {
      return;
    }
    await requestCode(normalizedEmail);
  }

  async function submitCode() {
    if (!loginCode || !canSubmitCode) {
      return;
    }
    await verifyLoginCode.mutateAsync({ email: loginCode.email, code: normalizedCode });
  }

  if (loginCode) {
    return (
      <form
        {...sx(app.authStack)}
        onSubmit={(event) => {
          event.preventDefault();
          void submitCode();
        }}
      >
        <SupadriveMark />
        <Stack gap="small" alignItems="center">
          <Heading>Verify your identity</Heading>
          <Paragraph color="subdued">We&apos;ve sent an email with your code to {loginCode.email}</Paragraph>
        </Stack>
        <InputOTP
          aria-label="Verification code"
          disabled={waiting}
          maxLength={6}
          value={code}
          onChange={(value) => setCode(value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          pattern="^\d*$"
          pasteTransformer={(value) => value.replace(/\D/g, "")}
          autoComplete="one-time-code"
          autoFocus
        >
          <InputOTPGroup>
            {Array.from({ length: 6 }, (_, index) => (
              <InputOTPSlot key={index} index={index} />
            ))}
          </InputOTPGroup>
        </InputOTP>
        <LoginErrorMessage message={requestLoginCode.error?.message ?? verifyLoginCode.error?.message} />
        <Button disabled={!canSubmitCode} layout="full" loading={verifyLoginCode.isPending} type="submit">
          Continue
        </Button>
        <Button
          type="button"
          disabled={waiting}
          variant="link"
          size="link"
          layout="fit"
          onClick={() => {
            setLoginCode(null);
            setCode("");
          }}
        >
          ← Back
        </Button>
        <Button
          type="button"
          disabled={waiting}
          loading={requestLoginCode.isPending}
          variant="link"
          size="link"
          layout="fit"
          onClick={() => void requestCode(loginCode.email)}
        >
          Resend code
        </Button>
      </form>
    );
  }

  return (
    <div {...sx(app.authStackTight)}>
      <SupadriveMark />
      <Stack gap="small" alignItems="center">
        <Heading>Welcome to Supadrive</Heading>
        <Paragraph color="subdued">Log in to your account</Paragraph>
      </Stack>
      {flags.canSignInWithGoogle ? (
        <>
          <div {...sx(app.fullCol)}>
            <Button
              type="button"
              disabled={waiting}
              loading={googleSignIn.isPending}
              variant="subtle"
              size="provider"
              layout="full-center-with-start-icon"
              onClick={() => void googleSignIn.mutateAsync()}
            >
              {googleSignIn.isPending ? null : <GoogleIcon />}
              Continue with Google
            </Button>
          </div>
          <div {...sx(app.dividerRow)}>
            <div {...sx(app.dividerLine)} />
            <span {...sx(app.dividerLabel)}>OR</span>
            <div {...sx(app.dividerLine)} />
          </div>
        </>
      ) : null}
      <form
        {...sx(app.fullCol)}
        onSubmit={(event) => {
          event.preventDefault();
          void submitEmail();
        }}
      >
        <div {...sx(app.fullCol)}>
          <Input
            aria-label="Email address"
            autoComplete="email"
            disabled={waiting}
            placeholder="Email address"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.currentTarget.value)}
            autoFocus
          />
        </div>
        <Button type="submit" layout="full" disabled={!normalizedEmail || waiting} loading={requestLoginCode.isPending}>
          Continue
        </Button>
        <LoginErrorMessage message={requestLoginCode.error?.message ?? verifyLoginCode.error?.message ?? googleSignIn.error?.message} />
      </form>
    </div>
  );
}

export function LoginErrorMessage({ message }: { message?: string }) {
  if (!message) {
    return null;
  }

  return <p {...sx(app.loginError)} role="alert">{message}</p>;
}

export function GoogleIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" {...sx(app.iconMd)}>
      <mask id="google-logo-mask" maskUnits="userSpaceOnUse" x="2" y="1" width="20" height="22" style={{ maskType: "luminance" }}>
        <path d="M21.81 10.11H12.21V14.03H17.73C17.64 14.59 17.44 15.13 17.15 15.63C16.81 16.2 16.4 16.64 15.98 16.97C14.71 17.96 13.23 18.16 12.21 18.16C9.61 18.16 7.4 16.45 6.54 14.13C6.51 14.04 6.48 13.96 6.46 13.87C6.27 13.28 6.16 12.65 6.16 12C6.16 11.32 6.28 10.67 6.48 10.06C7.29 7.64 9.55 5.84 12.21 5.84C12.74 5.84 13.26 5.9 13.75 6.03C14.86 6.33 15.65 6.91 16.13 7.37L19.05 4.46C17.28 2.79 14.96 1.79 12.2 1.79C10 1.79 7.96 2.49 6.29 3.67C4.94 4.64 3.83 5.93 3.08 7.42C2.38 8.81 2 10.35 2 12C2 13.65 2.38 15.21 3.08 16.58V16.59C3.82 18.05 4.89 19.3 6.2 20.26C7.34 21.1 9.39 22.21 12.2 22.21C13.82 22.21 15.25 21.92 16.52 21.36C17.43 20.96 18.24 20.43 18.97 19.76C19.93 18.86 20.69 17.76 21.21 16.49C21.72 15.22 22 13.79 22 12.23C22 11.51 21.93 10.77 21.81 10.11Z" fill="white" />
      </mask>
      <g mask="url(#google-logo-mask)">
        <path d="M12.21 1.71C15.22 1.71 17.35 2.8 19.13 4.46L16.13 7.45C15.65 6.99 14.86 6.4 13.75 6.11C13.27 5.98 12.77 5.92 12.25 5.91C11.42 5.92 10.63 6.1 9.91 6.42C9.26 6.72 8.83 7.4 8.22 7.62C8.09 7.8 7.87 8.04 7.78 8.16C7.28 8.76 6.88 9.45 6.63 10.21C6.42 10.82 6.31 11.32 6.31 12C6.31 12.02 6.32 12.05 6.32 12.07L6.33 12.55C6.34 13.03 6.39 13.5 6.54 13.94L6.53 13.95H6.54C6.84 14.85 7.32 15.61 7.97 16.28C8.46 16.68 8.66 16.94 9.14 17.25C9.25 17.22 9.36 17.19 9.45 17.24C10.31 17.73 11.15 18.02 12.21 18.02C12.57 18.02 13 17.99 13.46 17.91V17.97C14.25 17.82 15.12 17.51 15.9 16.9C16.33 16.56 16.74 16.13 17.07 15.56C17.32 15.13 17.51 14.66 17.61 14.18H12.06V9.96H21.96C22.08 10.62 22.15 11.51 22.15 12.23C22.15 12.34 22.14 12.45 22.12 12.57C22.09 14.02 21.81 15.36 21.33 16.55C20.8 17.84 20.04 18.95 19.06 19.86C18.32 20.54 17.5 21.07 16.57 21.48C15.63 21.9 14.59 22.17 13.46 22.28V22.3C13.05 22.34 12.63 22.36 12.2 22.36L11.88 22.36C11.86 22.36 11.83 22.35 11.8 22.35C11.73 22.35 11.66 22.35 11.58 22.34C11.55 22.34 11.52 22.34 11.49 22.34C9.02 22.17 7.1 21.18 6.05 20.41C5.62 20.1 5.22 19.76 4.85 19.38C4.86 19.32 4.87 19.26 4.88 19.2C4.14 18.45 3.48 17.69 3 16.74V16.73C2.32 15.37 1.86 13.7 1.85 12.07C1.85 12.05 1.85 12.02 1.85 12C1.85 10.35 2.23 8.66 2.93 7.27C3.34 6.46 3.85 5.71 4.45 5.04C4.46 5.06 4.48 5.07 4.49 5.09C4.99 4.55 5.54 4.06 6.14 3.64C7.85 2.42 9.94 1.7 12.2 1.7C12.21 1.7 12.21 1.7 12.21 1.7V1.71Z" fill="currentColor" />
      </g>
    </svg>
  );
}

export function SupadriveMark() {
  return <img alt="Supadrive logo" src={supadriveMarkUrl} {...sx(app.mark)} />;
}

export function StorageDetailsLogin() {
  const [bucket, setBucket] = useState("");
  const [region, setRegion] = useState("us-east-1");
  const [accessKey, setAccessKey] = useState("");
  const [secretKey, setSecretKey] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState("");

  async function connect() {
    setConnecting(true);
    setError("");
    window.setTimeout(() => {
      setConnecting(false);
      setError("Storage Details are not wired up yet.");
    }, 1200);
  }

  return (
    <Stack gap="base">
      <Input placeholder="Bucket Name" value={bucket} onChange={(event) => setBucket(event.currentTarget.value)} />
      <Input placeholder="Region (e.g. us-east-1)" value={region} onChange={(event) => setRegion(event.currentTarget.value)} />
      <Input placeholder="Access Key" value={accessKey} onChange={(event) => setAccessKey(event.currentTarget.value)} />
      <Input
        placeholder="Secret Key"
        type="password"
        value={secretKey}
        onChange={(event) => setSecretKey(event.currentTarget.value)}
        onKeyDown={(event) => event.key === "Enter" && connect()}
      />

      <Button
        disabled={!bucket.trim() || !accessKey.trim() || !secretKey.trim() || connecting}
        layout="full"
        loading={connecting}
        onClick={() => void connect()}
      >
        Connect
      </Button>
      <ErrorMessage message={error} />
    </Stack>
  );
}
