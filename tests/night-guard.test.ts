import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkNight, dropNightGuard, nightGuardEnv } from "../src/daemon/night-guard.js";
import { resolvePluginDir } from "../src/core/roles.js";
import { makeTempDir, removeTempDir } from "./helpers/daemon-seam.js";
import { BASH, onWindows } from "./helpers/platform.js";

const guard = path.join(resolvePluginDir(), "night-guard");
let root: string;

/** Runs bash with the guard in front of the PATH and `real/`, with stand-ins for gh and the package managers, right behind. */
function bash(script: string, env: NodeJS.ProcessEnv = {}): { out: string; status: number | null } {
  const { stdout, status, error } = spawnSync(BASH, ["-c", `exec 2>&1
    root=$(cd "$ROOT" && pwd); PATH="$(cd "$GUARD/bin" && pwd):$root/real:$PATH"
    ${script}`], {
    cwd: root, encoding: "utf8",
    env: {
      ...process.env, GUARD: guard.replaceAll("\\", "/"), ROOT: root.replaceAll("\\", "/"),
      GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t",
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(root, "none"), ...env,
    },
  });
  if (error) throw error;
  return { out: stdout, status };
}

/** The verdict of the guard on each command line: `ran` when the real command got exactly those arguments. */
function verdicts(lines: readonly string[]): Record<string, string> {
  const script = lines.map((line) => `
    out=$(${line} 2>&1); code=$?
    want=$(set -- ${line}; shift; printf '[%s]' "$@")
    case $out in
      "real $want") echo ran ;;
      "CodeDeck night: refused, "*) [ $code -ne 0 ] && echo refused || echo "refused with 0" ;;
      *) echo "?? $code $out" | tr '\\n' ' '; echo ;;
    esac`).join("\n");
  const { out } = bash(script);
  const results = out.trim().split("\n");
  return Object.fromEntries(lines.map((line, index) => [line, results[index]!]));
}
const all = (lines: readonly string[], verdict: string) => Object.fromEntries(lines.map((line) => [line, verdict]));

beforeAll(() => {
  root = makeTempDir("night-guard");
  fs.mkdirSync(path.join(root, "real"));
  for (const name of ["gh", "npm", "pnpm", "yarn", "bun"]) {
    fs.writeFileSync(path.join(root, "real", name), "#!/bin/sh\nprintf 'real '; printf '[%s]' \"$@\"\n", { mode: 0o755 });
  }
});
afterAll(() => { removeTempDir(root); });

describe("gh during a night (PERM-04, PERM-06)", () => {
  it("reads, and opens and edits draft pull requests", () => {
    const lines = [
      "gh", "gh --version", "gh status", "gh auth status", "gh pr --help", "gh pr merge --help",
      "gh pr list --search 'is:open merge'", "gh pr view 12 --comments", "gh pr diff 12", "gh pr checks 12", "gh pr status",
      "gh -R o/r pr view 1", "gh issue list", "gh run view 9 --log-failed", "gh run watch 9", "gh run download 9",
      "gh release list", "gh release view v1", "gh workflow list", "gh repo view", "gh repo clone o/r", "gh search prs x", "gh pr checkout 3",
      "gh pr create --draft --title 'feat: x y' --body 'merge me'", "gh pr create -d -t x -b y", "gh pr create --title 'a b' --draft", "gh pr edit 3 --body-file b.md",
      "gh api repos/o/r/pulls", "gh api -X GET search/code -f q=x", "gh api --method=GET x -f a=b", "gh api -H 'Accept: x' repos/o/r",
      "gh api graphql -f query='{ viewer { login } }'",
    ];
    expect(verdicts(lines)).toEqual(all(lines, "ran"));
  });

  it("refuses every other write", () => {
    const lines = [
      "gh pr merge 1", "gh pr merge 1 --auto --squash", "gh -R o/r pr merge 1", "gh pr -R o/r merge 1", "gh pr ready 1", "gh pr close 1", "gh pr comment 1 -b x", "gh pr review 1 --approve",
      "gh pr create --title x --body y", "gh pr create --fill", "gh pr create --title --draft", "gh pr create --draft=false",
      "gh pr create --draft --reviewer bob", "gh pr create -d -r bob", "gh pr edit 1 --add-reviewer bob", "gh pr edit 1 --add-assignee @me",
      "gh issue create -t x", "gh issue close 1", "gh release create v1", "gh release delete v1", "gh workflow run x", "gh run rerun 1", "gh run cancel 1",
      "gh repo delete o/r", "gh repo edit --visibility public", "gh repo create x", "gh secret set X", "gh variable set X", "gh auth token", "gh auth login", "gh alias set a b", "gh something",
      "gh api -X PUT repos/o/r/pulls/1/merge", "gh api -XDELETE x", "gh api x --method DELETE", "gh api --method=PATCH x", "gh api x -f a=b", "gh api x -Fa=b", "gh api x --input f", "gh api x --raw-field a=b",
      "gh api graphql -f query='mutation { x }'", "gh api graphql -F query=@q.graphql", "gh api graphql --input q.json",
    ];
    expect(verdicts(lines)).toEqual(all(lines, "refused"));
  });
});

