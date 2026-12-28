import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { REASONING_EFFORTS } from "../src/core/driver.js";
import { ROLES, type Role } from "../src/core/roles.js";
import { AGENT_IDS } from "../src/core/session.js";
import type { BatchModelsResult } from "../src/core/models.js";
import { ORCHESTRATOR_PRESETS } from "../src/config/orchestrator-mode.js";
import type { CodedeckConfig, RoleBinding } from "../src/config/config.js";
import { buildSetupPlan } from "../src/config/setup.js";
import { buildSetupState } from "../src/web/setup-routes.js";
import {
  buildSetupSelection,
  createSetupPageController,
  findDuplicateTierRows,
  SETUP_PAGE,
  SETUP_POLICY_AXES,
  SETUP_ROLE_ORDER,
  SETUP_SESSION_EXPIRED_MESSAGE,
  type SetupPageDocument,
  type SetupPageElement,
  type SetupPageEvent,
  type SetupPageFetchInit,
  type SetupPageFormValues,
  type SetupPageResponse,
  type SetupPageControllerOptions,
  type SetupPageTargetState,
} from "../src/web/setup-page.js";

function form(overrides: Partial<SetupPageFormValues> = {}): SetupPageFormValues {
  return {
    roles: Object.fromEntries(ROLES.map((role) => [role, { skip: true, binding: "", effort: "keep" }])),
    orchestrator: "skip",
    investigate: "none",
    selfWork: "none",
    tools: "dispatch",
    parallelism: "",
    sandbox: "skip",
    autocompact: "skip",
    ...overrides,
  };
}

function build(values: SetupPageFormValues, bindings: Partial<Record<Role, RoleBinding>>) {
  return buildSetupSelection(values, bindings, {
    roles: ROLES,
    efforts: REASONING_EFFORTS,
    presets: ORCHESTRATOR_PRESETS,
  });
}

function response(payload: unknown, status = 200): SetupPageResponse {
  return { status, ok: status >= 200 && status < 300, json: async () => payload };
}

type FakeElement = SetupPageElement & { attributes: Map<string, string> };

function fakeDocument(): {
  document: SetupPageDocument;
  elements: Map<string, FakeElement>;
  el(id: string): FakeElement;
  click(attributes: Record<string, string>): void;
} {
  const elements = new Map<string, FakeElement>();
  let clickHandler: ((event?: SetupPageEvent) => void) | undefined;
  const document: SetupPageDocument = {
    addEventListener(name, callback) {
      if (name === "click") clickHandler = callback;
    },
    getElementById(id) {
      let element = elements.get(id);
      if (!element) {
        const attributes = new Map<string, string>();
        element = {
          attributes,
          value: "",
          checked: false,
          disabled: false,
          hidden: false,
          textContent: "",
          innerHTML: "",
          className: "",
          style: {},
          setAttribute(name, value) {
            attributes.set(name, value);
          },
        };
        elements.set(id, element);
      }
      return element;
    },
  };
  return {
    document, elements, el: (id) => document.getElementById(id) as FakeElement,
    click(attributes) {
      clickHandler?.({ target: { closest: () => ({ getAttribute: (name: string) => attributes[name] ?? null }) } });
    },
  };
}

const CATALOG: BatchModelsResult = {
  models: [
    {
      agent: "claude",
      available: true,
      providers: [{
        provider: "anthropic",
        models: [
          { id: "claude-sonnet-5", name: "Claude Sonnet 5", provider: "anthropic", reasoningEfforts: ["low", "medium", "high"] },
          { id: "claude-opus-5-5", name: "Claude Opus 5.5", provider: "anthropic" },
        ],
      }],
    },
    {
      agent: "codex",
      available: true,
      providers: [{ provider: "openai", models: [{ id: "gpt-known", name: "GPT Known", provider: "openai" }] }],
    },
    {
      agent: "opencode",
      available: true,
      providers: [{
        provider: "x",
        models: [
          { id: "qwen", name: "Qwen", provider: "x" },
          { id: "deepseek-fast", name: "DeepSeek Fast", provider: "x", reasoningEfforts: ["low", "high", "max"] },
          { id: "big-pickle", name: "Big Pickle", provider: "x", reasoningEfforts: [] },
        ],
      }],
    },
    { agent: "omp", available: false, error: "not installed", providers: [] },
  ],
  status: "fresh",
  source: "cache",
  ageMs: 5 * 60_000,
  cacheWriteFailed: false,
};

const STATE: SetupPageTargetState = {
  config: { status: "ok", source: "global", path: "/home/me/.config/codedeck/config.json" },
  target: { kind: "global" },
  bindings: {
    orchestrator: { harness: "opencode", model: "qwen" },
    reviewer: { harness: "claude", model: "claude-sonnet-5", effort: "high" },
  },
  efforts: { reviewer: "high" },
  orchestrator: { ...ORCHESTRATOR_PRESETS.balanced },
  sandbox: "workspace-write",
  autocompact: { enabled: false },
};

type Handler = (path: string, init?: SetupPageFetchInit) => SetupPageResponse | Promise<SetupPageResponse> | undefined;

function makeController(overrides: Partial<SetupPageControllerOptions> = {}, handler: Handler = () => undefined, state = STATE) {
  const fake = fakeDocument();
  const posts: Array<{ path: string; body: Record<string, unknown> }> = [];
  const fetcher: SetupPageControllerOptions["fetcher"] = async (path, init) => {
    if (init?.method === "POST") posts.push({ path, body: JSON.parse(init.body ?? "{}") });
    const handled = await handler(path, init);
    if (handled) return handled;
    if (path === "/api/setup/state") return response(state);
    if (path === "/api/setup/catalog") return response(CATALOG);
    return response({ error: `unexpected ${path}` }, 500);
  };
  const controller = createSetupPageController({
    fetcher,
    buildSelection: (values, bindings) => build(values, bindings),
    roles: SETUP_ROLE_ORDER,
    presets: ORCHESTRATOR_PRESETS,
    efforts: REASONING_EFFORTS,
    harnesses: AGENT_IDS,
    axes: SETUP_POLICY_AXES,
    expiredMessage: SETUP_SESSION_EXPIRED_MESSAGE,
    document: fake.document,
    ...overrides,
  });
  return { controller, posts, ...fake };
}

async function startedController(...args: Parameters<typeof makeController>) {
  const fixture = makeController(...args);
  await fixture.controller.start();
  return fixture;
}

