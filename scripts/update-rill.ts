import { readFileSync, writeFileSync } from "node:fs";
import { $ } from "bun";

// 只有显式更新才解析 latest。日常构建和发布使用经过验证的锁文件。
const repo = "hughzadora/rill";
const release = await $`gh api repos/${repo}/releases/latest`.json();
const tag = String(release.tag_name);
if (!/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error(`Unexpected Rill tag ${tag}`);
const name = `rill-compiler-${tag.slice(1)}.tgz`;
const url = `https://github.com/${repo}/releases/download/${tag}/${name}`;
const asset = release.assets.find((item: { name: string }) => item.name === name);
if (asset?.browser_download_url !== url || !asset.digest?.startsWith("sha256:"))
  throw new Error(`No verifiable compiler asset on ${tag}`);
const bytes = await $`gh release download ${tag} -R ${repo} -p ${name} -O -`.arrayBuffer();
const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
if (`sha256:${digest}` !== asset.digest) throw new Error("Compiler checksum mismatch");
const manifest = readFileSync("package.json", "utf8");
const lock = readFileSync("bun.lock", "utf8");
const current = JSON.parse(manifest).devDependencies["rill-compiler"];
if (typeof current !== "string" || !current.startsWith("https://github.com/"))
  throw new Error("Expected a versioned compiler archive");
const integrity = `sha512-${new Bun.CryptoHasher("sha512").update(bytes).digest("base64")}`;
try {
  writeFileSync("package.json", manifest.replaceAll(current, url));
  await $`bun install --ignore-scripts`;
  const resolved = readFileSync("bun.lock", "utf8")
    .split("\n")
    .find((line) => line.includes(`"rill-compiler@${url}",`));
  if (!resolved?.includes(integrity))
    throw new Error("Locked compiler differs from the verified archive");
  await $`bun run check:readme`;
  await $`bun run check:quality`;
  console.log(`Verified ${name}`);
} catch (error) {
  writeFileSync("package.json", manifest);
  writeFileSync("bun.lock", lock);
  await $`bun install --frozen-lockfile --ignore-scripts`;
  throw error;
}