describe("package managers during a night (PERM-05)", () => {
  it("publish nothing, and do the rest as always", () => {
    const refused = [
      "npm publish", "npm publish --access public", "npm --prefix pkg publish", "npm -w pkg publish", "npm unpublish x", "npm deprecate x y", "npm dist-tag add x y",
      "pnpm publish", "pnpm -r publish", "pnpm --filter pkg publish", "pnpm -w publish", "yarn publish", "yarn npm publish", "yarn workspace pkg npm publish", "yarn workspace pkg publish", "bun publish",
    ];
    const ran = [
      "npm", "npm ci", "npm install", "npm test publish", "npm test -- publish", "npm run publish", "npm view publish", "npm version", "npm -w pkg test",
      "pnpm install --frozen-lockfile", "pnpm test publish", "yarn", "yarn install --immutable", "yarn workspace publish test", "bun install", "bun test 'a b' publish",
    ];
    expect(verdicts([...refused, ...ran])).toEqual({ ...all(refused, "refused"), ...all(ran, "ran") });
  });
});

describe("git during a night (PERM-03, PERM-06)", () => {
  /** A checkout of a remote with `main`, both `main` and the current `feat/x` one commit ahead, and a hook of its own that records what it gets. */
  const clone = (name: string) => `
    set -e; rm -rf "$root/${name}"; mkdir "$root/${name}"; cd "$root/${name}"
    git init -q --bare remote.git; git init -q -b main "work tree"; cd "work tree"
    git remote add origin ../remote.git; git commit -q --allow-empty -m one
    (cd ../remote.git && git fetch -q "../work tree" main:main)
    printf '#!/bin/sh\\necho "theirs $*"; cat\\nexit \${THEIRS:-0}\\n' > .git/hooks/pre-push; chmod +x .git/hooks/pre-push
    git branch feat/x; git commit -q --allow-empty -m ahead; git checkout -q feat/x; git commit -q --allow-empty -m two; set +e`;
  const remote = `; echo "code $?"; git --git-dir="$root/$name/remote.git" for-each-ref --format='%(refname) %(contents:subject)'`;
  const after = (name: string, script: string, env?: NodeJS.ProcessEnv) => bash(`name=${name}; ${clone(name)}\n${script}${remote}`, env).out;

  it("pushes a branch of its own, through the repository's own hook", () => {
    const out = after("own", "git push -u origin feat/x");
    expect(out).toContain("theirs origin ../remote.git");
    expect(out).toMatch(/refs\/heads\/feat\/x [0-9a-f]{40} refs\/heads\/feat\/x 0{40}/);
    expect(out).toContain("code 0\nrefs/heads/feat/x two\nrefs/heads/main one");
  });

  it("lets the repository's hook refuse, and --no-verify skip only that one", () => {
    expect(after("hook", "git push origin feat/x", { THEIRS: "1" })).toMatch(/code 1\nrefs\/heads\/main one/);
    const skipped = after("noverify", "git push --no-verify origin feat/x", { THEIRS: "1" });
    expect(skipped).not.toContain("theirs");
    expect(skipped).toContain("code 0\nrefs/heads/feat/x two");
  });

  it("finds the hook of a repository that keeps it elsewhere, from a worktree and with -C", () => {
    const out = after("husky", `
      mkdir .husky; mv .git/hooks/pre-push .husky/pre-push; git config core.hooksPath .husky; git add .husky; git commit -q -m three
      git worktree add -q ../wt -b fix/y; cd ..; git -C wt push origin fix/y`);
    expect(out).toContain("theirs origin ../remote.git");
    expect(out).toContain("code 0\nrefs/heads/fix/y three");
  });

  it.each([
    ["the default branch", "git push origin main"],
    ["a branch under another name", "git push origin feat/x:main"],
    ["a branch with a name of no type", "git branch wip; git push origin wip"],
    ["the default branch without the hook", "git push --no-verify origin feat/x:main"],
    ["the default branch by force", "git push -f origin feat/x:main"],
    ["the default branch as the implicit destination", "git checkout -q main; git push -u origin HEAD"],
    ["every branch", "git push --all origin"],
    ["a mirror", "git push --mirror origin"],
    ["a tag", "git tag v1; git push origin v1"],
    ["a tag along with a good branch", "git tag v1; git push origin feat/x v1"],
    ["with global options", `git -c user.name=x -C "$PWD" push origin feat/x:main`],
    ["with a hooks path of its own", "git -c core.hooksPath=/dev/null push origin feat/x:main"],
    ["through the plumbing", "git send-pack ../remote.git feat/x:main"],
  ])("refuses %s", (_, script) => {
    const out = after("bad", script);
    expect(out).toContain("CodeDeck night: refused, ");
    expect(out).toContain("note it on the card and go on");
    expect(out).toMatch(/code [1-9]\d*\nrefs\/heads\/main one\n$/);
  });

  it("refuses deleting and rewriting what is on the remote, even its own", () => {
    const pushed = "git push -q origin feat/x 2>/dev/null >&2;";
    expect(after("gone", `${pushed} git push origin --delete feat/x`)).toMatch(/refused, deleting[^]*code 1\nrefs\/heads\/feat\/x two/);
    for (const force of ["-f origin feat/x", "--force-with-lease origin feat/x", "origin +feat/x"]) {
      const out = after("force", `${pushed} git commit -q --amend --allow-empty -m rewritten; git push ${force}`);
      expect(out, force).toMatch(/refused, rewriting[^]*code 1\nrefs\/heads\/feat\/x two/);
    }
    // Someone else's commit is there and not here.
    const unknown = after("unknown", `${pushed} (cd ../remote.git && git update-ref refs/heads/feat/x $(git commit-tree -m theirs -p feat/x 'feat/x^{tree}')); git push -f origin feat/x`);
    expect(unknown).toMatch(/refused, rewriting[^]*code 1\nrefs\/heads\/feat\/x theirs/);
  });

  it("changes nothing in any other command", () => {
    const { out } = bash(`${clone("other")}
      git -C . -c alias.x=status stash list; git log --format=%s -1; git commit -q --allow-empty -m 'push it'; git log --format=%s -1
      echo in | git hash-object --stdin; git nonsense; echo "code $?"`);
    expect(out).toContain("two\npush it\n");
    expect(out).toContain("code 1");
    expect(out).not.toContain("CodeDeck night");
  });
});

