#!/usr/bin/env node

import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { access, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, formatMessages, type Message, type Plugin } from "esbuild";
import { validateBytes, type ValidationReport } from "gltf-validator";
import { chromium, type Browser } from "playwright-core";
import type { BrowserExportResult, Issue, Target } from "./browser.js";
import { auditColliders, judge, measureGlb, parseRules, type CheckRules, type Measurements } from "./check.js";

const require = createRequire(import.meta.url);
const VERSION = (require("../package.json") as { version: string }).version;

type Options = {
  input: string;
  factory: string;
  target: Target;
  outDir: string;
  name: string;
  metersPerUnit: number;
  browserExecutable?: string;
  blenderExecutable?: string;
  overwrite: boolean;
  json: boolean;
};

type DoctorOptions = {
  browserExecutable?: string;
  blenderExecutable?: string;
  json: boolean;
};

type CheckOptions = {
  input: string;
  rules?: string;
  json: boolean;
};

class CliError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly exitCode: number,
    readonly issues: Issue[] = [],
  ) {
    super(message);
  }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--version") || args.includes("-v")) {
    console.log(VERSION);
    return;
  }
  if (args.includes("--help") || args.includes("-h") || args.length === 0) {
    console.log(help());
    return;
  }
  if (args[0] === "doctor") {
    await doctor(parseDoctorArgs(args.slice(1)));
    return;
  }
  if (args[0] === "check") {
    await checkGlb(parseCheckArgs(args.slice(1)));
    return;
  }
  await exportAsset(parseArgs(args));
}

/** Judges an existing GLB. It writes no files, so it can run on assets from any tool. */
async function checkGlb(options: CheckOptions): Promise<void> {
  const input = resolve(options.input);
  const inputStat = await stat(input).catch(() => undefined);
  if (!inputStat?.isFile()) throw new CliError(`Input GLB not found: ${input}`, "INPUT_NOT_FOUND", 3);
  const rules = options.rules ? await readRules(resolve(options.rules)) : {};

  const glb = await readFile(input);
  if (glb.subarray(0, 4).toString("latin1") !== "glTF") {
    throw new CliError(`The input is not a binary glTF (.glb) file: ${input}`, "INPUT_NOT_GLB", 3);
  }
  const validation = await validateGlb(glb, basename(input));
  let measured: Measurements;
  try {
    measured = await measureGlb(glb);
  } catch (error) {
    throw new CliError(
      `The GLB could not be measured. Draco and meshopt compression are not supported; check the uncompressed file.\n${errorMessage(error)}`,
      "GLB_NOT_MEASURABLE",
      3,
    );
  }

  const colliders = await readSidecarColliders(join(dirname(input), `${basename(input, extname(input))}.asset.json`));
  const colliderCount = Object.keys(colliders).length;
  const issues = [...judge(measured, rules, colliderCount), ...auditColliders(colliders)];
  const failed = issues.some((item) => item.severity === "error");
  const warned = issues.length > 0 || validation.issues.numWarnings > 0;
  const status = failed ? "error" : warned ? "warning" : "pass";

  if (options.json) {
    console.log(JSON.stringify({
      schemaVersion: "0.1",
      status,
      source: { input, rules: options.rules ? resolve(options.rules) : null },
      artifact: { file: basename(input), bytes: glb.byteLength, sha256: createHash("sha256").update(glb).digest("hex") },
      measured: { ...measured, colliders: colliderCount },
      issues,
      validation: { gltf: gltfSummary(validation) },
    }));
  } else {
    const largest = Math.max(0, ...measured.textures.map((texture) => Math.max(texture.width ?? 0, texture.height ?? 0)));
    console.log(`threeport check: ${status} — ${basename(input)}`);
    console.log(`Size:      ${measured.bounds ? `${measured.bounds.size.map(formatNumber).join(" × ")} m` : "not measured"}`);
    console.log(`Triangles: ${measured.triangles.toLocaleString("en-US")} (meshes: ${measured.meshes}, materials: ${measured.materials})`);
    console.log(`Textures:  ${measured.textures.length}${largest > 0 ? ` (largest side: ${largest} px)` : ""}`);
    console.log(`Colliders: ${colliderCount > 0 ? colliderCount : "none declared"}`);
    console.log(`glTF:      pass (validator warnings: ${validation.issues.numWarnings})`);
    for (const item of issues) {
      console.log(`${item.severity === "error" ? "Error" : "Warning"}: ${item.code} — ${item.message}`);
      if (item.fix) console.log(`  Fix: ${item.fix}`);
    }
    for (const message of validation.issues.messages.filter((item) => item.severity === 1).slice(0, 3)) {
      console.log(`Warning: ${message.code} — ${message.message}`);
    }
  }
  if (failed) process.exitCode = 5;
}

