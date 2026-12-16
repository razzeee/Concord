import { existsSync, globSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, matchesGlob, relative } from "node:path";
import { projectCycles, projectEdges } from "archunit";
import ts from "typescript";

function moduleReference(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return node.moduleSpecifier;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
    return node.argument.literal;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  )
    return node.arguments[0];
}

function trace(graph, prefix, forbidden, errors) {
  const queue = new Map();
  for (const file of graph.keys()) {
    if (file.startsWith(prefix)) queue.set(file, []);
  }
  for (const [file, path] of queue) {
    for (const { target, location } of graph.get(file) ?? []) {
      if (queue.has(target)) continue;
      const next = [...path, location];
      if (forbidden(target)) errors.push([...next, target].join(" -> "));
      else queue.set(target, next);
    }
  }
}

function workspaceCycles(graph) {
  const workspace = (file) => file.split("/", 2).join("/");
  const dependencies = projectEdges(
    [...graph.values()].flat(),
    ({ source, target }) => {
      if (!graph.has(target)) return;
      const sourceLabel = workspace(source);
      const targetLabel = workspace(target);
      if (sourceLabel !== targetLabel) return { sourceLabel, targetLabel };
    },
  );
  return projectCycles(dependencies).map((cycle) => {
    const path = cycle.map((edge) => edge.cumulatedEdges[0].location);
    return `Workspace cycle: ${[...path, cycle[0].sourceLabel].join(" -> ")}`;
  });
}

function restrictedReference(file, name) {
  if (name === "openCommandGuest")
    return (
      file.startsWith("apps/") &&
      !/^apps\/runner\/src\/(command-host-runtime|preview|workbench-runtime)\.ts$/.test(
        file,
      )
    );
  return (
    !file.startsWith("packages/git/") &&
    /^(create(Forgejo|GitHub|GitLab)Provider|(forgejo|gitHub|gitLab)WebhookAdapter)$/.test(
      name,
    )
  );
}

function checkReferences(root, graph, sources, references, errors) {
  if (!references.length) return;
  const options = {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.Latest,
    types: [],
  };
  const host = ts.createCompilerHost(options);
  host.resolveModuleNames = (names, importer) =>
    names.map((name) => {
      const edge = graph
        .get(relative(root, importer))
        ?.find((edge) => edge.specifier === name);
      if (edge && graph.has(edge.target))
        return { resolvedFileName: join(root, edge.target) };
    });
  const load = host.getSourceFile;
  host.getSourceFile = (name, ...args) =>
    sources.get(name) ?? load(name, ...args);
  const checker = ts
    .createProgram([...sources.keys()], options, host)
    .getTypeChecker();
  for (const node of references) {
    let symbol = ts.isBindingElement(node.parent)
      ? checker.getTypeAtLocation(node.parent.parent).getProperty(node.text)
      : checker.getSymbolAtLocation(node);
    if (symbol?.flags & ts.SymbolFlags.Alias)
      symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.declarations?.[0];
    if (!declaration) continue;
    const origin = relative(root, declaration.getSourceFile().fileName);
    if (
      !origin.startsWith(
        node.text === "openCommandGuest" ? "packages/agents/" : "packages/git/",
      )
    )
      continue;
    const source = node.getSourceFile();
    errors.push(
      `${relative(root, source.fileName)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1} -> ${origin}:${node.text}`,
    );
  }
}

function workspaceConfigs(root, errors) {
  const paths = {};
  const configs = new Map();
  const apps = new Set();
  const dependencies = new Map();
  for (const file of globSync("{apps,packages}/*/package.json", {
    cwd: root,
  })) {
    const dir = dirname(file);
    const manifest = JSON.parse(readFileSync(join(root, file), "utf8"));
    if (dir.startsWith("apps/")) apps.add(manifest.name);
    else
      dependencies.set(
        file,
        Object.keys({
          ...manifest.dependencies,
          ...manifest.devDependencies,
          ...manifest.peerDependencies,
          ...manifest.optionalDependencies,
        }),
      );
    for (const [key, entry] of Object.entries(manifest.exports ?? {})) {
      const output = typeof entry === "string" ? entry : entry.default;
      const name = key === "." ? manifest.name : manifest.name + key.slice(1);
      paths[name] = [
        join(
          root,
          dir,
          output.replace("./dist/", "./src/").replace(/\.js$/, ".ts"),
        ),
      ];
      if (!existsSync(paths[name][0]))
        errors.push(`${file} -> ${relative(root, paths[name][0])}`);
    }
    const config = ts.getParsedCommandLineOfConfigFile(
      join(root, dir, "tsconfig.json"),
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic(error) {
          throw new Error(String(error.messageText));
        },
      },
    );
    configs.set(dir, config.options);
  }
  for (const options of configs.values())
    options.paths = { ...paths, ...options.paths };
  for (const [file, names] of dependencies) {
    for (const name of names)
      if (apps.has(name)) errors.push(`${file} -> ${name}`);
  }
  return configs;
}

