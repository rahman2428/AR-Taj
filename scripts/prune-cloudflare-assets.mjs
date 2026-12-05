import { promises as fs } from "node:fs";
import path from "node:path";

const assetsRoot = path.join(process.cwd(), ".open-next", "assets");
const modelAssetsRoot = path.join(assetsRoot, "models");

async function run() {
  const modelBaseUrl = process.env.NEXT_PUBLIC_MODEL_BASE_URL;
  if (!modelBaseUrl) {
    throw new Error("NEXT_PUBLIC_MODEL_BASE_URL must be set before preparing Cloudflare assets.");
  }

  const relativeModelPath = path.relative(assetsRoot, modelAssetsRoot);
  if (relativeModelPath.startsWith("..") || path.isAbsolute(relativeModelPath)) {
    throw new Error("Refusing to remove model assets outside the OpenNext static asset directory.");
  }

  await fs.access(assetsRoot);
  await fs.rm(modelAssetsRoot, { recursive: true, force: true });
  console.log(
    `[cf-prune] Removed Worker-bundled models; models are served from ${modelBaseUrl}.`
  );
}

run().catch((error) => {
  console.error("[cf-assets] Failed:", error);
  process.exitCode = 1;
});
