const MAX_REQUEST_AGE_SECONDS = 300;
const SLACK_SIGNATURE_PATTERN = /^v0=[0-9a-f]{64}$/;

export async function verifySlack(request, rawBody, signingSecret) {
  const timestamp = request.headers.get("X-Slack-Request-Timestamp");
  const signature = request.headers.get("X-Slack-Signature");

  if (
    !timestamp ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) >
      MAX_REQUEST_AGE_SECONDS ||
    !signature ||
    !SLACK_SIGNATURE_PATTERN.test(signature)
  ) {
    return false;
  }

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(signingSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const signatureBytes = Uint8Array.from(
    signature.slice(3).match(/../g),
    (hex) => parseInt(hex, 16)
  );

  return crypto.subtle.verify(
    "HMAC",
    key,
    signatureBytes,
    encoder.encode(`v0:${timestamp}:${rawBody}`)
  );
}
