import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = process.cwd();
const modelRoot = path.join(projectRoot, "public", "models");
const wranglerCli = path.join(projectRoot, "node_modules", "wrangler", "bin", "wrangler.js");
const corsConfig = path.join(projectRoot, "config", "model-r2-cors.json");
const bucket = process.env.MODEL_R2_BUCKET;
const concurrency = 4;

async function collectModelFiles(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectModelFiles(fullPath)));
    } else if (entry.isFile() && [".glb", ".usdz"].includes(path.extname(entry.name).toLowerCase())) {
      files.push(fullPath);
    }
  }

  return files;
}

function runWrangler(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [wranglerCli, ...args], {
      cwd: projectRoot,
      stdio: "inherit"
    });

    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      reject(new Error(`Wrangler failed (${signal ?? `exit ${code}`}).`));
    });
  });
}

function getContentType(filePath) {
  return path.extname(filePath).toLowerCase() === ".glb"
    ? "model/gltf-binary"
    : "model/vnd.usdz+zip";
}

async function uploadFiles(files) {
  const queue = [...files];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length > 0) {
      const filePath = queue.shift();
      if (!filePath) {
        return;
      }

      const relativePath = path.relative(modelRoot, filePath).split(path.sep).join("/");
      const objectKey = `models/${relativePath}`;
      console.log(`[cf-models] Uploading ${objectKey}`);
      await runWrangler([
        "r2",
        "object",
        "put",
        `${bucket}/${objectKey}`,
        "--file",
        filePath,
        "--remote",
        "--content-type",
        getContentType(filePath),
        "--cache-control",
        "public, max-age=31536000, immutable"
      ]);
    }
  });

  await Promise.all(workers);
}

async function run() {
  await import("./check-cloudflare-model-config.mjs");

  try {
    await fs.access(wranglerCli);
    await fs.access(modelRoot);
    await fs.access(corsConfig);
  } catch (error) {
    throw new Error(`Cloudflare model upload prerequisites are missing: ${error.message}`);
  }

  const files = await collectModelFiles(modelRoot);
  if (files.length === 0) {
    throw new Error(`No GLB or USDZ files found under ${modelRoot}.`);
  }

  console.log(`[cf-models] Configuring public read access for ${bucket}.`);
  await runWrangler([
    "r2",
    "bucket",
    "cors",
    "set",
    bucket,
    "--file",
    corsConfig,
    "--force"
  ]);
  console.log(`[cf-models] Uploading ${files.length} model files with ${concurrency} workers.`);
  await uploadFiles(files);
  console.log(`[cf-models] Uploaded ${files.length} model files.`);
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1] ?? "")) {
  run().catch((error) => {
    console.error("[cf-models] Failed:", error);
    process.exitCode = 1;
  });
}