async function readRules(path: string): Promise<CheckRules> {
  try {
    return parseRules(JSON.parse(await readFile(path, "utf8")));
  } catch (error) {
    throw new CliError(`The rules file is not valid: ${path}\n${errorMessage(error)}`, "RULES_INVALID", 2);
  }
}

async function readSidecarColliders(path: string): Promise<Record<string, { data?: unknown }>> {
  if (!(await exists(path))) return {};
  try {
    const sidecar = JSON.parse(await readFile(path, "utf8")) as { runtime?: { colliders?: Record<string, { data?: unknown }> } };
    return sidecar.runtime?.colliders ?? {};
  } catch (error) {
    throw new CliError(`The asset sidecar is not valid JSON: ${path}\n${errorMessage(error)}`, "SIDECAR_INVALID", 3);
  }
}

async function validateGlb(glb: Uint8Array, uri: string): Promise<ValidationReport> {
  let validation: ValidationReport;
  try {
    validation = await validateBytes(new Uint8Array(glb), { uri });
  } catch (error) {
    throw new CliError(`Khronos glTF validation could not run.\n${errorMessage(error)}`, "GLTF_VALIDATION_FAILED", 6);
  }
  if (validation.issues.numErrors > 0) {
    const issues = validation.issues.messages
      .filter((message) => message.severity === 0)
      .map<Issue>((message) => ({ severity: "error", code: message.code, message: message.message }));
    throw new CliError(
      `Khronos glTF validation failed:\n${issues.map(formatIssue).join("\n")}`,
      "GLTF_VALIDATION_FAILED",
      6,
      issues,
    );
  }
  return validation;
}

function gltfSummary(validation: ValidationReport): Record<string, unknown> {
  return {
    errors: validation.issues.numErrors,
    warnings: validation.issues.numWarnings,
    infos: validation.issues.numInfos,
    hints: validation.issues.numHints,
    messages: validation.issues.messages,
  };
}

