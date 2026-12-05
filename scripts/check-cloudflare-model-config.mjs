const bucket = process.env.MODEL_R2_BUCKET;
const modelBaseUrl = process.env.NEXT_PUBLIC_MODEL_BASE_URL;

if (!bucket) {
  throw new Error("Set MODEL_R2_BUCKET to the name of your Cloudflare R2 bucket.");
}

if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) {
  throw new Error(`Invalid MODEL_R2_BUCKET name: "${bucket}".`);
}

if (!modelBaseUrl) {
  throw new Error(
    "Set NEXT_PUBLIC_MODEL_BASE_URL to the HTTPS root URL of your public R2 custom domain."
  );
}

let parsedUrl;
try {
  parsedUrl = new URL(modelBaseUrl);
} catch {
  throw new Error("NEXT_PUBLIC_MODEL_BASE_URL must be a valid HTTPS URL.");
}

if (
  parsedUrl.protocol !== "https:" ||
  parsedUrl.pathname !== "/" ||
  parsedUrl.search ||
  parsedUrl.hash
) {
  throw new Error(
    "NEXT_PUBLIC_MODEL_BASE_URL must be an HTTPS origin without a path, query, or fragment."
  );
}

console.log(`Cloudflare model storage configured: ${bucket} (${parsedUrl.origin}).`);