export function checkBoundaries(root, requiredRoots = []) {
  const errors = [];
  const configs = workspaceConfigs(root, errors);
  const graph = new Map();
  const sources = new Map();
  const references = [];
  for (const file of globSync(
    "{apps,packages}/*/src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}",
    { cwd: root },
  )) {
    if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(file)) continue;
    const name = join(root, file);
    const source = ts.createSourceFile(
      name,
      readFileSync(name, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    sources.set(name, source);
    const edges = [];
    graph.set(file, edges);
    const options = configs.get(file.split("/").slice(0, 2).join("/"));
    function visit(node) {
      if (
        (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) &&
        restrictedReference(file, node.text)
      )
        references.push(node);
      const ref = moduleReference(node);
      if (ref) {
        const location = `${file}:${source.getLineAndCharacterOfPosition(ref.getStart()).line + 1}`;
        if (!ts.isStringLiteralLike(ref)) {
          errors.push(`${location} -> computed module`);
          return;
        }
        if (
          ref.text.endsWith(".css") &&
          existsSync(join(dirname(name), ref.text))
        )
          return;
        const resolved = ts.resolveModuleName(
          ref.text,
          name,
          options,
          ts.sys,
        ).resolvedModule;
        const target =
          resolved && !resolved.isExternalLibraryImport
            ? relative(root, resolved.resolvedFileName)
            : ref.text;
        if (
          target === ref.text &&
          (/^(\.|@concord\/|@\/|#|\/)/.test(target) ||
            Object.keys(options.paths).some((pattern) =>
              matchesGlob(target, pattern.replace("*", "**")),
            ))
        ) {
          errors.push(`${location} -> unresolved ${target}`);
          return;
        }
        edges.push({
          source: file,
          target,
          location,
          specifier: ref.text,
          internal: target !== ref.text,
        });
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  for (const prefix of requiredRoots) {
    if (![...graph.keys()].some((file) => file.startsWith(prefix)))
      errors.push(`No sources under ${prefix}`);
  }
  checkReferences(root, graph, sources, references, errors);
  errors.push(...workspaceCycles(graph));
  for (const [file, edges] of graph) {
    for (const { target, location, internal } of edges) {
      if (
        !file.startsWith("packages/git/") &&
        /^packages\/git\/src\/(forgejo|github|gitlab)(-operations)?\.ts$/.test(
          target,
        )
      )
        errors.push(`${location} -> ${target}`);
      if (internal && !graph.has(target) && !target.endsWith(".json"))
        errors.push(`${location} -> unscanned ${target}`);
    }
  }
  const database = (target) =>
    target.startsWith("packages/database/") ||
    /^(pg|postgres|drizzle-orm)(\/|$)/.test(target);
  const infrastructure = (target) =>
    database(target) ||
    isBuiltin(target) ||
    /^(argon2|pg-boss|fastify)(\/|$)/.test(target) ||
    /^packages\/(auth\/(?!src\/workspace-roles\.ts$)|reporting\/src\/node\.ts|commands\/|audit\/)/.test(
      target,
    );
  trace(
    graph,
    "apps/web/",
    (target) => infrastructure(target) || /^apps\/(?!web\/)/.test(target),
    errors,
  );
  trace(graph, "packages/policy/", infrastructure, errors);
  trace(graph, "apps/runner/", database, errors);
  trace(graph, "packages/", (target) => target.startsWith("apps/"), errors);
  return errors;
}