async function exportAsset(options: Options): Promise<void> {
  const input = resolve(options.input);
  const inputStat = await stat(input).catch(() => undefined);
  if (!inputStat?.isFile()) throw new CliError(`Input module not found: ${input}`, "INPUT_NOT_FOUND", 3);

  const outputDir = resolve(options.outDir);
  await mkdir(outputDir, { recursive: true });
  const paths = {
    glb: join(outputDir, `${options.name}.glb`),
    asset: join(outputDir, `${options.name}.asset.json`),
    report: join(outputDir, `${options.name}.report.json`),
  };
  if (!options.overwrite) {
    for (const path of Object.values(paths)) {
      if (await exists(path)) {
        throw new CliError(
          `Refusing to overwrite existing output: ${path}\nRun again with --overwrite to replace the complete output set.`,
          "OUTPUT_EXISTS",
          8,
        );
      }
    }
  }

  const bundle = await bundleFactory(input);
  const browser = await launchBrowser(options.browserExecutable);
  let browserResult: BrowserExportResult;
  try {
    const context = await browser.newContext();
    await context.route(/^https?:\/\//, (route) => route.abort("blockedbyclient"));
    await context.routeWebSocket(/.*/, (route) => route.close({ code: 1008, reason: "Network access is disabled." }));
    const page = await context.newPage();
    await page.setContent("<!doctype html><html><body></body></html>");
    await page.addScriptTag({ content: bundle });
    browserResult = await page.evaluate(async (value) => {
      const run = (globalThis as typeof globalThis & {
        __threeportExport?: (options: typeof value) => Promise<BrowserExportResult>;
      }).__threeportExport;
      if (!run) throw new Error("Browser export bridge was not initialized.");
      return run(value);
    }, {
      factory: options.factory,
      metersPerUnit: options.metersPerUnit,
      target: options.target,
    });
    await context.close();
  } catch (error) {
    throw new CliError(
      `The factory could not be executed in the browser.\n${errorMessage(error)}`,
      "FACTORY_EXECUTION_FAILED",
      3,
    );
  } finally {
    await browser.close();
  }

  const colliderIssues = options.target === "unity" ? auditColliders(browserResult.runtime.colliders) : [];
  const blockers = [...browserResult.issues, ...colliderIssues].filter((item) => item.severity === "error");
  if (blockers.length > 0 || !browserResult.glbBase64) {
    throw new CliError(
      `Export blocked:\n${blockers.map(formatIssue).join("\n")}`,
      "EXPORT_BLOCKED",
      5,
      blockers,
    );
  }

  const glb = Buffer.from(browserResult.glbBase64, "base64");
  const validation = await validateGlb(glb, basename(paths.glb));
  const issues = [...browserResult.issues, ...colliderIssues, ...judge(await measureGlb(glb))];

  const tempDir = await mkdtemp(join(outputDir, ".threeport-"));
  try {
    const tempGlb = join(tempDir, basename(paths.glb));
    await writeFile(tempGlb, glb);
    let blender: Record<string, unknown>;
    try {
      blender = options.blenderExecutable
        ? await validateWithBlender(resolve(options.blenderExecutable), tempGlb, tempDir)
        : { status: "not-run" };
    } catch (error) {
      throw error instanceof CliError
        ? error
        : new CliError(`Blender validation failed.\n${errorMessage(error)}`, "BLENDER_VALIDATION_FAILED", 7);
    }

    const generatedAt = new Date().toISOString();
    const source = { input, factory: options.factory };
    const asset = {
      schemaVersion: "0.1",
      generatedAt,
      source,
      target: options.target,
      coordinates: {
        handedness: "right",
        upAxis: "Y",
        unit: "meter",
        metersPerSourceUnit: options.metersPerUnit,
      },
      runtime: browserResult.runtime,
    };
    const warningCount = issues.filter((item) => item.severity === "warning").length
      + validation.issues.numWarnings;
    const report = {
      schemaVersion: "0.1",
      generatedAt,
      status: warningCount > 0 ? "warning" : "pass",
      target: options.target,
      source,
      outputs: paths,
      artifact: {
        file: basename(paths.glb),
        bytes: glb.byteLength,
        sha256: createHash("sha256").update(glb).digest("hex"),
      },
      audit: browserResult.audit,
      issues,
      validation: {
        gltf: gltfSummary(validation),
        blender,
      },
    };

    const tempAsset = join(tempDir, basename(paths.asset));
    const tempReport = join(tempDir, basename(paths.report));
    await writeFile(tempAsset, `${JSON.stringify(asset, null, 2)}\n`, "utf8");
    await writeFile(tempReport, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    await commitOutputs([
      [tempGlb, paths.glb],
      [tempAsset, paths.asset],
      [tempReport, paths.report],
    ], tempDir, options.overwrite);

    if (options.json) {
      console.log(JSON.stringify(report));
    } else {
      const audit = browserResult.audit;
      const size = audit.boundsSourceUnits.map((value) => value * options.metersPerUnit);
      console.log(`threeport: ${report.status} — ${audit.meshes} ${audit.meshes === 1 ? "mesh" : "meshes"}, ${audit.triangles} triangles, ${audit.textures} ${audit.textures === 1 ? "texture" : "textures"}`);
      console.log(`Size:    ${size.map(formatNumber).join(" × ")} m (${options.metersPerUnit} m per source unit)`);
      console.log(`GLB:     ${paths.glb}`);
      console.log(`Asset:   ${paths.asset}`);
      console.log(`Report:  ${paths.report}`);
      console.log(`Checks:  glTF pass; Blender ${String(blender.status)}`);
      for (const item of issues.slice(0, 3)) {
        console.log(`Warning: ${item.code} — ${item.message}`);
        if (item.fix) console.log(`Fix:     ${item.fix}`);
      }
      if (options.target === "unity") {
        console.log("Next:    Copy the GLB + asset JSON + report JSON into Unity Assets/, select the GLB, then run Assets → threeport → Build Unity Prefab from GLB.");
      } else if (options.target === "blender" && blender.status === "not-run") {
        console.log("Next:    Pass --blender-executable to prove a real Blender import instead of profile-only validation.");
      }
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function doctor(options: DoctorOptions): Promise<void> {
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  if (nodeMajor < 22) {
    throw new CliError(`Node ${process.version} is unsupported. Install Node 22 or newer.`, "NODE_VERSION_UNSUPPORTED", 2);
  }
  const browser = await launchBrowser(options.browserExecutable);
  const browserInfo = { status: "pass", name: browser.browserType().name(), version: browser.version() };
  await browser.close();

  const blenderCommand = options.blenderExecutable ? resolve(options.blenderExecutable) : "blender";
  let blender: Record<string, unknown> = { status: "not-found", optional: true };
  try {
    const result = await runProcess(blenderCommand, ["--version"], 10_000);
    if (result.code === 0) {
      blender = { status: "pass", version: result.stdout.split("\n")[0]?.trim() || "unknown", executable: blenderCommand };
    } else if (options.blenderExecutable) {
      throw new CliError(`Blender exited with code ${result.code}.\n${result.stderr || result.stdout}`, "BLENDER_UNAVAILABLE", 7);
    }
  } catch (error) {
    if (options.blenderExecutable) {
      throw error instanceof CliError
        ? error
        : new CliError(`Blender could not be launched: ${blenderCommand}\n${errorMessage(error)}`, "BLENDER_UNAVAILABLE", 7);
    }
  }

  const result = {
    schemaVersion: "0.1",
    status: "pass",
    node: { status: "pass", version: process.version },
    browser: browserInfo,
    blender,
  };
  if (options.json) {
    console.log(JSON.stringify(result));
  } else {
    console.log(`Node:    pass (${process.version})`);
    console.log(`Browser: pass (${browserInfo.name} ${browserInfo.version})`);
    console.log(`Blender: ${blender.status}${blender.status === "not-found" ? " (optional; pass --blender-executable to check it)" : ` (${String(blender.version)})`}`);
  }
}

async function bundleFactory(input: string): Promise<string> {
  const browserRuntime = fileURLToPath(new URL("./browser.js", import.meta.url));
  const plugin: Plugin = {
    name: "threeport-input",
    setup(builder) {
      builder.onResolve({ filter: /^threeport:model$/ }, () => ({ path: input }));
      builder.onResolve({ filter: /^threeport:browser$/ }, () => ({ path: browserRuntime }));
      builder.onResolve({ filter: /^three(?:\/.*)?$/ }, (args) => ({ path: require.resolve(args.path) }));
    },
  };
  try {
    const result = await build({
      stdin: {
        contents: [
          'import * as model from "threeport:model";',
          'import { exportScene } from "threeport:browser";',
          "globalThis.__threeportExport = (options) => exportScene(model[options.factory], options, Object.keys(model).filter((key) => typeof model[key] === 'function'));",
        ].join("\n"),
        loader: "js",
        resolveDir: dirname(input),
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      target: "es2022",
      write: false,
      plugins: [plugin],
      logLevel: "silent",
    });
    const output = result.outputFiles[0];
    if (!output) throw new Error("esbuild produced no browser bundle.");
    return output.text;
  } catch (error) {
    const messages = isBuildFailure(error)
      ? (await formatMessages(error.errors, { kind: "error", color: false })).join("\n")
      : errorMessage(error);
    throw new CliError(
      `The input module could not be bundled for a browser. Node-only imports such as fs are not supported.\n${messages}`,
      "BUNDLE_FAILED",
      3,
    );
  }
}

async function launchBrowser(executablePath?: string): Promise<Browser> {
  if (executablePath) {
    try {
      return await chromium.launch({ headless: true, executablePath: resolve(executablePath) });
    } catch (error) {
      throw new CliError(`Browser could not be launched: ${resolve(executablePath)}\n${errorMessage(error)}`, "BROWSER_UNAVAILABLE", 4);
    }
  }

  const attempts = [
    () => chromium.launch({ headless: true }),
    () => chromium.launch({ headless: true, channel: "msedge" }),
    () => chromium.launch({ headless: true, channel: "chrome" }),
  ];
  const errors: string[] = [];
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (error) {
      errors.push(errorMessage(error).split("\n")[0] ?? errorMessage(error));
    }
  }
  throw new CliError(
    `No Chromium browser was found. Run 'npx playwright-core install chromium' or pass --browser-executable.\nTried Playwright Chromium, Microsoft Edge, and Google Chrome.\n${errors.join("\n")}`,
    "BROWSER_UNAVAILABLE",
    4,
  );
}

async function validateWithBlender(executable: string, glb: string, tempDir: string): Promise<Record<string, unknown>> {
  const executableStat = await stat(executable).catch(() => undefined);
  if (!executableStat?.isFile()) throw new CliError(`Blender executable not found: ${executable}`, "BLENDER_UNAVAILABLE", 7);
  const script = fileURLToPath(new URL("../scripts/blender_validate.py", import.meta.url));
  const output = join(tempDir, "blender-result.json");
  const result = await runProcess(executable, [
    "--background",
    "--factory-startup",
    "--python",
    script,
    "--",
    "--input",
    glb,
    "--output",
    output,
  ], 120_000);
  if (result.code !== 0) {
    throw new CliError(`Blender validation failed with exit code ${result.code}.\n${result.stderr || result.stdout}`, "BLENDER_VALIDATION_FAILED", 7);
  }
  return JSON.parse(await readFile(output, "utf8")) as Record<string, unknown>;
}

async function commitOutputs(pairs: Array<[string, string]>, tempDir: string, overwrite: boolean): Promise<void> {
  const backups: Array<[string, string]> = [];
  const committed: string[] = [];
  try {
    if (overwrite) {
      for (const [, destination] of pairs) {
        if (!(await exists(destination))) continue;
        const backup = join(tempDir, `backup-${basename(destination)}`);
        await rename(destination, backup);
        backups.push([backup, destination]);
      }
    }
    for (const [source, destination] of pairs) {
      await rename(source, destination);
      committed.push(destination);
    }
  } catch (error) {
    const restoreErrors: string[] = [];
    for (const destination of committed.reverse()) {
      await rm(destination, { force: true }).catch((restoreError) => restoreErrors.push(errorMessage(restoreError)));
    }
    for (const [backup, destination] of backups.reverse()) {
      await rename(backup, destination).catch((restoreError) => restoreErrors.push(errorMessage(restoreError)));
    }
    throw new CliError(
      `Could not finalize the output set; partial new files were removed${restoreErrors.length ? `, but restore also failed: ${restoreErrors.join("; ")}` : ""}.\n${errorMessage(error)}`,
      "OUTPUT_WRITE_FAILED",
      1,
    );
  }
}

function runProcess(command: string, args: string[], timeoutMs: number): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolveProcess, rejectProcess) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    const timeout = setTimeout(() => child.kill(), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timeout);
      rejectProcess(error);
    });
    child.on("close", (code) => {
      clearTimeout(timeout);
      resolveProcess({ code, stdout, stderr });
    });
  });
}

