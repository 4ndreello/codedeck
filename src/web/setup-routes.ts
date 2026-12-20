import type { IncomingMessage, ServerResponse } from "node:http";
import type { DriverRegistry } from "../core/driver.js";
import { REASONING_EFFORTS } from "../core/driver.js";
import { CATALOG_DISCOVERY_TIMEOUT_MS, getBatchModels, type BatchModelsOptions, type BatchModelsResult } from "../core/models.js";
import { isAgentId, type AgentId } from "../core/session.js";
import { ROLES, type Role } from "../core/roles.js";
import {
  DEFAULT_CONFIG,
  MAX_ROLE_TIERS,
  readConfigForSetup,
  saveConfig,
  serializeConfig,
  type RoleBinding,
  type RoleTier,
  type CodedeckConfig,
  type SetupConfigRead,
} from "../config/config.js";
import { isOrchestratorMode } from "../config/orchestrator-mode.js";
import {
  buildSetupPlan,
  catalogContains,
  validateBindings,
  type BindingValidation,
  type SetupBinding,
  type SetupEnvelope,
  type SetupSelection,
} from "../config/setup.js";
import { getPaths } from "../config/paths.js";
import { getRegistry } from "../drivers/registry.js";
import { renderSetupPage } from "./setup-page.js";
import type { WebPageLink } from "./brand.js";
import type { WebRoute } from "./server.js";

const MAX_SETUP_BODY_BYTES = 64 * 1024;
const MODEL_PATTERN = /^[^\p{White_Space}\p{Cc}\p{Cf}=]+$/u;

export interface SetupRoutesDependencies {
  pages?: WebPageLink[];
  readConfig?: () => SetupConfigRead;
  saveConfig?: (config: CodedeckConfig) => void | boolean;
  registry?: DriverRegistry;
  getBatchModels?: (options: BatchModelsOptions) => Promise<BatchModelsResult>;
  configPath?: () => string;
}

interface LoadedSetup {
  read: SetupConfigRead;
  current: CodedeckConfig;
  state: BuiltSetupState;
}

interface ReadProblem {
  read: SetupConfigRead;
  code: 14 | 15;
  message: string;
}

type ReadResult = { loaded: LoadedSetup } | { problem: ReadProblem };

export interface BuiltSetupState {
  target: { kind: "global" };
  bindings: Partial<Record<Role, RoleBinding>>;
  efforts: Partial<Record<Role, string>>;
  orchestrator?: CodedeckConfig["orchestrator"];
  sandbox?: CodedeckConfig["defaultSandbox"];
  autocompact?: CodedeckConfig["autocompact"];
}

interface ParsedBody {
  ok: boolean;
  value?: unknown;
  message?: string;
}

