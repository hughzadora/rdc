module.exports = {
  forbidden: [
    {
      name: "no-undeclared-dependencies",
      severity: "error",
      from: {},
      to: { dependencyTypes: ["npm-no-pkg"] },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true, viaOnly: { dependencyTypesNot: ["type-only"] } },
    },
    { name: "no-unresolved", severity: "error", from: {}, to: { couldNotResolve: true } },
    {
      name: "app-uses-contract",
      severity: "error",
      from: { path: "^src/" },
      to: { path: "^package\\.json$" },
    },
    {
      severity: "error",
      name: "contracts-are-leaves",
      from: { path: "^src/contracts" },
      to: { path: "^src/(application|platform|storage|tui|cli|bin)" },
    },
    {
      severity: "error",
      name: "application-does-not-own-entry-modes",
      from: { path: "^src/application" },
      to: { path: "^src/(tui|cli|bin)" },
    },
    {
      severity: "error",
      name: "adapters-are-leaves",
      from: { path: "^src/(platform|storage|tunnel)" },
      to: { path: "^src/(application|contracts|tui|cli|bin)" },
    },
    {
      severity: "error",
      name: "ui-is-a-leaf",
      from: { path: "^src/core/ui" },
      to: { path: "^src/(application|platform|storage|tunnel|contracts|tui|cli|bin)" },
    },
    {
      severity: "error",
      name: "tui-does-not-reach-platforms",
      from: { path: "^src/tui" },
      to: { path: "^src/(platform|cli|bin)" },
    },
    {
      severity: "error",
      name: "cli-does-not-own-entry",
      from: { path: "^src/cli" },
      to: { path: "^src/bin" },
    },
  ],
  options: {
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["bun", "import", "require", "node", "default"],
    },
  },
};