function parseArgs(args: string[]): Options {
  const command = args.shift();
  if (command !== "export") throw usageError(`Unknown command '${command ?? ""}'. Use export, check, or doctor.`);
  const input = args.shift();
  if (!input || input.startsWith("--")) throw usageError("export requires an input .ts or .js module.");
  const { values, switches } = parseFlags(args, new Set([
    "--factory", "--target", "--out-dir", "--name", "--meters-per-unit",
    "--browser-executable", "--blender-executable",
  ]), new Set(["--overwrite", "--json"]));

  const target = values.get("--target") ?? "unity";
  if (!(["portable", "unity", "blender"] as string[]).includes(target)) {
    throw usageError("--target must be portable, unity, or blender.");
  }
  const metersPerUnit = Number(values.get("--meters-per-unit") ?? "1");
  if (!Number.isFinite(metersPerUnit) || metersPerUnit <= 0) {
    throw usageError("--meters-per-unit must be a positive number.");
  }
  const name = values.get("--name") ?? basename(input, extname(input));
  if (!name || basename(name) !== name || name === "." || name === "..") {
    throw usageError("--name must be a plain file name without path separators.");
  }

  return {
    input,
    factory: values.get("--factory") ?? "createModel",
    target: target as Target,
    outDir: values.get("--out-dir") ?? "threeport-out",
    name,
    metersPerUnit,
    ...(values.get("--browser-executable") ? { browserExecutable: values.get("--browser-executable") } : {}),
    ...(values.get("--blender-executable") ? { blenderExecutable: values.get("--blender-executable") } : {}),
    overwrite: switches.has("--overwrite"),
    json: switches.has("--json"),
  };
}

