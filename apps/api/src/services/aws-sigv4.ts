import { createHash, createHmac } from "node:crypto";

export type AwsSigV4Credentials = {
  accessKeyID: string;
  secretAccessKey: string;
  sessionToken?: string;
};

export type SignedAwsRequest = {
  url: string;
  headers: Record<string, string>;
  body: string;
};

export function signAwsSigV4Request(input: {
  url: URL;
  service: string;
  region: string;
  credentials: AwsSigV4Credentials;
  contentType: string;
  body: string;
  now: Date;
  extraHeaders?: Record<string, string>;
}): SignedAwsRequest {
  const payloadHash = sha256Hex(input.body);
  const amzDate = input.now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const headers: Record<string, string> = {
    "content-type": input.contentType,
    host: input.url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    ...Object.fromEntries(Object.entries(input.extraHeaders ?? {}).map(([name, value]) => [name.toLowerCase(), value])),
    ...(input.credentials.sessionToken ? { "x-amz-security-token": input.credentials.sessionToken } : {}),
  };
  const sortedHeaderNames = Object.keys(headers).sort();
  const canonicalHeaders = sortedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join("");
  const signedHeaders = sortedHeaderNames.join(";");
  const canonicalRequest = [
    "POST",
    input.url.pathname || "/",
    input.url.search ? input.url.search.slice(1) : "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
  const credentialScope = `${dateStamp}/${input.region}/${input.service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, credentialScope, sha256Hex(canonicalRequest)].join("\n");
  const kDate = hmac(`AWS4${input.credentials.secretAccessKey}`, dateStamp);
  const signingKey = hmac(hmac(hmac(kDate, input.region), input.service), "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");
  const requestHeaders = Object.fromEntries(
    sortedHeaderNames
      .filter((name) => name !== "host")
      .map((name) => [name.replace(/\b[a-z]/g, (ch) => ch.toUpperCase()), headers[name]!]),
  );
  return {
    url: input.url.toString(),
    headers: {
      ...requestHeaders,
      Authorization: `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyID}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    body: input.body,
  };
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmac(key: Buffer | string, value: string): Buffer {
  return createHmac("sha256", key).update(value, "utf8").digest();
}