function jsonResponse(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function currentConfigPath(dependencies: SetupRoutesDependencies): string {
  return dependencies.configPath?.() ?? getPaths().configFile;
}

function setupReadProblem(
  read: SetupConfigRead,
  dependencies: SetupRoutesDependencies,
  thrown?: unknown,
): ReadProblem | undefined {
  if (thrown !== undefined) {
    const error = thrown instanceof Error ? thrown : new Error(String(thrown));
    return {
      read: {
        status: "invalid",
        source: "none",
        path: currentConfigPath(dependencies),
        config: null,
        raw: null,
        message: error.message,
        readError: error,
      },
      code: 15,
      message: `Cannot save config "${currentConfigPath(dependencies)}": ${error.message}.`,
    };
  }
  if (read.status !== "invalid") return undefined;
  if (read.readError) {
    return {
      read,
      code: 15,
      message: `Cannot save config "${currentConfigPath(dependencies)}": ${read.message ?? read.readError.message}.`,
    };
  }
  return {
    read,
    code: 14,
    message: read.message ?? `Config file "${read.path}" contains invalid JSON; no changes were written. Repair or move it and retry.`,
  };
}

export function buildSetupState(read: SetupConfigRead): BuiltSetupState {
  if (read.status === "invalid") {
    throw new Error(read.message ?? `Config file "${read.path}" could not be read.`);
  }
  const current: CodedeckConfig = { ...DEFAULT_CONFIG, ...(read.config ?? {}) };
  const bindings = sanitizeSetupBindings(current.agents);
  const efforts = Object.fromEntries(ROLES.flatMap((role) => {
    const effort = bindings[role]?.effort;
    return effort === undefined ? [] : [[role, effort]];
  })) as Partial<Record<Role, string>>;
  return {
    target: { kind: "global" },
    bindings,
    efforts,
    ...(current.orchestrator === undefined ? {} : { orchestrator: current.orchestrator }),
    ...(current.defaultSandbox === undefined ? {} : { sandbox: current.defaultSandbox }),
    ...(current.autocompact === undefined ? {} : { autocompact: current.autocompact }),
  };
}

function setupFallbackTier(value: unknown): RoleTier | undefined {
  if (
    !isObject(value) ||
    !isAgentId(value.harness) ||
    typeof value.model !== "string" ||
    value.model.trim() === ""
  ) {
    return undefined;
  }
  const effort = typeof value.effort === "string" && (REASONING_EFFORTS as readonly string[]).includes(value.effort)
    ? value.effort as RoleTier["effort"]
    : undefined;
  return {
    harness: value.harness,
    model: value.model,
    ...(effort === undefined ? {} : { effort }),
  };
}

// The file behind this state is hand-editable JSON. Expose only fallback
// entries that resolve to a real tier, the same rule resolveRoleTiers applies,
// so the page never reads `harness` from a null or a string.
function sanitizeSetupBindings(
  agents: Partial<Record<Role, RoleBinding>> | undefined,
): Partial<Record<Role, RoleBinding>> {
  if (!isObject(agents)) return {};
  return Object.fromEntries(
    Object.entries(agents)
      .filter(([, binding]) => isObject(binding))
      .map(([role, binding]) => {
        if (!Array.isArray(binding.fallbacks)) return [role, binding];
        const fallbacks = binding.fallbacks.flatMap((entry) => setupFallbackTier(entry) ?? []);
        return [role, { ...binding, fallbacks }];
      }),
  ) as Partial<Record<Role, RoleBinding>>;
}

function readAndResolve(dependencies: SetupRoutesDependencies): ReadResult {
  let read: SetupConfigRead;
  try {
    read = (dependencies.readConfig ?? readConfigForSetup)();
  } catch (error) {
    const problem = setupReadProblem({
      status: "invalid",
      source: "none",
      path: currentConfigPath(dependencies),
      config: null,
      raw: null,
      message: errorMessage(error),
    }, dependencies, error);
    return { problem: problem! };
  }

  const problem = setupReadProblem(read, dependencies);
  if (problem) return { problem };

  const current: CodedeckConfig = { ...DEFAULT_CONFIG, ...(read.config ?? {}) };
  try {
    const state = buildSetupState(read);
    return { loaded: { read, current, state } };
  } catch (error) {
    return {
      problem: {
        read,
        code: 14,
        message: errorMessage(error),
      },
    };
  }
}

function configValidation(read: SetupConfigRead): SetupEnvelope["validacoes"]["config"] {
  return {
    status: read.status,
    source: read.source,
    path: read.path,
    message: read.status === "invalid" ? read.message : null,
  };
}

function noCatalog(): SetupEnvelope["validacoes"]["catalogo"] {
  return { status: "not-needed", source: "none", ageMs: null, message: null };
}

function catalogValidation(
  catalog: BatchModelsResult | undefined,
  message: string | null,
): SetupEnvelope["validacoes"]["catalogo"] {
  if (!catalog) return noCatalog();
  return {
    status: catalog.status,
    source: catalog.source,
    ageMs: catalog.ageMs,
    message,
  };
}

function emptyEnvelope(read: SetupConfigRead, code: 14 | 15, message: string): SetupEnvelope {
  return {
    proposta: null,
    validacoes: {
      config: configValidation(read),
      catalogo: noCatalog(),
      bindings: [],
    },
    mudancas: [],
    resultado: { status: "error", code, saved: false, message },
  };
}

function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

function isRoleTier(value: unknown): value is RoleTier {
  if (
    !isObject(value) ||
    !hasOnlyKeys(value, ["harness", "model", "effort"]) ||
    !isAgentId(value.harness) ||
    typeof value.model !== "string" ||
    !MODEL_PATTERN.test(value.model)
  ) {
    return false;
  }
  return value.effort === undefined || (REASONING_EFFORTS as readonly string[]).includes(value.effort as string);
}

function isRoleBinding(value: unknown): value is RoleBinding {
  if (
    !isObject(value) ||
    !hasOnlyKeys(value, ["harness", "model", "effort", "fallbacks"]) ||
    !isAgentId(value.harness) ||
    typeof value.model !== "string" ||
    !MODEL_PATTERN.test(value.model)
  ) {
    return false;
  }
  if (value.effort !== undefined && !(REASONING_EFFORTS as readonly string[]).includes(value.effort as string)) {
    return false;
  }
  if (value.fallbacks !== undefined) {
    if (!Array.isArray(value.fallbacks) || value.fallbacks.some((entry) => !isRoleTier(entry))) {
      return false;
    }
  }
  return true;
}

// A hand-edited config reaches this point as raw JSON, so only entries that
// resolve to a real tier count here, the same rule resolveRoleTiers applies.
function validFallbackTiers(binding: RoleBinding | undefined): RoleTier[] {
  const fallbacks = binding?.fallbacks;
  if (!Array.isArray(fallbacks)) return [];
  return fallbacks.filter(
    (entry): entry is RoleTier =>
      isObject(entry) &&
      isAgentId(entry.harness) &&
      typeof entry.model === "string" &&
      entry.model.trim() !== "",
  );
}

// Validate the tier list the save would produce, not the one the request
// mentions: an omitted `fallbacks` keeps the saved list, and the changed
// primary is part of the order either way.
function validateRoleFallbacks(
  agents: Partial<Record<Role, RoleBinding>>,
  changedRoles: readonly Role[],
): string | undefined {
  const maxFallbacks = MAX_ROLE_TIERS - 1;
  for (const role of changedRoles) {
    const binding = agents[role];
    const fallbacks = validFallbackTiers(binding);
    if (!binding || fallbacks.length === 0) continue;
    if (fallbacks.length > maxFallbacks) {
      return `Role "${role}" allows at most ${MAX_ROLE_TIERS} tiers (${maxFallbacks} fallbacks), got ${fallbacks.length}.`;
    }
    const seen = new Map<string, string>([[`${binding.harness}\0${binding.model}`, "primary"]]);
    for (let index = 0; index < fallbacks.length; index += 1) {
      const entry = fallbacks[index];
      const key = `${entry.harness}\0${entry.model}`;
      const existing = seen.get(key);
      if (existing !== undefined) {
        return `Role "${role}" repeats ${entry.harness}:${entry.model} in fallback #${index + 1} (already used by ${existing}).`;
      }
      seen.set(key, `fallback #${index + 1}`);
    }
  }
  return undefined;
}

export function isSetupSelection(value: unknown): value is SetupSelection {
  if (!isObject(value)) return false;
  const allowedKeys = ["agents", "orchestrator", "sandbox", "autocompact", "offCatalogConfirmed"];
  if (Object.keys(value).some((key) => !allowedKeys.includes(key))) return false;
  if (!isObject(value.agents)) return false;
  if (Object.entries(value.agents).some(([role, binding]) => !isRole(role) || !isRoleBinding(binding))) return false;
  if (value.orchestrator !== undefined) {
    if (!isObject(value.orchestrator) || !hasOnlyKeys(value.orchestrator, ["investigate", "selfWork", "tools", "parallelism"])) {
      return false;
    }
    if (!isOrchestratorMode(value.orchestrator)) return false;
  }
  if (
    value.sandbox !== undefined &&
    value.sandbox !== "workspace-write" &&
    value.sandbox !== "danger-full-access"
  ) return false;
  if (value.autocompact !== undefined) {
    if (!isObject(value.autocompact) || !hasOnlyKeys(value.autocompact, ["enabled"]) || typeof value.autocompact.enabled !== "boolean") {
      return false;
    }
  }
  if (value.offCatalogConfirmed !== undefined) {
    if (!isObject(value.offCatalogConfirmed)) return false;
    if (Object.entries(value.offCatalogConfirmed).some(([role, confirmed]) => !isRole(role) || typeof confirmed !== "boolean")) {
      return false;
    }
  }
  return true;
}

async function readJsonBody(request: IncomingMessage): Promise<ParsedBody> {
  const chunks: Buffer[] = [];
  let size = 0;
  let oversized = false;
  try {
    for await (const chunk of request) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buffer.byteLength;
      if (size > MAX_SETUP_BODY_BYTES) {
        oversized = true;
        continue;
      }
      chunks.push(buffer);
    }
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
  if (oversized) return { ok: false, message: "Setup request body exceeds 64 KiB." };
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown };
  } catch {
    return { ok: false, message: "Setup request body must be valid JSON." };
  }
}

