import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execSync } from "node:child_process";
import vm from "node:vm";
import { describe, expect, it, afterEach } from "vitest";
import {
  formatReviewComment,
  getLocalReview,
  languageForPath,
  parseUnifiedDiff,
} from "../src/git/review.js";
import { REVIEW_PAGE, REVIEW_SCRIPT } from "../src/web/review-page.js";
import { createReviewHandler } from "../src/cli/commands/review.js";

function makeRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ra-review-test-"));
  execSync("git init -q", { cwd: dir });
  execSync('git config user.email "t@t.com"', { cwd: dir });
  execSync('git config user.name "t"', { cwd: dir });
  fs.writeFileSync(path.join(dir, "a.txt"), "one\ntwo\nthree\n");
  execSync("git add .", { cwd: dir });
  execSync("git commit -qm init", { cwd: dir });
  return dir;
}

const SAMPLE = [
  "diff --git a/src/foo.ts b/src/foo.ts",
  "index 1111111..2222222 100644",
  "--- a/src/foo.ts",
  "+++ b/src/foo.ts",
  "@@ -1,4 +1,4 @@",
  " ctx1",
  "-old",
  "+new",
  " ctx2",
  "\\ No newline at end of file",
  " ctx3",
].join("\n");

describe("parseUnifiedDiff", () => {
  it("numbers context, deleted and added lines", () => {
    const [file] = parseUnifiedDiff(SAMPLE);
    expect(file.path).toBe("src/foo.ts");
    expect(file.status).toBe("modified");
    expect(file.hunks).toHaveLength(1);
    const kinds = file.hunks[0].lines.map((l) => [l.type, l.oldNo, l.newNo, l.text]);
    expect(kinds).toEqual([
      ["context", 1, 1, "ctx1"],
      ["del", 2, null, "old"],
      ["add", null, 2, "new"],
      ["context", 3, 3, "ctx2"],
      ["context", 4, 4, "ctx3"],
    ]);
  });

  it("marks added and deleted files from /dev/null", () => {
    const patch = [
      "diff --git a/new.txt b/new.txt",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/new.txt",
      "@@ -0,0 +1,2 @@",
      "+a",
      "+b",
      "diff --git a/gone.txt b/gone.txt",
      "deleted file mode 100644",
      "--- a/gone.txt",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-x",
    ].join("\n");
    const files = parseUnifiedDiff(patch);
    expect(files.map((f) => [f.path, f.status])).toEqual([
      ["new.txt", "added"],
      ["gone.txt", "deleted"],
    ]);
    expect(files[0].hunks[0].lines[0]).toMatchObject({ type: "add", oldNo: null, newNo: 1 });
  });

  it("flags binary files and parses quoted paths with spaces", () => {
    const patch = [
      "diff --git a/bin/logo.png b/bin/logo.png",
      "Binary files a/bin/logo.png and b/bin/logo.png differ",
      'diff --git "a/my file.txt" "b/my file.txt"',
      "--- \"a/my file.txt\"",
      "+++ \"b/my file.txt\"",
      "@@ -1,1 +1,1 @@",
      "-a",
      "+b",
    ].join("\n");
    const files = parseUnifiedDiff(patch);
    expect(files[0].binary).toBe(true);
    expect(files[0].hunks).toHaveLength(0);
    expect(files[1].path).toBe("my file.txt");
    expect(files[1].hunks[0].lines).toHaveLength(2);
  });

  it("detects renames from differing ---/+++ names", () => {
    const patch = [
      "diff --git a/old.ts b/new.ts",
      "similarity index 90%",
      "rename from old.ts",
      "rename to new.ts",
      "--- a/old.ts",
      "+++ b/new.ts",
      "@@ -1,1 +1,1 @@",
      "-a",
      "+b",
    ].join("\n");
    const [file] = parseUnifiedDiff(patch);
    expect(file.status).toBe("renamed");
    expect(file.oldPath).toBe("old.ts");
    expect(file.path).toBe("new.ts");
  });
});

describe("formatReviewComment", () => {
  it("emits file:line anchor, quoted code and trimmed body", () => {
    expect(
      formatReviewComment({ file: "src/foo.ts", line: 12, code: "const x = 1;", body: "  extrai isso\n" }),
    ).toBe("`src/foo.ts:12`\n> ```ts\n> const x = 1;\n> ```\nextrai isso");
  });

  it("marks deleted lines so the anchor cannot mislead", () => {
    const out = formatReviewComment({ file: "a.txt", line: 3, code: "gone", body: "por quê?", deleted: true });
    expect(out).toContain("> - (deleted line)");
    expect(out).toContain("`a.txt:3`");
  });

  it("anchors multi-line selections as file:start-end with lines in order", () => {
    const out = formatReviewComment({ file: "src/foo.ts", line: 12, endLine: 14, code: "a\nb\nc", body: "olha isso" });
    expect(out).toContain("`src/foo.ts:12-14`");
    expect(out).toContain("> a\n> b\n> c");
  });
});