function parseCheckArgs(args: string[]): CheckOptions {
  const input = args.shift();
  if (!input || input.startsWith("--")) throw usageError("check requires an input .glb file.");
  const { values, switches } = parseFlags(args, new Set(["--rules"]), new Set(["--json"]));
  const rules = values.get("--rules");
  return { input, ...(rules ? { rules } : {}), json: switches.has("--json") };
}

function parseDoctorArgs(args: string[]): DoctorOptions {
  const { values, switches } = parseFlags(
    args,
    new Set(["--browser-executable", "--blender-executable"]),
    new Set(["--json"]),
  );
  return {
    ...(values.get("--browser-executable") ? { browserExecutable: values.get("--browser-executable") } : {}),
    ...(values.get("--blender-executable") ? { blenderExecutable: values.get("--blender-executable") } : {}),
    json: switches.has("--json"),
  };
}

function parseFlags(args: string[], valueFlags: Set<string>, booleanFlags: Set<string>): { values: Map<string, string>; switches: Set<string> } {
  const values = new Map<string, string>();
  const switches = new Set<string>();
  while (args.length > 0) {
    const flag = args.shift();
    if (!flag?.startsWith("--")) throw usageError(`Expected an option, received '${flag ?? ""}'.`);
    if (booleanFlags.has(flag)) {
      if (switches.has(flag)) throw usageError(`Duplicate option: ${flag}`);
      switches.add(flag);
      continue;
    }
    if (!valueFlags.has(flag)) throw usageError(`Unknown option: ${flag}`);
    const value = args.shift();
    if (!value || value.startsWith("--")) throw usageError(`${flag} requires a value.`);
    if (values.has(flag)) throw usageError(`Duplicate option: ${flag}`);
    values.set(flag, value);
  }
  return { values, switches };
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(() => true, () => false);
}