function changedBindings(
  targetBindings: Partial<Record<Role, RoleBinding>> | undefined,
  selection: SetupSelection,
): SetupBinding[] {
  const current = targetBindings ?? {};
  return ROLES.flatMap((role) => {
    const binding = selection.agents[role];
    if (!binding) return [];
    const previous = current[role];
    const entries: SetupBinding[] = [];
    if (previous?.harness !== binding.harness || previous.model !== binding.model) {
      entries.push({ role, binding });
    }
    const previousFallbacks = validFallbackTiers(previous);
    for (const fallback of binding.fallbacks ?? []) {
      const existed = previousFallbacks.some(
        (entry) => entry.harness === fallback.harness && entry.model === fallback.model,
      );
      if (!existed) entries.push({ role, binding: fallback });
    }
    return entries;
  });
}

function catalogFailure(error: unknown): BatchModelsResult {
  return {
    models: [],
    status: "unavailable",
    source: "none",
    ageMs: null,
    discoveryError: errorMessage(error),
    cacheWriteFailed: false,
  };
}

function errorCodeFor(entries: BindingValidation[]): 11 | 12 | 13 | undefined {
  const failed = entries.find((entry) => entry.status !== "accepted");
  if (!failed) return undefined;
  if (failed.status === "harness-unavailable") return 11;
  if (failed.status === "unknown-model") return 12;
  return 13;
}