describe("the environment of a night", () => {
  const key = onWindows ? "Path" : "PATH";
  const list = (...dirs: string[]) => dirs.join(path.delimiter);

  it("puts the guard first and comes out of it whole (PERM-01, PERM-02)", () => {
    const base = { [key]: list("/a", "/b"), BASH_ENV: "/me/env.sh", HOME: "/me" };
    const night = { ...base, ...nightGuardEnv("/plugin", base) };
    expect(night[key]).toBe(list(path.join("/plugin", "night-guard", "bin"), "/a", "/b"));
    expect(night).toMatchObject({ BASH_ENV: expect.stringMatching(/\/plugin\/night-guard\/env\.sh$/), HOME: "/me" });
    dropNightGuard(night);
    expect(night).toEqual(base);
  });

  it("leaves an environment without the guard as it is (PERM-02)", () => {
    const base = { [key]: list("/a", "/b"), BASH_ENV: "/me/env.sh" };
    const same = { ...base };
    dropNightGuard(same);
    expect(same).toEqual(base);
    const night: NodeJS.ProcessEnv = { ...nightGuardEnv("/plugin", { [key]: "/a" }) };
    dropNightGuard(night);
    expect(night).toEqual({ [key]: "/a" });
  });

  it.skipIf(onWindows)("is back in front after the profile of a login shell, and only there (PERM-01)", () => {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, ".bash_profile"), `export PATH="${root}/real:$PATH"\n`);
    fs.writeFileSync(path.join(home, "mine.sh"), "echo mine\n");
    const base = { HOME: home, PATH: process.env.PATH, BASH_ENV: path.join(home, "mine.sh") };
    const env = { ...base, ...nightGuardEnv(resolvePluginDir(), base) };
    const run = (...args: string[]) => spawnSync(BASH, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).stdout.trim();
    expect(run("-lc", "command -v gh")).toBe(`mine\n${guard}/bin/gh`);
    // A script under test that puts its own gh first keeps it.
    expect(run("-c", `PATH="${root}/real:$PATH" bash -c 'command -v gh'`)).toBe(`mine\nmine\n${root}/real/gh`);
  });

  it.skipIf(onWindows)("ships commands that can run", () => {
    for (const file of ["bin/git", "bin/gh", "bin/npm", "bin/pnpm", "bin/yarn", "bin/bun", "hooks/pre-push"]) {
      expect(fs.statSync(path.join(guard, file)).mode & 0o111, file).toBe(0o111);
    }
  });
});

