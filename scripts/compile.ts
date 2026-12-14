import { createRequire } from "node:module";

// 上游用 createRequire 延迟加载文件处理器。只在打包时让 Bun 解析这些字面量，
// 保留首次使用时的加载时机以及 md-to-pdf 自己的依赖版本。
const fileHandlers =
  /\/desktop-commander\/dist\/(?:utils\/files\/(?:docx|excel)|tools\/pdf\/(?:manipulations|markdown|lib\/pdf2md))\.js$/;
const result = await Bun.build({
  entrypoints: ["./src/bin/rdc.ts"],
  target: "bun",
  compile: { outfile: "dist/rdc", autoloadBunfig: false },
  plugins: [
    {
      name: "desktop-commander-file-support",
      setup(build) {
        build.onLoad({ filter: fileHandlers }, async ({ path }) => {
          const source = await Bun.file(path).text();
          const resolve = createRequire(createRequire(path).resolve("md-to-pdf")).resolve;
          const contents = source
            .replace("const require = createRequire(import.meta.url);", "")
            .replace("const requireFromMdToPdf = createRequire(require.resolve('md-to-pdf'));", "")
            .replace(
              /requireFromMdToPdf\('([^']+)'\)/g,
              (_, name: string) => `require(${JSON.stringify(resolve(name))})`,
            );
          if (contents === source)
            throw new Error(`Check Desktop Commander lazy dependencies in ${path}`);
          return { contents, loader: "js" };
        });
      },
    },
  ],
});
if (!result.success) throw new AggregateError(result.logs, "RDC compile failed");
