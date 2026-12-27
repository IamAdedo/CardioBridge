import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, "..");
const source = path.join(webRoot, "node_modules", "pdfjs-dist", "build", "pdf.worker.min.mjs");
const target = path.join(webRoot, "public", "pdf.worker.min.mjs");

try {
  await stat(source);
} catch {
  console.warn("pdfjs-dist worker not found yet; skipping copy.");
  process.exit(0);
}
await mkdir(path.dirname(target), { recursive: true });
await copyFile(source, target);
console.log("Copied pdfjs worker to public/pdf.worker.min.mjs");