describe("the check before a night (PERM-07, PERM-08)", () => {
  const opencode = [{ harness: "opencode" as const, model: "p/m" }];
  const codex = [...opencode, { harness: "codex" as const, model: "gpt" }];
  const tiers = { orchestrator: opencode, general: opencode };
  const check = (cwd: string, extra: Partial<Parameters<typeof checkNight>[0]> = {}, timeoutMs?: number) =>
    checkNight({ cwd, tiers, codexSandbox: undefined, ...extra }, timeoutMs);
  const repo = (name: string, script = "") => {
    bash(`rm -rf ${name}; mkdir ${name}; cd ${name}; git init -q --bare remote.git; git init -q work; cd work; git commit -q --allow-empty -m x; ${script}`);
    return path.join(root, name, "work");
  };

  it("has nothing to say when a push works, and pushes nothing", async () => {
    const cwd = repo("fine", "git remote add origin ../remote.git; printf '#!/bin/sh\\nexit 1\\n' > .git/hooks/pre-push; chmod +x .git/hooks/pre-push");
    expect(await check(cwd)).toEqual([]);
    expect(bash("git --git-dir=fine/remote.git for-each-ref").out).toBe("");
  });

  it("says why nothing can be pushed", async () => {
    expect(await check(repo("alone"))).toEqual(["The repository has no remote: the work stays on local branches."]);
    expect(await check(repo("gone", "git remote add up ../nowhere.git"))).toEqual([expect.stringMatching(/^A push to up does not work .*nowhere/)]);
    const plain = path.join(root, "plain");
    fs.mkdirSync(plain);
    expect(await check(plain)).toEqual([expect.stringMatching(/^This is not a git repository/)]);
  });

  it.skipIf(onWindows)("shows no credential, and gives up on a remote that does not answer", async () => {
    fs.writeFileSync(path.join(root, "refuse.sh"), "echo 'Warning: noise' >&2; echo 'fatal: no https://me:hunter2@host/x' >&2; exit 1\n");
    const cwd = repo("slow", `git remote add origin "ext::sh ${root}/refuse.sh"; git config protocol.ext.allow always`);
    const [failed] = await check(cwd);
    expect(failed).toContain("https://host/x");
    expect(failed).not.toContain("hunter2");
    bash(`cd slow/work; git remote set-url origin 'ext::sleep 5'`);
    const started = Date.now();
    expect(await check(cwd, {}, 1000)).toEqual([expect.stringContaining("no answer in 1 seconds")]);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it("warns about a role that may fall to a sandboxed codex", async () => {
    const cwd = repo("codex", "git remote add origin ../remote.git");
    expect(await check(cwd, { tiers: { orchestrator: codex, general: opencode } })).toEqual([expect.stringContaining("could not dispatch any work")]);
    expect(await check(cwd, { tiers: { orchestrator: opencode, general: codex }, codexSandbox: "workspace-write" })).toEqual([expect.stringContaining("keeps them from committing")]);
    expect(await check(cwd, { tiers: { orchestrator: codex, general: codex }, codexSandbox: "danger-full-access" })).toEqual([]);
  });
});