function dryRunEnvelope(overrides: Record<string, unknown> = {}) {
  return {
    proposta: { agents: { ...STATE.bindings, reviewer: { harness: "claude", model: "claude-sonnet-5", effort: "low" } }, orchestrator: STATE.orchestrator, defaultSandbox: "workspace-write", autocompact: { enabled: false } },
    validacoes: {
      config: { status: "ok", message: null },
      catalogo: { status: "fresh", message: null },
      bindings: [{ role: "reviewer", harness: "claude", model: "claude-sonnet-5", status: "accepted", message: "" }],
    },
    mudancas: [{ path: "/agents/reviewer/effort", beforePresent: true, before: "high", afterPresent: true, after: "low" }],
    resultado: { status: "dry-run", code: 0, saved: false, message: "Dry run only, no changes were written." },
    ...overrides,
  };
}

describe("setup page markup", () => {
  it("renders the roster, the policy comparison, runtime controls, and the review drawer", () => {
    const order = SETUP_ROLE_ORDER.map((role) => SETUP_PAGE.indexOf(`id="role-row-${role}"`));
    expect(order.every((index) => index > 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(SETUP_ROLE_ORDER).toEqual(["general", "reviewer", "auditor", "orchestrator"]);
    expect(SETUP_PAGE).toContain('<details id="headless-orchestrator" class="headless-role">');
    expect(SETUP_PAGE.indexOf('id="headless-orchestrator"')).toBeLessThan(
      SETUP_PAGE.indexOf('id="role-row-orchestrator"'),
    );
    for (const role of ROLES) {
      expect(SETUP_PAGE).toContain(`id="binding-${role}" class="model-trigger"`);
      for (const effort of REASONING_EFFORTS) expect(SETUP_PAGE).toContain(`id="effort-${role}-${effort}"`);
    }
    for (const name of ["dispatcher", "balanced", "explorer", "custom"]) {
      expect(SETUP_PAGE).toContain(`id="policy-col-${name}"`);
    }
    for (const axis of SETUP_POLICY_AXES) {
      for (const option of axis.options) {
        expect(SETUP_PAGE).toContain(`id="policy-pick-${axis.key}-${option.value}"`);
        expect(SETUP_PAGE).toContain(`<use href="#i-${option.icon}"></use>`);
      }
    }
    for (const harness of AGENT_IDS) expect(SETUP_PAGE).toContain(`id="hi-${harness}"`);
    expect(SETUP_PAGE).toContain('id="sandbox-workspace-write"');
    expect(SETUP_PAGE).toContain('id="sandbox-danger-full-access"');
    expect(SETUP_PAGE).toContain('id="setup-autocompact" class="switch unset" type="button" role="switch"');
    expect(SETUP_PAGE).toContain('id="orchestrator-parallelism" class="num" type="number"');
    expect(SETUP_PAGE).toContain('id="setup-drawer" class="drawer" role="dialog"');
    expect(SETUP_PAGE).toContain('id="setup-apply" class="btn primary" type="button" data-act="apply" disabled>Save changes</button>');
    expect(SETUP_PAGE).toContain('id="setup-review" class="btn primary" type="button" data-act="review" disabled>Review and save</button>');
    expect(SETUP_PAGE).toContain("prefers-reduced-motion");
    expect(SETUP_PAGE).not.toContain("Custom mix");
    expect(SETUP_PAGE).not.toContain("confirm(");
  });

  it("renders inside the console shell with Setup marked current", () => {
    expect(SETUP_PAGE).toContain('href="data:image/svg+xml,');
    expect([...SETUP_PAGE.matchAll(/<a href="([^"]+)" aria-current="page">/g)].map((match) => match[1])).toEqual(["/setup"]);
    for (const path of ["/", "/runs", "/review", "/usage"]) expect(SETUP_PAGE).toContain(`<a href="${path}">`);
    expect(SETUP_PAGE).not.toContain('class="topbar"');
    expect(SETUP_PAGE.match(/<main\b/g)).toHaveLength(1);
  });

  it("declares no color of its own and no top bar", () => {
    const source = readFileSync(new URL("../src/web/setup-page.ts", import.meta.url), "utf8");
    expect(source.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g)).toBeNull();
    expect(source).not.toContain("renderTopBar");
  });

  it("keeps its type size off the shared sidebar", () => {
    expect(SETUP_PAGE).not.toMatch(/[}\n]body\{font-size/);
    expect(SETUP_PAGE).toContain(".setup-root{font-size:13px");
  });
});

describe("setup page controller", () => {
  it("renders the saved bindings, policy, and runtime settings after start", async () => {
    const { controller, el } = await startedController();

    expect(el("setup-config-path").textContent).toBe(STATE.config!.path);
    expect(el("catalog-status").textContent).toBe("Catalog updated 5 min ago");
    expect(el("binding-reviewer").innerHTML).toContain('data-h="claude"');
    expect(el("binding-reviewer").innerHTML).toContain('<span class="model-title">Claude Sonnet 5</span><span class="model-id mono">claude-sonnet-5</span>');
    expect(el("binding-orchestrator").innerHTML).toContain('<span class="model-title">Qwen</span><span class="model-id mono">qwen</span>');
    expect(el("binding-general").innerHTML).toContain("Choose a model");
    expect(el("role-state-reviewer").innerHTML).toContain("Saved");
    expect(el("role-state-general").innerHTML).toContain("Not set");
    expect(el("effort-reviewer").className).toBe("meter lvl-3");
    expect(el("effort-label-reviewer").textContent).toBe("high");
    // EFF-16: opencode takes effort through its model variant, so its meter is live.
    expect(el("effort-orchestrator").className).not.toContain("none");
    expect(el("effort-note-orchestrator").textContent).toBe("");
    for (const effort of REASONING_EFFORTS) expect(el(`effort-orchestrator-${effort}`).disabled).toBe(false);
    expect(el("effort-orchestrator").className).toBe("meter lvl-0");
    expect(el("effort-label-orchestrator").textContent).toBe("default");
    expect(el("effort-note-orchestrator").textContent).toBe("");
    expect(el("effort-orchestrator-high").disabled).toBe(false);
    expect(el("effort-general").className).toContain("unbound");
    expect(el("effort-reviewer-xhigh").disabled).toBe(true);
    expect(el("effort-reviewer-medium").disabled).toBe(false);

    expect(el("policy-table").className).toBe("cmp col-1");
    expect(el("policy-col-balanced").attributes.get("aria-pressed")).toBe("true");
    expect(el("policy-caption").textContent).toBe("Balanced: reads code to plan, fixes trivial things itself, and can edit files.");
    expect(el("orchestrator-parallelism").disabled).toBe(false);
    expect(el("sandbox-control").className).toBe("seg-ctl at-0");
    expect(el("sandbox-copy").textContent).toBe("Codex workers write only inside their workspace, with no network.");
    expect(el("setup-autocompact").className).toBe("switch");
    expect(el("setup-autocompact").attributes.get("aria-checked")).toBe("false");
    expect(el("setup-action-status").textContent).toBe("All changes saved");
    expect(el("setup-review").disabled).toBe(true);
  });

  it("marks an unset policy, sandbox, and autocompact without inventing values", async () => {
    const { controller, el } = makeController({}, () => undefined, {
      target: { kind: "global" },
      bindings: {},
      efforts: {},
    });
    await controller.start();

    expect(el("policy-table").className).toBe("cmp col-none");
    expect(el("policy-caption").textContent).toBe("Not set. The orchestrator runs as Dispatcher until you choose.");
    expect(el("orchestrator-parallelism").disabled).toBe(true);
    expect(el("orchestrator-parallelism").attributes.get("placeholder")).toBe("Not set");
    expect(el("sandbox-control").className).toBe("seg-ctl at-none");
    expect(el("sandbox-copy").textContent).toBe("Not set. Codex runs with workspace write.");
    expect(el("setup-autocompact").className).toBe("switch unset");
    expect(el("autocompact-copy").textContent).toBe("Not set, so it stays off. CodeDeck leaves compaction to each harness.");
    expect(controller.readForm()).toMatchObject({ orchestrator: "skip", sandbox: "skip", autocompact: "skip" });
    expect(controller.buildSelection()).toEqual({ agents: {} });
  });

  it("tracks role edits in the draft and sends only changed roles", async () => {
    const { controller, el } = await startedController();

    controller.setEffort("reviewer", "low");
    expect(controller.changeNames()).toEqual(["Reviewer"]);
    expect(el("effort-reviewer").className).toBe("meter lvl-1 changed");
    expect(el("role-state-reviewer").innerHTML).toContain("was <span class=\"was-value\">high effort</span>");
    expect(el("setup-action-status").textContent).toBe("1 unsaved change");
    expect(el("setup-change-list").textContent).toBe("Reviewer");
    expect(el("setup-review").disabled).toBe(false);

    controller.selectBinding("general", "codex", "gpt-known");
    const values = controller.readForm();
    expect(values.roles.orchestrator?.skip).toBe(true);
    expect(values.roles.reviewer).toEqual({ skip: false, binding: "claude:claude-sonnet-5", effort: "low" });
    expect(values.roles.general).toEqual({ skip: false, binding: "codex:gpt-known", effort: "keep" });
    expect(controller.buildSelection()).toEqual({
      agents: {
        reviewer: { harness: "claude", model: "claude-sonnet-5", effort: "low" },
        general: { harness: "codex", model: "gpt-known" },
      },
    });

    controller.selectBinding("reviewer", "claude", "claude-opus-5-5");
    expect(el("role-state-reviewer").innerHTML).toContain('was <span class="was-value">Claude Sonnet 5</span>');
    controller.selectBinding("reviewer", "claude", "claude-sonnet-5");
    controller.setEffort("reviewer", "low");

    controller.revertRole("general");
    expect(controller.changeNames()).toEqual(["Reviewer"]);
    controller.discard();
    expect(controller.changeNames()).toEqual([]);
    expect(el("setup-action-status").textContent).toBe("All changes saved");
  });

  it("clamps the carried effort to what the new model supports and restores the saved effort", async () => {
    const { controller, el } = makeController({}, () => undefined, {
      ...STATE,
      bindings: { ...STATE.bindings, general: { harness: "claude", model: "claude-opus-5-5", effort: "max" } },
      efforts: { ...STATE.efforts, general: "max" },
    });
    await controller.start();

    controller.selectBinding("general", "claude", "claude-sonnet-5");
    expect(controller.draft.agents.general?.effort).toBe("high");
    controller.selectBinding("general", "claude", "claude-opus-5-5");
    expect(controller.draft.agents.general?.effort).toBe("max");
    expect(controller.changeNames()).toEqual([]);

    controller.selectBinding("orchestrator", "opencode", "deepseek-fast");
    expect(el("effort-orchestrator-low").disabled).toBe(false);
    expect(el("effort-orchestrator-medium").disabled).toBe(true);
    expect(el("effort-orchestrator-high").disabled).toBe(false);
    expect(el("effort-orchestrator-xhigh").disabled).toBe(true);
    expect(el("effort-orchestrator-max").disabled).toBe(false);

    controller.setEffort("orchestrator", "high");
    expect(controller.draft.agents.orchestrator?.effort).toBe("high");

    controller.selectBinding("orchestrator", "opencode", "big-pickle");
    expect(controller.draft.agents.orchestrator?.effort).toBe("");
    expect(el("effort-orchestrator").className).toContain("none");
    expect(el("effort-note-orchestrator").textContent).toBe("This model takes no effort");
    expect(el("effort-orchestrator-high").disabled).toBe(true);
  });

  it("maps presets, custom picks, and parallelism to the orchestrator selection", async () => {
    const { controller, el } = await startedController();

    controller.choosePreset("explorer");
    expect(el("policy-table").className).toBe("cmp col-2");
    expect(controller.readForm().orchestrator).toBe("explorer");
    expect(controller.buildSelection().orchestrator).toEqual({ ...ORCHESTRATOR_PRESETS.explorer });

    controller.setPolicyValue("tools", "read");
    expect(el("policy-table").className).toBe("cmp col-3");
    expect(el("policy-pick-tools").className).toBe("cmp-picks at-1");
    expect(el("policy-custom-label-tools").textContent).toBe("Read");
    expect(el("policy-fp-line").attributes.get("d")).toBe("M15 3 L15 9 L9 15");
    expect(controller.buildSelection().orchestrator).toEqual({ investigate: "free", selfWork: "small", tools: "read" });

    controller.choosePreset("balanced");
    expect(controller.changeNames()).toEqual([]);
    controller.setParallelism("3");
    expect(controller.changeNames()).toEqual(["Parallel workers"]);
    expect(controller.readForm().orchestrator).toBe("custom");
    expect(controller.buildSelection().orchestrator).toEqual({ ...ORCHESTRATOR_PRESETS.balanced, parallelism: 3 });

    controller.chooseCustom();
    expect(el("policy-table").className).toBe("cmp col-3");
    expect(el("policy-col-custom").attributes.get("aria-pressed")).toBe("true");
  });

  it("sends sandbox and autocompact only when they change", async () => {
    const { controller, el } = await startedController();

    controller.setSandbox("workspace-write");
    controller.setAutocompact(false);
    expect(controller.readForm()).toMatchObject({ sandbox: "skip", autocompact: "skip" });

    controller.setSandbox("danger-full-access");
    controller.setAutocompact();
    expect(el("sandbox-control").className).toBe("seg-ctl at-1");
    expect(el("sandbox-copy").className).toMatch(/^rt-copy warn/);
    expect(el("setup-autocompact").attributes.get("aria-checked")).toBe("true");
    expect(controller.changeNames()).toEqual(["Sandbox", "Autocompact"]);
    expect(controller.buildSelection()).toEqual({ agents: {}, sandbox: "danger-full-access", autocompact: { enabled: true } });
  });

  it("filters the picker, offers a typed off-catalog entry, and picks with the keyboard", async () => {
    const { controller, el } = await startedController();

    controller.openPicker("general");
    expect(el("setup-picker").className).toBe("picker open");
    expect(el("setup-picker-list").innerHTML).toContain("Unavailable: not installed");

    controller.setPickerQuery("opus");
    expect(el("setup-picker-list").innerHTML).toContain('data-model="claude-opus-5-5"><span class="pk-title">Claude Opus 5.5</span><span class="pk-id mono">claude-opus-5-5</span>');
    expect(el("setup-picker-list").innerHTML).not.toContain('data-model="claude-sonnet-5"');

    controller.setPickerQuery("codex:my-local<model>");
    const list = el("setup-picker-list").innerHTML;
    expect(list).toContain("pk-custom");
    expect(list).toContain("codex:my-local&lt;model&gt;");
    expect(list).not.toContain("<model>");

    controller.setPickerQuery("sonnet");
    controller.handleKey({ key: "Enter" });
    expect(el("setup-picker").className).toBe("picker");
    expect(controller.draft.agents.general).toEqual({ harness: "claude", model: "claude-sonnet-5", effort: "" });

    controller.openPicker("auditor");
    controller.handleKey({ key: "Escape" });
    expect(el("setup-picker").className).toBe("picker");
    expect(controller.draft.agents.auditor).toBeUndefined();
  });

  it("reviews the change in the drawer with a truthful diff, checks, and escaped messages", async () => {
    const envelope = dryRunEnvelope({
      proposta: { ...dryRunEnvelope().proposta, activeProfile: "legacy", profiles: { legacy: { secret: "legacy-config" } } },
      validacoes: {
        config: { status: "ok", message: null },
        catalogo: { status: "fresh", message: "<img src=x onerror=alert(1)>" },
        bindings: [{ role: "reviewer", harness: "claude", model: "claude-sonnet-5", status: "accepted", message: "" }],
      },
    });
    const { controller, el, posts } = await startedController({}, (path) => path === "/api/setup/dry-run" ? response(envelope) : undefined);
    controller.setEffort("reviewer", "low");

    await controller.openReview();

    expect(posts).toEqual([{ path: "/api/setup/dry-run", body: { agents: { reviewer: { harness: "claude", model: "claude-sonnet-5", effort: "low" } } } }]);
    expect(el("setup-drawer").className).toBe("drawer open");
    const markup = el("setup-result").innerHTML;
    const visible = markup.split('<details class="raw-response">')[0]!;
    expect(visible).toContain("Not saved yet");
    expect(visible).toContain("Reviewer effort");
    expect(visible).toContain('<div class="dl minus">');
    expect(visible).toContain('<div class="dl plus">');
    expect(visible).toContain("config.json");
    expect(visible).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(visible).not.toContain("<img");
    expect(visible).not.toContain("profiles");
    expect(visible).not.toContain("activeProfile");
    expect(markup).toContain("legacy-config");
    expect(markup).not.toContain('<details class="raw-response" open>');
    expect(el("setup-apply").disabled).toBe(false);
  });

  it("gates saving an off-catalog model on the drawer confirmation, then reloads the saved state", async () => {
    let saved = false;
    const savedState: SetupPageTargetState = {
      ...STATE,
      bindings: { ...STATE.bindings, general: { harness: "codex", model: "my-local-model" } },
    };
    const { controller, el, posts } = makeController({}, (path) => {
      if (path === "/api/setup/state") return response(saved ? savedState : STATE);
      if (path === "/api/setup/dry-run") {
        return response(dryRunEnvelope({
          validacoes: { bindings: [{ role: "general", harness: "codex", model: "my-local-model", status: "unknown-model", message: "Not in the codex catalog." }] },
          resultado: { status: "error", code: 22, saved: false, message: "Unknown model." },
        }), 422);
      }
      if (path === "/api/setup/apply") {
        saved = true;
        return response({ mudancas: [], resultado: { status: "applied", code: 0, saved: true, message: "Configuration saved." } });
      }
    });
    await controller.start();
    controller.selectBinding("general", "codex", "my-local-model");
    expect(el("binding-general").innerHTML).toContain("not in catalog");

    await controller.openReview();
    expect(controller.state.error).toBeUndefined();
    expect(el("setup-confirmations").innerHTML).toContain('data-act="confirm-off" data-role="general"');
    expect(el("setup-result").innerHTML).toContain("Not saved yet");
    expect(el("setup-apply").disabled).toBe(true);

    await controller.apply();
    expect(controller.state.error).toBe("Confirm the off-catalog model for general before saving.");
    expect(posts.map((post) => post.path)).toEqual(["/api/setup/dry-run"]);

    controller.confirmOffCatalog("general", true);
    expect(el("setup-apply").disabled).toBe(false);
    await controller.apply();

    expect(posts[1]).toEqual({
      path: "/api/setup/apply",
      body: { agents: { general: { harness: "codex", model: "my-local-model" } }, offCatalogConfirmed: { general: true } },
    });
    expect(el("setup-drawer").className).toBe("drawer");
    expect(el("setup-toast").className).toBe("toast show");
    expect(el("setup-toast").innerHTML).toContain(`Saved to ${STATE.config!.path}`);
    expect(controller.changeNames()).toEqual([]);
    expect(el("role-state-general").innerHTML).toContain("Saved");
  });

  it("gates a new off-catalog fallback on the same confirmation as the primary", async () => {
    const { controller, el, posts } = makeController({}, (path) => {
      if (path === "/api/setup/dry-run") {
        return response(dryRunEnvelope({
          validacoes: { bindings: [{ role: "reviewer", harness: "codex", model: "my-local-model", status: "unknown-model", message: "Not in the codex catalog." }] },
          resultado: { status: "error", code: 12, saved: false, message: "Unknown model." },
        }), 422);
      }
      if (path === "/api/setup/apply") {
        return response({ mudancas: [], resultado: { status: "applied", code: 0, saved: true, message: "Configuration saved." } });
      }
    });
    await controller.start();
    controller.addFallback("reviewer");
    controller.selectFallbackBinding("reviewer", 0, "codex", "my-local-model");

    await controller.openReview();
    expect(controller.state.error).toBeUndefined();
    expect(el("setup-confirmations").innerHTML).toContain('data-act="confirm-off" data-role="reviewer"');
    expect(el("setup-confirmations").innerHTML).toContain("my-local-model");
    expect(el("setup-confirmations").innerHTML).toContain("fallback #1");
    expect(el("setup-apply").disabled).toBe(true);

    await controller.apply();
    expect(controller.state.error).toBe("Confirm the off-catalog model for reviewer before saving.");
    expect(posts.map((post) => post.path)).toEqual(["/api/setup/dry-run"]);

    controller.confirmOffCatalog("reviewer", true);
    await controller.apply();

    expect(posts[1]).toEqual({
      path: "/api/setup/apply",
      body: {
        agents: {
          reviewer: {
            harness: "claude",
            model: "claude-sonnet-5",
            effort: "high",
            fallbacks: [{ harness: "codex", model: "my-local-model" }],
          },
        },
        offCatalogConfirmed: { reviewer: true },
      },
    });
  });

  it("keeps Save disabled when the dry run fails for a reason the user cannot confirm", async () => {
    const { controller, el } = makeController({}, (path) => path === "/api/setup/dry-run"
      ? response(dryRunEnvelope({
        validacoes: { bindings: [{ role: "general", harness: "omp", model: "x", status: "harness-unavailable", message: "omp is not installed." }] },
        resultado: { status: "error", code: 22, saved: false, message: "Harness unavailable." },
      }), 422)
      : undefined);
    await controller.start();
    controller.selectBinding("general", "omp", "x");

    await controller.openReview();

    expect(controller.state.error).toBe("Harness unavailable.");
    expect(el("setup-result").innerHTML).toContain("Harness unavailable.");
    expect(el("setup-apply").disabled).toBe(true);
  });

  it("disables review and save until state loads and while a request runs", async () => {
    let finishState: ((value: SetupPageResponse) => void) | undefined;
    let finishDryRun: ((value: SetupPageResponse) => void) | undefined;
    const { controller, el } = makeController({}, (path) => {
      if (path === "/api/setup/state") return new Promise((resolve) => { finishState = resolve; });
      if (path === "/api/setup/dry-run") return new Promise((resolve) => { finishDryRun = resolve; });
    });

    const starting = controller.start();
    expect(el("setup-action-status").textContent).toBe("Loading setup");
    expect(el("binding-reviewer").disabled).toBe(true);
    expect(el("binding-reviewer").innerHTML).toContain('<span class="model-sk">');
    expect(el("setup-root").className).toBe("setup-root loading");
    finishState?.(response(STATE));
    await starting;
    expect(el("binding-reviewer").disabled).toBe(false);

    controller.setEffort("reviewer", "low");
    const review = controller.openReview();
    expect(el("setup-action-status").textContent).toBe("Checking changes");
    expect(el("setup-review").disabled).toBe(true);
    expect(el("setup-discard").disabled).toBe(true);
    expect(el("setup-apply").disabled).toBe(true);
    expect(el("setup-result").innerHTML).toContain("Checking your changes");
    finishDryRun?.(response(dryRunEnvelope()));
    await review;
    expect(el("setup-apply").disabled).toBe(false);
    expect(el("setup-review").disabled).toBe(false);
  });

  it("shows discovery while refreshing and retains the previous catalog when discovery is unavailable", async () => {
    let finishRefresh: ((value: SetupPageResponse) => void) | undefined;
    const requests: Array<[string, string]> = [];
    const { document, el } = fakeDocument();
    const controller = createSetupPageController({
      fetcher: async (path, init) => {
        requests.push([path, init?.method ?? "GET"]);
        return new Promise((resolve) => { finishRefresh = resolve; });
      },
      buildSelection: (values, bindings) => build(values, bindings),
      roles: SETUP_ROLE_ORDER,
      expiredMessage: SETUP_SESSION_EXPIRED_MESSAGE,
      document,
    });
    controller.state.catalog = CATALOG;

    const pending = controller.refreshCatalog();
    expect(controller.state.refreshing).toBe(true);
    expect(el("catalog-status").textContent).toBe("Refreshing catalog");
    expect(el("setup-refresh").disabled).toBe(true);
    finishRefresh?.(response({
      models: [],
      status: "unavailable",
      source: "none",
      ageMs: null,
      cacheWriteFailed: false,
      discoveryError: "network discovery failed",
    }));
    await pending;

    expect(requests).toEqual([["/api/setup/catalog/refresh", "POST"]]);
    expect(controller.state.catalog).toBe(CATALOG);
    expect(controller.state.discoveryError).toBe("network discovery failed");
    expect(controller.state.refreshing).toBe(false);
    expect(el("catalog-status").className).toMatch(/^catalog-text warn/);
    expect(el("catalog-status").textContent).toBe("Refresh failed: network discovery failed. Showing models from 5 min ago.");
    expect(el("setup-catalog").className).toBe("catalog done");

    const timedOut = controller.refreshCatalog();
    expect(el("setup-catalog").className).toBe("catalog refreshing");
    expect(el("setup-refresh").className).toBe("icon-btn spinning");
    finishRefresh?.(response({ error: "model catalog discovery timed out after 12000 ms" }, 504));
    await timedOut;
    expect(el("catalog-status").textContent).toBe("Refresh timed out after 12 s. Showing models from 5 min ago.");
  });

  it("shows the exact reload and restart message after a protected action returns 403", async () => {
    const { controller } = await startedController({}, (_path, init) => init?.method === "POST" ? response({ error: "forbidden" }, 403) : undefined);

    await controller.apply(form());

    expect(controller.state.error).toBe(
      "This CodeDeck session has expired. Reload the page. If it still fails, restart the command and open its new URL.",
    );
  });
});

describe("setup page effort meter per model", () => {
  const catalog = {
    ...CATALOG,
    models: [
      ...CATALOG.models,
      {
        agent: "antigravity",
        available: true,
        providers: [{
          provider: "google",
          models: [
            { id: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)", provider: "google", reasoningEfforts: [] },
            { id: "gemini-4-carbon", name: "Gemini 4 Carbon", provider: "google", reasoningEfforts: ["low", "medium", "high"] },
          ],
        }],
      },
    ],
  };
  const state: SetupPageTargetState = {
    ...STATE,
    bindings: {
      ...STATE.bindings,
      auditor: { harness: "antigravity", model: "gemini-pro-orchestrator" },
      general: { harness: "antigravity", model: "gemini-4-carbon", effort: "high" },
    },
    efforts: { ...STATE.efforts, general: "high" },
  };
  const handler: Handler = (path) => (path === "/api/setup/catalog" ? response(catalog) : undefined);

  it("EFF-15: disables every level and says so for a model that takes no effort", async () => {
    const { controller, el } = await startedController({}, handler, state);

    expect(el("effort-auditor").className).toContain("none");
    expect(el("effort-note-auditor").textContent).toBe("This model takes no effort");
    for (const effort of REASONING_EFFORTS) expect(el(`effort-auditor-${effort}`).disabled).toBe(true);
  });

  it("EFF-15: switching from a model with an effort to one that takes none saves no effort", async () => {
    const { controller } = await startedController({}, handler, state);

    controller.selectBinding("general", "antigravity", "gemini-pro-orchestrator");

    expect(controller.readForm().roles.general).toEqual({
      skip: false,
      binding: "antigravity:gemini-pro-orchestrator",
      effort: "keep",
    });
    expect(controller.buildSelection().agents?.general).toEqual({ harness: "antigravity", model: "gemini-pro-orchestrator" });
  });

  it("keeps the meter live, within the model's levels, for a model that lists them on the same harness", async () => {
    const { controller, el } = await startedController({}, handler, state);

    expect(el("effort-general").className).not.toContain("none");
    expect(el("effort-general-high").disabled).toBe(false);
    expect(el("effort-general-xhigh").disabled).toBe(true);
    expect(el("effort-note-general").textContent).toBe("");
  });
});

describe("setup page selection", () => {
  it("preserves skipped bindings and unchanged effort, and leaves an omitted orchestrator untouched", () => {
    const values = form({
      roles: {
        general: { skip: true, binding: "", effort: "keep" },
        reviewer: { skip: false, binding: "codex:typed-model", effort: "keep" },
        auditor: { skip: false, binding: "opencode:code-model", effort: "high" },
      },
    });
    const selection = build(values, {
      general: { harness: "claude", model: "legacy", effort: "medium" },
      reviewer: { harness: "codex", model: "typed-model", effort: "high" },
      auditor: { harness: "opencode", model: "code-model", effort: "low" },
    });

    // EFF-16: an opencode effort chosen on the page is saved like any other.
    expect(selection.agents).toEqual({
      reviewer: { harness: "codex", model: "typed-model", effort: "high" },
      auditor: { harness: "opencode", model: "code-model", effort: "high" },
    });
    expect(Object.hasOwn(selection, "orchestrator")).toBe(false);
  });

  it("keeps the empty agents sentinel when every first-run role is skipped", () => {
    expect(build(form(), {})).toEqual({ agents: {} });
  });

  it("stores custom parallelism as a positive finite number and maps the other controls", () => {
    const selection = build(form({
      orchestrator: "custom",
      investigate: "free",
      selfWork: "small",
      tools: "edit",
      parallelism: "3.5",
      sandbox: "danger-full-access",
      autocompact: "off",
    }), {});

    expect(selection.orchestrator).toEqual({ investigate: "free", selfWork: "small", tools: "edit", parallelism: 3.5 });
    expect(selection.sandbox).toBe("danger-full-access");
    expect(selection.autocompact).toEqual({ enabled: false });
  });

  it("rejects a non-positive custom parallelism", () => {
    expect(() => build(form({ orchestrator: "custom", parallelism: "0" }), {})).toThrow("parallelism must be a positive finite number.");
  });
});

describe("setup page inline behavior", () => {
  function pageContext(search: string) {
    const { document } = fakeDocument();
    const calls: string[] = [];
    const context = {
      fetch: async (path: string, init?: { method?: string }) => {
        calls.push(init?.method ? `${init.method} ${path}` : path);
        return path === "/api/setup/state"
          ? response({ target: { kind: "global" }, bindings: {}, efforts: {} })
          : response({ models: [], status: "fresh", source: "cache", ageMs: 10, cacheWriteFailed: false });
      },
      setTimeout: () => 1,
      clearTimeout: () => undefined,
      location: { search },
      URLSearchParams,
      document,
    };
    return { calls, context };
  }

  it.each([
    ["with refresh=1", "?refresh=1", ["/api/setup/state", "/api/setup/catalog", "POST /api/setup/catalog/refresh"]],
    ["without refresh", "", ["/api/setup/state", "/api/setup/catalog"]],
  ])("refreshes the catalog once after the initial load only %s", async (_label, search, expected) => {
    const script = [...SETUP_PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
    const { calls, context } = pageContext(search);

    runInNewContext(script!, context);
    await (context as typeof context & { setupPageReady: Promise<unknown> }).setupPageReady;
    await new Promise((resolve) => setImmediate(resolve));

    expect(calls).toEqual(expected);
  });

  it("runs the injected functions in a clean VM with only browser adapters stubbed", async () => {
    const script = [...SETUP_PAGE.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1];
    expect(script).toBeDefined();
    const { calls, context } = pageContext("");

    runInNewContext(script!, context);
    await (context as typeof context & { setupPageReady: Promise<unknown> }).setupPageReady;
    const page = (context as typeof context & { setupPage: ReturnType<typeof createSetupPageController> }).setupPage;

    expect(calls).toEqual(["/api/setup/state", "/api/setup/catalog"]);
    expect(page.buildSelection(form()).agents).toEqual({});
    expect(page.state.target?.target.kind).toBe("global");

    page.choosePreset("balanced");
    expect(page.buildSelection().orchestrator).toEqual({ ...ORCHESTRATOR_PRESETS.balanced });

    await page.refreshCatalog();
    expect(calls).toEqual(["/api/setup/state", "/api/setup/catalog", "POST /api/setup/catalog/refresh"]);
  });
});

describe("setup page fallback tier editor", () => {
  it("renders inherit, selects an effort and restores it on Undo", async () => {
    const state: SetupPageTargetState = {
      ...STATE,
      bindings: {
        ...STATE.bindings,
        reviewer: { ...STATE.bindings.reviewer!, fallbacks: [{ harness: "codex", model: "gpt-known" }] },
      },
    };
    const { controller, el, click } = await startedController({}, () => undefined, state);
    const html = () => el("fallbacks-reviewer").innerHTML!;
    expect(html()).toContain('role="radiogroup" aria-label="Reasoning effort for reviewer fallback 1"');
    expect(html()).toContain('class="meter-label">inherit</span>');
    expect(html().match(/role="radio" aria-checked="false"/g)).toHaveLength(REASONING_EFFORTS.length);
    for (const effort of REASONING_EFFORTS) expect(html()).toContain(`aria-label="${effort}"`);
    click({ "data-act": "fallback-effort", "data-role": "reviewer", "data-fallback-index": "0", "data-value": "high" });
    expect(html()).toContain('class="meter-label">high</span>');
    expect(controller.buildSelection().agents.reviewer?.fallbacks).toEqual([
      { harness: "codex", model: "gpt-known", effort: "high" },
    ]);
    expect(controller.changeNames()).toEqual(["Reviewer"]);
    expect(el("setup-review").disabled).toBe(false);
    expect(el("role-state-reviewer").innerHTML).toContain("Undo");
    controller.revertRole("reviewer");
    expect(html()).toContain('class="meter-label">inherit</span>');
    expect(controller.changeNames()).toEqual([]);
    expect(el("setup-review").disabled).toBe(true);
  });

  it("loads saved effort, clears it on a second selection, and preserves other tiers", async () => {
    const current: CodedeckConfig = {
      agents: {
        ...STATE.bindings,
        reviewer: {
          ...STATE.bindings.reviewer!,
          fallbacks: [
            { harness: "codex", model: "gpt-known", effort: "high" },
            { harness: "opencode", model: "qwen", effort: "low" },
          ],
        },
      },
    };
    const state = buildSetupState({
      status: "ok", source: "canonical", path: "/tmp/codedeck-config.json",
      config: current, raw: null, message: null,
    });
    const { controller, el, click } = await startedController({}, () => undefined, state);
    const html = () => el("fallbacks-reviewer").innerHTML!;
    expect(html()).toContain('role="radio" aria-checked="true" aria-label="high"');
    click({ "data-act": "fallback-effort", "data-role": "reviewer", "data-fallback-index": "0", "data-value": "high" });
    expect(html()).toContain('class="meter-label">inherit</span>');
    expect(controller.changeNames()).toEqual(["Reviewer"]);
    const proposed = buildSetupPlan(current, controller.buildSelection()).proposedConfig;
    expect(proposed.agents?.reviewer?.fallbacks).toEqual([
      { harness: "codex", model: "gpt-known" },
      { harness: "opencode", model: "qwen", effort: "low" },
    ]);
    controller.revertRole("reviewer");
    controller.moveFallback("reviewer", 0, 1);
    expect(controller.buildSelection().agents.reviewer?.fallbacks).toEqual([
      { harness: "opencode", model: "qwen", effort: "low" },
      { harness: "codex", model: "gpt-known", effort: "high" },
    ]);
    controller.moveFallback("reviewer", 1, -1);
    expect(controller.changeNames()).toEqual([]);
    controller.removeFallback("reviewer", 0);
    expect(controller.buildSelection().agents.reviewer?.fallbacks).toEqual([
      { harness: "opencode", model: "qwen", effort: "low" },
    ]);
    for (const effort of ["", "keep"]) {
      const selection = build(form({
        roles: { reviewer: {
          skip: false, binding: "claude:claude-sonnet-5", effort: "keep",
          fallbacks: [{ binding: "codex:gpt-known", effort }],
        } },
      }), current.agents!);
      expect(selection.agents.reviewer?.fallbacks).toEqual([
        { harness: "codex", model: "gpt-known", effort: "high" },
      ]);
    }
  });

  it("renders only the valid fallbacks of a hand-edited config", async () => {
    const state = buildSetupState({
      status: "ok",
      source: "canonical",
      path: "/tmp/codedeck-config.json",
      config: {
        agents: {
          reviewer: {
            harness: "claude",
            model: "claude-sonnet-5",
            effort: "high",
            fallbacks: [null, "x", { harness: "codex", model: "gpt-known" }, { harness: "codex" }],
          },
        },
      } as unknown as CodedeckConfig,
      raw: null,
      message: null,
    });
    const { controller, el } = await startedController({}, () => undefined, state);

    expect(el("fallbacks-reviewer").innerHTML).toContain("GPT Known");
    expect((el("fallbacks-reviewer").innerHTML.match(/class="fb-row/g) ?? [])).toHaveLength(1);
  });

  it("adds, reorders, and removes fallbacks and sends them in the displayed order", async () => {
    const { controller, el } = await startedController();

    expect(el("fallbacks-reviewer").innerHTML).toContain('id="add-fallback-reviewer"');
    expect(el("fallbacks-general").innerHTML).toBe("");

    controller.addFallback("reviewer");
    controller.selectFallbackBinding("reviewer", 0, "codex", "gpt-known");
    controller.addFallback("reviewer");
    controller.selectFallbackBinding("reviewer", 1, "opencode", "qwen");

    expect(controller.changeNames()).toEqual(["Reviewer"]);
    expect(controller.buildSelection()).toEqual({
      agents: {
        reviewer: {
          harness: "claude",
          model: "claude-sonnet-5",
          effort: "high",
          fallbacks: [
            { harness: "codex", model: "gpt-known" },
            { harness: "opencode", model: "qwen" },
          ],
        },
      },
    });
    expect(el("fallbacks-reviewer").innerHTML).toContain('data-act="move-fallback-up"');
    expect(el("fallbacks-reviewer").innerHTML).toContain('data-act="move-fallback-down"');
    expect(el("fallbacks-reviewer").innerHTML).toContain('data-act="remove-fallback"');

    controller.moveFallback("reviewer", 1, -1);
    expect(controller.buildSelection().agents.reviewer?.fallbacks).toEqual([
      { harness: "opencode", model: "qwen" },
      { harness: "codex", model: "gpt-known" },
    ]);

    controller.moveFallback("reviewer", 0, 1);
    expect(controller.buildSelection().agents.reviewer?.fallbacks).toEqual([
      { harness: "codex", model: "gpt-known" },
      { harness: "opencode", model: "qwen" },
    ]);

    controller.removeFallback("reviewer", 0);
    expect(controller.buildSelection().agents.reviewer?.fallbacks).toEqual([
      { harness: "opencode", model: "qwen" },
    ]);

    controller.removeFallback("reviewer", 0);
    expect(controller.changeNames()).toEqual([]);
    expect(controller.buildSelection()).toEqual({ agents: {} });
  });

  it("hides the add-fallback control once a role has 3 tiers and enforces the cap", async () => {
    const { controller, el } = await startedController();

    controller.addFallback("reviewer");
    controller.selectFallbackBinding("reviewer", 0, "codex", "gpt-known");
    expect(el("fallbacks-reviewer").innerHTML).toContain('id="add-fallback-reviewer"');

    controller.addFallback("reviewer");
    controller.selectFallbackBinding("reviewer", 1, "opencode", "qwen");
    expect(el("fallbacks-reviewer").innerHTML).not.toContain('id="add-fallback-reviewer"');
    expect(el("fallbacks-reviewer").innerHTML).not.toContain('data-act="add-fallback"');

    controller.addFallback("reviewer");
    expect(controller.draft.agents.reviewer?.fallbacks).toHaveLength(2);

    controller.removeFallback("reviewer", 1);
    expect(el("fallbacks-reviewer").innerHTML).toContain('id="add-fallback-reviewer"');
  });

  it("marks duplicate tier rows and blocks review and apply until resolved", async () => {
    const { controller, el, posts } = await startedController();

    controller.addFallback("reviewer");
    controller.selectFallbackBinding("reviewer", 0, "claude", "claude-sonnet-5");

    expect(el("fallbacks-reviewer").innerHTML).toContain("fb-row dup");
    expect(el("fallbacks-reviewer").innerHTML).toContain("Duplicates primary");
    expect(el("setup-bar").className).toContain("has-error");
    expect(el("setup-review").disabled).toBe(true);
    expect(el("setup-apply").disabled).toBe(true);

    const reviewResult = await controller.openReview();
    expect(reviewResult).toBeUndefined();
    const applyResult = await controller.apply();
    expect(applyResult).toBeUndefined();
    expect(posts).toEqual([]);

    controller.selectFallbackBinding("reviewer", 0, "codex", "gpt-known");
    controller.addFallback("reviewer");
    controller.selectFallbackBinding("reviewer", 1, "codex", "gpt-known");
    expect(el("fallbacks-reviewer").innerHTML).toContain("Duplicates fallback #1");
    expect(el("setup-review").disabled).toBe(true);

    controller.selectFallbackBinding("reviewer", 1, "opencode", "qwen");
    expect(el("fallbacks-reviewer").innerHTML).not.toContain("fb-row dup");
    expect(el("setup-review").disabled).toBe(false);
  });

  it("sends fallbacks as an empty array when clearing saved fallbacks", async () => {
    const stateWithFallbacks: SetupPageTargetState = {
      ...STATE,
      bindings: {
        ...STATE.bindings,
        reviewer: {
          harness: "claude",
          model: "claude-sonnet-5",
          effort: "high",
          fallbacks: [{ harness: "codex", model: "gpt-known" }],
        },
      },
    };
    const { controller, el } = await startedController({}, () => undefined, stateWithFallbacks);

    expect(el("fallbacks-reviewer").innerHTML).toContain("GPT Known");
    controller.removeFallback("reviewer", 0);

    expect(controller.changeNames()).toEqual(["Reviewer"]);
    expect(controller.buildSelection()).toEqual({
      agents: {
        reviewer: {
          harness: "claude",
          model: "claude-sonnet-5",
          effort: "high",
          fallbacks: [],
        },
      },
    });
    expect(el("role-state-reviewer").innerHTML).toContain("1 fallback");
  });

  it("uses the same no-effort predicate for a fallback row as for the primary", async () => {
    const catalog: BatchModelsResult = {
      ...CATALOG,
      models: [
        ...CATALOG.models.map((harness) => harness.agent === "opencode"
          ? {
            ...harness,
            providers: [{ provider: "x", models: [
              { id: "qwen", name: "Qwen", provider: "x", reasoningEfforts: ["low", "high"] },
              { id: "plain", name: "Plain", provider: "x", reasoningEfforts: [] },
            ] }],
          }
          : harness),
      ],
    };
    const state: SetupPageTargetState = {
      ...STATE,
      bindings: {
        ...STATE.bindings,
        reviewer: {
          harness: "claude",
          model: "claude-sonnet-5",
          effort: "high",
          fallbacks: [{ harness: "opencode", model: "qwen", effort: "high" }],
        },
      },
    };
    const handler: Handler = (path) => (path === "/api/setup/catalog" ? response(catalog) : undefined);
    const { controller, el } = await startedController({}, handler, state);

    // opencode qwen lists levels, so the fallback row carries the effort like
    // any other harness. The old `harness === "opencode"` special case blanked it.
    controller.selectFallbackBinding("reviewer", 0, "opencode", "qwen");
    expect(controller.draft.agents.reviewer?.fallbacks).toEqual([
      { harness: "opencode", model: "qwen", effort: "high" },
    ]);

    const html = () => el("fallbacks-reviewer").innerHTML!;
    expect(html()).toMatch(/aria-label="medium"[^>]* disabled>/);
    expect(html()).not.toMatch(/aria-label="high"[^>]* disabled>/);
    controller.setFallbackEffort("reviewer", 0, "medium");
    expect(controller.changeNames()).toEqual([]);

    // A model that takes no effort drops it, the same rule primary rows use.
    controller.removeFallback("reviewer", 0);
    controller.addFallback("reviewer");
    controller.selectFallbackBinding("reviewer", 0, "opencode", "plain");
    expect(controller.draft.agents.reviewer?.fallbacks).toEqual([
      { harness: "opencode", model: "plain", effort: "" },
    ]);
    expect(html()).toContain('class="meter-label">no effort</span>');
    for (const effort of REASONING_EFFORTS) {
      expect(html()).toMatch(new RegExp(`aria-label="${effort}"[^>]* disabled>`));
    }
    controller.setFallbackEffort("reviewer", 0, "high");
    expect(controller.buildSelection().agents.reviewer?.fallbacks).toEqual([
      { harness: "opencode", model: "plain" },
    ]);

    const savedPlain: SetupPageTargetState = {
      ...state,
      bindings: {
        ...state.bindings,
        reviewer: {
          ...state.bindings.reviewer!,
          fallbacks: [{ harness: "opencode", model: "plain", effort: "high" }],
        },
      },
    };
    const stale = await startedController({}, handler, savedPlain);
    expect(stale.el("fallbacks-reviewer").innerHTML).toContain('class="meter-label">no effort</span>');
    stale.controller.selectFallbackBinding("reviewer", 0, "opencode", "plain");
    expect(stale.controller.changeNames()).toEqual([]);
    stale.controller.addFallback("reviewer");
    stale.controller.selectFallbackBinding("reviewer", 1, "codex", "gpt-known");
    expect(stale.controller.buildSelection().agents.reviewer?.fallbacks).toEqual([
      { harness: "opencode", model: "plain" },
      { harness: "codex", model: "gpt-known" },
    ]);
  });

  it("detects duplicate tier rows and ignores empty fallback placeholders", () => {    const dups = findDuplicateTierRows(
      { harness: "claude", model: "sonnet" },
      [
        { harness: "", model: "" },
        { harness: "claude", model: "sonnet" },
        { harness: "codex", model: "gpt" },
        { harness: "codex", model: "gpt" },
      ],
    );

    expect(dups.has(0)).toBe(false);
    expect(dups.get(1)).toBe("Duplicates primary");
    expect(dups.has(2)).toBe(false);
    expect(dups.get(3)).toBe("Duplicates fallback #3");
  });

  it("preserves fallback ordering and rejects incomplete fallback values in buildSetupSelection", () => {
    const ordered = build(form({
      roles: {
        reviewer: {
          skip: false,
          binding: "claude:claude-sonnet-5",
          effort: "high",
          fallbacks: [
            { binding: "codex:gpt-known", effort: "medium" },
            { binding: "opencode:qwen", effort: "high" },
          ],
        },
      },
    }), {});
    expect(ordered.agents.reviewer).toEqual({
      harness: "claude",
      model: "claude-sonnet-5",
      effort: "high",
      fallbacks: [
        { harness: "codex", model: "gpt-known", effort: "medium" },
        { harness: "opencode", model: "qwen", effort: "high" },
      ],
    });

    expect(() => build(form({
      roles: {
        reviewer: {
          skip: false,
          binding: "claude:claude-sonnet-5",
          effort: "high",
          fallbacks: [{ binding: "", effort: "keep" }],
        },
      },
    }), {})).toThrow("Enter a harness:model value for reviewer fallback #1.");
  });
});
