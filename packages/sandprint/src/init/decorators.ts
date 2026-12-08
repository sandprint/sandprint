import { existsSync, readFileSync } from "node:fs";
import { createRequire, Module as NodeModuleClass } from "node:module";
import { dirname, join, resolve } from "node:path";

type CompilerOptions = Record<string, unknown> & { paths?: Record<string, string[]>; baseUrl?: string };

interface TypeScript {
  findConfigFile(dir: string, exists: (p: string) => boolean): string | undefined;
  readConfigFile(path: string, read: (p: string) => string | undefined): { config?: unknown };
  parseJsonConfigFileContent(config: unknown, host: unknown, dir: string): { options: CompilerOptions };
  transpileModule(source: string, options: { compilerOptions: CompilerOptions; fileName: string }): { outputText: string };
  sys: { fileExists(p: string): boolean; readFile(p: string): string | undefined };
  ModuleKind: { CommonJS: number };
  ModuleResolutionKind: { Node10: number };
}

interface NodeModule {
  _extensions: Record<string, (module: { _compile(code: string, file: string): void }, file: string) => void>;
  _resolveFilename(request: string, parent: unknown, ...rest: unknown[]): string;
}

const loaders = new Map<string, NodeJS.Require | null>();

function typescriptOptions(cwd: string): { ts: TypeScript; options: CompilerOptions } | null {
  let ts: TypeScript;
  try {
    ts = createRequire(join(cwd, "package.json"))("typescript") as TypeScript;
  } catch {
    return null;
  }
  if (typeof ts.transpileModule !== "function" || !ts.sys) return null;
  const file = ts.findConfigFile(cwd, ts.sys.fileExists);
  if (!file) return null;
  const { config } = ts.readConfigFile(file, ts.sys.readFile);
  if (!config) return null;
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, dirname(file));
  if (!options.experimentalDecorators) return null;
  return { ts, options };
}

function pathCandidates(request: string, options: CompilerOptions): string[] {
  if (!options.paths) return [];
  const base = options.baseUrl ?? ".";
  const out: string[] = [];
  for (const [pattern, targets] of Object.entries(options.paths)) {
    const star = pattern.indexOf("*");
    if (star === -1) {
      if (request === pattern) out.push(...targets.map((t) => resolve(base, t)));
      continue;
    }
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (request.startsWith(prefix) && request.endsWith(suffix)) {
      const middle = request.slice(prefix.length, request.length - suffix.length);
      out.push(...targets.map((t) => resolve(base, t.replace("*", middle))));
    }
  }
  return out;
}

function install(ts: TypeScript, options: CompilerOptions): void {
  const Module = NodeModuleClass as unknown as NodeModule;
  const compilerOptions: CompilerOptions = {
    ...options,
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    esModuleInterop: true,
    sourceMap: false,
    inlineSourceMap: true,
    noEmit: false,
    declaration: false,
    verbatimModuleSyntax: false,
    isolatedModules: true,
  };
  const compile = (module: { _compile(code: string, file: string): void }, file: string) => {
    const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), { compilerOptions, fileName: file });
    module._compile(outputText, file);
  };
  for (const ext of [".ts", ".cts", ".mts"]) Module._extensions[ext] = compile;

  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, parent, ...rest) {
    try {
      return original.call(this, request, parent, ...rest);
    } catch (error) {
      const tries = [
        ...(/^\.\.?\//.test(request) && /\.(c|m)?js$/.test(request) ? [request.replace(/\.(c|m)?js$/, ".$1ts")] : []),
        ...pathCandidates(request, options),
      ];
      for (const attempt of tries) {
        try {
          return original.call(this, attempt, parent, ...rest);
        } catch {}
      }
      throw error;
    }
  };
}

export function decoratorRequire(cwd: string): NodeJS.Require | null {
  if (loaders.has(cwd)) return loaders.get(cwd)!;
  const found = existsSync(cwd) ? typescriptOptions(cwd) : null;
  let loader: NodeJS.Require | null = null;
  if (found) {
    install(found.ts, found.options);
    loader = createRequire(join(cwd, "package.json"));
  }
  loaders.set(cwd, loader);
  return loader;
}