describe("languageForPath", () => {
  it("maps common extensions and Dockerfile", () => {
    expect(languageForPath("src/a.ts")).toBe("ts");
    expect(languageForPath("run.py")).toBe("py");
    expect(languageForPath("Dockerfile")).toBe("dockerfile");
    expect(languageForPath("noext")).toBe("");
  });
});

describe("getLocalReview", () => {
  it("returns no files on a clean tree", async () => {
    const dir = makeRepo();
    const review = await getLocalReview(dir);
    expect(review.files).toHaveLength(0);
    expect(review.base).toMatch(/^[0-9a-f]{40}$/);
  });

  it("covers unstaged edits, staged additions and untracked files", async () => {
    const dir = makeRepo();
    fs.writeFileSync(path.join(dir, "a.txt"), "one\nTWO\nthree\n");
    fs.writeFileSync(path.join(dir, "staged.txt"), "s\n");
    execSync("git add staged.txt", { cwd: dir });
    fs.writeFileSync(path.join(dir, "notes.txt"), "untracked\n");
    const review = await getLocalReview(dir);
    const byPath = Object.fromEntries(review.files.map((f) => [f.path, f]));
    expect(byPath["a.txt"].status).toBe("modified");
    expect(byPath["a.txt"].hunks[0].lines.some((l) => l.type === "add" && l.text === "TWO")).toBe(true);
    expect(byPath["staged.txt"].status).toBe("added");
    expect(byPath["notes.txt"].status).toBe("added");
    expect(byPath["notes.txt"].hunks[0].lines[0]).toMatchObject({ type: "add", newNo: 1 });
  });

  it("reports a patch past its read buffer as truncated, not as no changes", async () => {
    const dir = makeRepo();
    const line = "y".repeat(99) + "\n";
    fs.writeFileSync(path.join(dir, "a.txt"), line.repeat(170_000)); // 17 MB, past the 16 MB buffer
    const review = await getLocalReview(dir);
    expect(review.truncated).toBe(true);
    expect(review.files).toHaveLength(0);
  });

  it("rejects flag-like refs and non-repos", async () => {
    const dir = makeRepo();
    await expect(getLocalReview(dir, { ref: "--stat" })).rejects.toThrow(/invalid ref/);
    await expect(getLocalReview(os.tmpdir() + "/ra-review-nope-" + Date.now())).rejects.toThrow();
  });
});

describe("review HTTP routes", () => {
  let servers: http.Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
    servers = [];
  });

  async function listen(handler: http.RequestListener): Promise<string> {
    const server = http.createServer(handler);
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no address");
    return `http://127.0.0.1:${address.port}`;
  }

  it("serves the review page at the root", async () => {
    const base = await listen(createReviewHandler());
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expect(await res.text()).toContain("Review changes");
    expect(REVIEW_PAGE).toContain("api/review");
  });

  it("keeps /review as an alias for the root page", async () => {
    const base = await listen(createReviewHandler());
    const res = await fetch(`${base}/review`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Review changes");
  });

  it("does not expose the removed session canvas API", async () => {
    const base = await listen(createReviewHandler());
    const res = await fetch(`${base}/api/sessions`);
    expect(res.status).toBe(404);
  });

  it("proxies /api/review query to the loader", async () => {
    const seen: Array<{ root: string; ref: string; file?: string }> = [];
    const base = await listen(
      createReviewHandler({
        loadReview: async (root, ref, file) => {
          seen.push({ root, ref, file });
          return { root, ref, files: [] };
        },
      }),
    );
    const res = await fetch(`${base}/api/review?ref=HEAD&file=a.txt&repo=%2Frepo`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ root: "/repo", ref: "HEAD", files: [] });
    expect(seen).toEqual([{ root: "/repo", ref: "HEAD", file: "a.txt" }]);
  });

  it("maps a non-repo loader failure to 404", async () => {
    const base = await listen(
      createReviewHandler({
        loadReview: async () => {
          throw new Error("not a git repository: /tmp/x");
        },
      }),
    );
    const res = await fetch(`${base}/api/review?repo=%2Ftmp%2Fx`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not a git repository: /tmp/x" });
  });

  it("rejects a request without a repo parameter", async () => {
    const base = await listen(createReviewHandler({ loadReview: async () => ({}) }));
    const res = await fetch(`${base}/api/review?ref=HEAD`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "repo query parameter is required" });
  });

  it("rejects a relative repo path", async () => {
    const base = await listen(createReviewHandler({ loadReview: async () => ({}) }));
    const res = await fetch(`${base}/api/review?repo=relative%2Frepo`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "repo must be an absolute path" });
  });
});

