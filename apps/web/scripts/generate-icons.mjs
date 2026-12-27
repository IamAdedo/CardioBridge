import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, "..", "public", "icons");
await mkdir(outDir, { recursive: true });

function svg({ maskable = false } = {}) {
  const bg = maskable
    ? `<rect width="512" height="512" fill="#0b2f35"/>`
    : `<rect width="512" height="512" rx="116" fill="#0b2f35"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  ${bg}
  <circle cx="256" cy="256" r="172" fill="#0f4a52"/>
  <path d="M86 270h78l40-106 64 200 42-96h116" fill="none" stroke="#7dd3c7" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="256" cy="122" r="13" fill="#7dd3c7"/>
</svg>`;
}

const outputs = [
  { file: "icon-192.png", size: 192, maskable: false },
  { file: "icon-512.png", size: 512, maskable: false },
  { file: "icon-maskable-512.png", size: 512, maskable: true },
];

for (const item of outputs) {
  const buf = await sharp(Buffer.from(svg({ maskable: item.maskable }))).resize(item.size, item.size).png().toBuffer();
  await writeFile(path.join(outDir, item.file), buf);
  console.log(`wrote ${item.file} (${buf.length} bytes)`);
}