function bindingMessage(entries: BindingValidation[]): string | undefined {
  return entries.find((entry) => entry.status !== "accepted")?.message;
}

function confirmedOffCatalog(
  entry: BindingValidation,
  selection: SetupSelection,
  catalog: BatchModelsResult,
): boolean {
  if (!selection.offCatalogConfirmed?.[entry.role]) return false;
  if (entry.status !== "unknown-model" && entry.status !== "unverified") return false;
  const harness = catalog.models.find((candidate) => candidate.agent === entry.harness);
  return harness?.available === true && !catalogContains(harness, entry.model);
}

interface BindingValidationResult {
  catalog?: BatchModelsResult;
  entries: BindingValidation[];
  code?: 11 | 12 | 13;
  message: string | null;
}

export function createSetupRoutes(dependencies: SetupRoutesDependencies = {}): WebRoute[] {
  const loadCatalog = dependencies.getBatchModels ?? ((options: BatchModelsOptions) =>
    getBatchModels(dependencies.registry ?? getRegistry(), options));
  let refreshInFlight: Promise<BatchModelsResult> | undefined;

  function refreshCatalog(): Promise<BatchModelsResult> {
    if (refreshInFlight) return refreshInFlight;
    const pending = loadCatalog({ refresh: true, allowNetwork: true, timeoutMs: CATALOG_DISCOVERY_TIMEOUT_MS });
    const inFlight = pending.finally(() => {
      if (refreshInFlight === inFlight) refreshInFlight = undefined;
    });
    refreshInFlight = inFlight;
    return inFlight;
  }

  async function validateChanged(
    bindings: SetupBinding[],
    selection: SetupSelection,
    allowConfirmation: boolean,
  ): Promise<BindingValidationResult> {
    if (bindings.length === 0) return { entries: [], message: null };
    let catalog: BatchModelsResult;
    try {
      catalog = await loadCatalog({
        agents: [...new Set(bindings.map(({ binding }) => binding.harness))] as AgentId[],
        allowNetwork: false,
      });
    } catch (error) {
      catalog = catalogFailure(error);
    }
    const validation = validateBindings(bindings, catalog);
    const entries = validation.entries.map((entry) =>
      allowConfirmation && confirmedOffCatalog(entry, selection, catalog)
        ? { ...entry, status: "accepted" as const, message: "" }
        : entry,
    );
    const code = errorCodeFor(entries);
    const message = bindingMessage(entries) ?? validation.message;
    return { catalog, entries, code, message };
  }

  function method(request: IncomingMessage, response: ServerResponse, expected: string): boolean {
    if (request.method === expected) return true;
    response.writeHead(405, { Allow: expected, "content-type": "text/plain; charset=utf-8" });
    response.end("method not allowed");
    return false;
  }

  function page(_request: IncomingMessage, response: ServerResponse): void {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(renderSetupPage({ pages: dependencies.pages ?? [{ label: "Setup", path: "/setup" }] }));
  }

  function stateRoute(_request: IncomingMessage, response: ServerResponse): void {
    const result = readAndResolve(dependencies);
    if ("problem" in result) {
      jsonResponse(response, 500, { error: result.problem.message, code: result.problem.code });
      return;
    }
    const { read, state } = result.loaded;
    jsonResponse(response, 200, {
      config: { status: read.status, source: read.source, path: read.path },
      target: state.target,
      bindings: state.bindings,
      efforts: state.efforts,
      ...(state.orchestrator === undefined ? {} : { orchestrator: state.orchestrator }),
      ...(state.sandbox === undefined ? {} : { sandbox: state.sandbox }),
      ...(state.autocompact === undefined ? {} : { autocompact: state.autocompact }),
    });
  }

  async function catalogRoute(_request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      const catalog = await loadCatalog({ allowNetwork: false });
      jsonResponse(response, 200, catalog);
    } catch (error) {
      jsonResponse(response, 500, { error: errorMessage(error) });
    }
  }

  async function refreshRoute(_request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      jsonResponse(response, 200, await refreshCatalog());
    } catch (error) {
      jsonResponse(response, 500, { error: errorMessage(error) });
    }
  }

  async function mutationRoute(
    request: IncomingMessage,
    response: ServerResponse,
    dryRun: boolean,
  ): Promise<void> {
    const body = await readJsonBody(request);
    if (!body.ok || !isSetupSelection(body.value)) {
      jsonResponse(response, 400, { error: body.message ?? "Setup request body has an invalid shape." });
      return;
    }
    const selection = body.value;
    const result = readAndResolve(dependencies);
    if ("problem" in result) {
      jsonResponse(response, 500, emptyEnvelope(result.problem.read, result.problem.code, result.problem.message));
      return;
    }

    const { read, current } = result.loaded;
    const plan = buildSetupPlan(current, selection);
    const fallbackError = validateRoleFallbacks(
      plan.proposedConfig.agents ?? {},
      ROLES.filter((role) => selection.agents[role] !== undefined),
    );
    if (fallbackError !== undefined) {
      jsonResponse(response, 422, {
        proposta: plan.proposedConfig,
        validacoes: {
          config: configValidation(read),
          catalogo: noCatalog(),
          bindings: [],
        },
        mudancas: plan.diff,
        resultado: { status: "error", code: 10, saved: false, message: fallbackError },
      } satisfies SetupEnvelope);
      return;
    }
    const changed = changedBindings(current.agents, selection);
    let validation: BindingValidationResult;
    try {
      validation = await validateChanged(changed, selection, !dryRun);
    } catch (error) {
      validation = {
        catalog: catalogFailure(error),
        entries: changed.map(({ role, binding }) => ({
          role,
          harness: binding.harness,
          model: binding.model,
          status: "unverified",
          message: errorMessage(error),
        })),
        code: 13,
        message: errorMessage(error),
      };
    }
    const validations: SetupEnvelope["validacoes"] = {
      config: configValidation(read),
      catalogo: catalogValidation(validation.catalog, validation.message),
      bindings: validation.entries,
    };

    if (validation.code !== undefined) {
      const failed = bindingMessage(validation.entries) ?? validation.message ?? "Setup validation failed.";
      jsonResponse(response, 422, {
        proposta: plan.proposedConfig,
        validacoes: validations,
        mudancas: plan.diff,
        resultado: { status: "error", code: validation.code, saved: false, message: failed },
      } satisfies SetupEnvelope);
      return;
    }

    if (plan.diff.length === 0) {
      jsonResponse(response, 200, {
        proposta: plan.proposedConfig,
        validacoes: validations,
        mudancas: plan.diff,
        resultado: { status: "unchanged", code: 0, saved: false, message: "Configuration unchanged." },
      } satisfies SetupEnvelope);
      return;
    }

    if (dryRun) {
      jsonResponse(response, 200, {
        proposta: plan.proposedConfig,
        validacoes: validations,
        mudancas: plan.diff,
        resultado: { status: "dry-run", code: 0, saved: false, message: "Dry run; configuration not written." },
      } satisfies SetupEnvelope);
      return;
    }

    const serialized = serializeConfig(plan.proposedConfig);
    if (read.source === "canonical" && read.raw === serialized) {
      jsonResponse(response, 200, {
        proposta: plan.proposedConfig,
        validacoes: validations,
        mudancas: [],
        resultado: { status: "unchanged", code: 0, saved: false, message: "Configuration unchanged." },
      } satisfies SetupEnvelope);
      return;
    }

    try {
      const saved = (dependencies.saveConfig ?? saveConfig)(plan.proposedConfig);
      if (saved === false) {
        jsonResponse(response, 200, {
          proposta: plan.proposedConfig,
          validacoes: validations,
          mudancas: [],
          resultado: { status: "unchanged", code: 0, saved: false, message: "Configuration unchanged." },
        } satisfies SetupEnvelope);
        return;
      }
    } catch (error) {
      const message = `Cannot save config "${currentConfigPath(dependencies)}": ${errorMessage(error)}.`;
      jsonResponse(response, 500, {
        proposta: plan.proposedConfig,
        validacoes: validations,
        mudancas: plan.diff,
        resultado: { status: "error", code: 15, saved: false, message },
      } satisfies SetupEnvelope);
      return;
    }

    jsonResponse(response, 200, {
      proposta: plan.proposedConfig,
      validacoes: validations,
      mudancas: plan.diff,
      resultado: { status: "applied", code: 0, saved: true, message: "Configuration saved." },
    } satisfies SetupEnvelope);
  }

  const route = (
    path: string,
    kind: WebRoute["kind"],
    handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
    label?: string,
  ): WebRoute => ({ path, kind, handler, ...(label === undefined ? {} : { label }) });

  return [
    route("/setup", "page", page, "Setup"),
    route("/api/setup/state", "api", (request, response) => {
      if (method(request, response, "GET")) stateRoute(request, response);
    }),
    route("/api/setup/catalog", "api", (request, response) => {
      if (method(request, response, "GET")) return catalogRoute(request, response);
    }),
    route("/api/setup/catalog/refresh", "api", (request, response) => {
      if (method(request, response, "POST")) return refreshRoute(request, response);
    }),
    route("/api/setup/dry-run", "api", (request, response) => {
      if (method(request, response, "POST")) return mutationRoute(request, response, true);
    }),
    route("/api/setup/apply", "api", (request, response) => {
      if (method(request, response, "POST")) return mutationRoute(request, response, false);
    }),
  ];
}