describe("review page script", () => {
  function fakeElement() {
    const listeners: (() => void)[] = [];
    return {
      innerHTML: "",
      textContent: "",
      hidden: false,
      style: {},
      children: [],
      listeners,
      click() { for (const listener of listeners) listener(); },
      addEventListener: (_type: string, listener: () => void) => { listeners.push(listener); },
      appendChild: () => {},
      querySelectorAll: () => [],
    };
  }

  function runPage(search: string, stored: Record<string, string> = {}) {
    const elements = new Map<string, ReturnType<typeof fakeElement>>();
    const fetched: string[] = [];
    const store = new Map(Object.entries(stored));
    const localStorage = {
      get length() { return store.size; },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    };
    const created: Created[] = [];
    const context = vm.createContext({
      location: { search },
      URLSearchParams,
      localStorage,
      setTimeout,
      fetch: (url: string) => { fetched.push(url); return new Promise(() => {}); },
      document: {
        getElementById: (id: string) => {
          if (!elements.has(id)) elements.set(id, fakeElement());
          return elements.get(id);
        },
        createElement: (tag: string) => { const element = createdElement(tag); created.push(element); return element; },
        addEventListener: () => {},
        querySelectorAll: () => [],
      },
    });
    vm.runInContext(REVIEW_SCRIPT, context);
    return { context, elements, fetched, store, created };
  }

  interface Created {
    tagName: string; className: string; innerHTML: string; textContent: string; type?: string;
    attributes: Map<string, string>; children: Created[]; listeners: Map<string, (() => void)[]>;
    setAttribute(name: string, value: string): void; getAttribute(name: string): string | null; click(): void;
  }

  function createdElement(tagName: string): Created {
    const element: Created & Record<string, unknown> = {
      tagName, className: "", innerHTML: "", textContent: "", attributes: new Map(), children: [], listeners: new Map(),
      style: {}, classList: { add() {}, remove() {} },
      setAttribute(name, value) { this.attributes.set(name, String(value)); },
      getAttribute(name) { return this.attributes.get(name) ?? null; },
      appendChild(child: Created) { this.children.push(child); return child; },
      addEventListener(type: string, listener: () => void) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); },
      querySelector: () => null,
      querySelectorAll: () => [],
      click() { for (const listener of this.listeners.get("click") ?? []) listener(); },
    };
    return element;
  }

  const DIFF = {
    ref: "HEAD",
    files: [
      { path: "a.ts", status: "modified", hunks: [{ header: "@@ -1,2 +1,2 @@", lines: [{ type: "context", text: "x", oldNo: 1, newNo: 1 }, { type: "add", text: "y", newNo: 2 }] }] },
      { path: "b.ts", status: "added", hunks: [{ header: "@@ -0,0 +1 @@", lines: [{ type: "add", text: "z", newNo: 1 }] }] },
    ],
  };

  function sections(page: ReturnType<typeof runPage>) {
    return page.created.filter((element) => element.tagName === "section");
  }
  function toggles(page: ReturnType<typeof runPage>) {
    return page.created.filter((element) => element.className === "ftoggle");
  }

  it("folds a file under its heading and keeps it folded while its diff is the same", () => {
    const page = runPage("?repo=%2Ftmp%2Fx");
    vm.runInContext(`render(${JSON.stringify(DIFF)})`, page.context);
    expect(sections(page).map((section) => section.className)).toEqual(["file", "file"]);
    expect(toggles(page)[0].getAttribute("aria-expanded")).toBe("true");
    expect(toggles(page)[0].innerHTML).toContain("1 line");

    toggles(page)[0].click();
    expect(sections(page)[0].className).toBe("file folded");
    expect(toggles(page)[0].getAttribute("aria-expanded")).toBe("false");
    expect(Object.keys(JSON.parse(page.store.get("codedeck.review.folded:/tmp/x")!))).toEqual(["a.ts"]);

    const again = runPage("?repo=%2Ftmp%2Fx", Object.fromEntries(page.store));
    vm.runInContext(`render(${JSON.stringify(DIFF)})`, again.context);
    expect(sections(again).map((section) => section.className)).toEqual(["file folded", "file"]);

    const edited = { ...DIFF, files: [{ ...DIFF.files[0], hunks: [{ ...DIFF.files[0].hunks[0], header: "@@ -1,3 +1,3 @@" }] }, DIFF.files[1]] };
    const changed = runPage("?repo=%2Ftmp%2Fx", Object.fromEntries(page.store));
    vm.runInContext(`render(${JSON.stringify(edited)})`, changed.context);
    expect(sections(changed)[0].className).toBe("file");
  });

  it("folds and unfolds every file with one button", () => {
    const page = runPage("?repo=%2Ftmp%2Fx");
    vm.runInContext(`render(${JSON.stringify(DIFF)})`, page.context);
    const foldAll = page.elements.get("foldAll")!;
    expect(foldAll.textContent).toBe("Collapse all");
    expect(foldAll.hidden).toBe(false);
    foldAll.click();
    expect(sections(page).map((section) => section.className)).toEqual(["file folded", "file folded"]);
    expect(foldAll.textContent).toBe("Expand all");
    foldAll.click();
    expect(sections(page).map((section) => section.className)).toEqual(["file", "file"]);
    expect(foldAll.textContent).toBe("Collapse all");
  });

  it("reopens a folded file whose lines changed but kept their count", () => {
    const page = runPage("?repo=%2Ftmp%2Fx");
    vm.runInContext(`render(${JSON.stringify(DIFF)})`, page.context);
    toggles(page)[1].click();
    const rewritten = { ...DIFF, files: [DIFF.files[0], { ...DIFF.files[1], hunks: [{ ...DIFF.files[1].hunks[0], lines: [{ type: "add", text: "w", newNo: 1 }] }] }] };
    const again = runPage("?repo=%2Ftmp%2Fx", Object.fromEntries(page.store));
    vm.runInContext(`render(${JSON.stringify(rewritten)})`, again.context);
    expect(sections(again).map((section) => section.className)).toEqual(["file", "file"]);
  });

  it("opens a folded file when it is picked from the file list", () => {
    const page = runPage("?repo=%2Ftmp%2Fx");
    vm.runInContext(`render(${JSON.stringify(DIFF)})`, page.context);
    toggles(page)[0].click();
    page.created.filter((element) => element.tagName === "a")[0].click();
    expect(sections(page)[0].className).toBe("file");
  });

  it("sends the repo from the page query on the review request", () => {
    const page = runPage("?repo=%2Ftmp%2Fx&ref=HEAD");
    expect(page.fetched).toHaveLength(1);
    const url = new URL(page.fetched[0], "http://127.0.0.1/");
    expect(url.pathname).toBe("/api/review");
    expect(url.searchParams.get("repo")).toBe("/tmp/x");
    expect(url.searchParams.get("ref")).toBe("HEAD");
  });

  it("shows the no-repo message and fetches nothing without a repo", () => {
    const page = runPage("?ref=HEAD");
    expect(page.fetched).toEqual([]);
    expect(page.elements.get("main")?.innerHTML).toContain("Open this page with codedeck review inside a repository.");
  });

  it("keys drafts by repo and ignores drafts from another repo", () => {
    const draft = JSON.stringify({ code: "two", body: "other repo note" });
    const page = runPage("?repo=%2Ftmp%2Fx", { "codedeck-review:/tmp/other:a.txt:2": draft });

    vm.runInContext('saveDraft("a.txt", 3, { code: "three", body: "note" })', page.context);

    expect([...page.store.keys()]).toContain("codedeck-review:/tmp/x:a.txt:3");
    const drafts = vm.runInContext("allDrafts()", page.context) as Array<{ file: string; line: number; body: string }>;
    expect(drafts.map((d) => ({ file: d.file, line: d.line, body: d.body }))).toEqual([{ file: "a.txt", line: 3, body: "note" }]);
  });
});

describe("review page in the console shell", () => {
  it("renders the sidebar with Review marked current", () => {
    expect(REVIEW_PAGE).toContain('<a href="/review" aria-current="page">');
    expect([...REVIEW_PAGE.matchAll(/<a href="([^"]+)" aria-current="page">/g)].map((match) => match[1])).toEqual(["/review"]);
    expect(REVIEW_PAGE).not.toContain('class="topbar"');
  });

  it("declares no color of its own", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../src/web/review-page.ts", import.meta.url), "utf8");
    expect(source.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g)).toBeNull();
    expect(source).not.toContain("renderTopBar");
  });

  it("speaks English", () => {
    expect(REVIEW_PAGE).toContain("Review changes");
    expect(REVIEW_PAGE).toContain("Copy all (");
    expect(REVIEW_PAGE).not.toMatch(/Copiar|Enviar|Editar|Excluir|Limpar|carregando|coment[áa]rio|arquivo|truncado|arraste/i);
  });
});
