import { join } from "node:path";
import { createDocument } from "zod-openapi";
import { APP_SCHEMA } from "../src/contracts/status.js";

// 仅描述 RDC 消费的本地 Tunnel 接口。CLI 的 JSON 输出放在 components 中。
const health = {
  responses: {
    200: {
      description: "Observed Tunnel component state",
      content: { "application/json": { schema: APP_SCHEMA.health } },
    },
  },
};
type Publication = { enabled: boolean; title?: string; version?: string; artifact?: string };

export async function publishContract(
  mode: "sync" | "check",
  root: string,
  publication: Publication,
) {
  if (!publication.enabled) return;
  const { title, version, artifact: path } = publication;
  if (!title?.trim() || !version?.trim() || !path?.trim())
    throw new Error("OpenAPI requires title, version and artifact path.");
  const document = createDocument({
    openapi: "3.1.0",
    info: { title, version },
    paths: {
      [APP_SCHEMA.paths["control-plane"]]: { get: health },
      [APP_SCHEMA.paths.mcp]: { get: health },
      [APP_SCHEMA.paths.ready]: {
        get: { responses: { 200: { description: "Local Tunnel ready" } } },
      },
    },
    components: { schemas: { Status: APP_SCHEMA.status, ProfileName: APP_SCHEMA.profileName } },
  });

  const artifact = Bun.file(join(root, path));
  const expected = `${JSON.stringify(document, null, 2)}\n`;
  if (!(await artifact.exists()) || (await artifact.text()) !== expected) {
    if (mode === "check") throw new Error("Missing or stale docs/openapi.json. Run just sync.");
    await Bun.write(artifact, expected);
  }
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode !== "check" && mode !== "sync")
    throw new Error("Usage: bun scripts/api.ts <check|sync>");
  await publishContract(mode, join(import.meta.dir, ".."), APP_SCHEMA.openapi);
}