function usageError(message: string): CliError {
  return new CliError(message, "USAGE_ERROR", 2);
}

function formatIssue(item: Issue): string {
  return `- ${item.code}: ${item.message}${item.fix ? ` Fix: ${item.fix}` : ""}`;
}

function formatNumber(value: number): string {
  return Number.isFinite(value) ? Number(value.toPrecision(4)).toString() : "unknown";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isBuildFailure(error: unknown): error is { errors: Message[] } {
  return typeof error === "object" && error !== null && "errors" in error && Array.isArray((error as { errors: unknown }).errors);
}

function help(): string {
  return `threeport ${VERSION} — loss-aware Three.js game-asset handoff

Usage:
  threeport export <module.ts> [options]
  threeport check <model.glb> [options]
  threeport doctor [options]

Export options:
  --factory <name>              Exported factory name (default: createModel)
  --target <unity|blender|portable>  Compatibility profile (default: unity)
  --out-dir <path>              Output directory (default: threeport-out)
  --name <name>                 Output base name (default: input file name)
  --meters-per-unit <number>    Physical scale calibration (default: 1)
  --browser-executable <path>   Chrome/Edge/Chromium executable
  --blender-executable <path>   Also perform a real Blender background import
  --overwrite                   Replace the complete existing output set
  --json                        Print one JSON result to stdout

Check options:
  --rules <rules.json>          Project rules for size, pivot, limits, and colliders
  --json                        Print one JSON result to stdout

Global options:
  --help                        Show this help
  --version                     Show the CLI version

The input module is executable code. Use only trusted local files.`;
}

main().catch((error: unknown) => {
  const failure = error instanceof CliError
    ? error
    : new CliError(errorMessage(error), "UNEXPECTED_ERROR", 1);
  if (process.argv.includes("--json")) {
    const args = process.argv.slice(2);
    const factoryIndex = args.indexOf("--factory");
    const input = args[0] === "export" && args[1] && !args[1].startsWith("--") ? resolve(args[1]) : null;
    console.log(JSON.stringify({
      schemaVersion: "0.1",
      status: "error",
      source: args[0] === "export"
        ? { input, factory: factoryIndex >= 0 ? args[factoryIndex + 1] ?? null : "createModel" }
        : args[0] === "check" && args[1] && !args[1].startsWith("--") ? { input: resolve(args[1]) } : null,
      error: { code: failure.code, message: failure.message, exitCode: failure.exitCode },
      issues: failure.issues.length > 0
        ? failure.issues
        : [{ severity: "error", code: failure.code, message: failure.message }],
      validation: { gltf: null, blender: { status: "not-run" } },
    }));
  } else {
    console.error(`threeport [${failure.code}]: ${failure.message}`);
  }
  process.exitCode = failure.exitCode;
});
