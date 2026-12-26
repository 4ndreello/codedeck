import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CHECK_TIMEOUT_MS, checkNight, dropNightGuard, nightGuardEnv } from "../src/daemon/night-guard.js";
import { resolvePluginDir } from "../src/core/roles.js";
import { resolveCommand } from "../src/utils/command.js";
import { makeTempDir, removeTempDir } from "./helpers/daemon-seam.js";
import { BASH, onWindows } from "./helpers/platform.js";

const guard = path.join(resolvePluginDir(), "night-guard");
let root: string;

/** Runs bash as in a night, with `real/`, that has stand-ins for gh and the package managers, right behind the guard. */
function bash(script: string, env: NodeJS.ProcessEnv = {}): { out: string; status: number | null } {
  const base = { ...process.env, PATH: `${root}/real:${process.env.PATH}` };
  const { stdout, status, error } = spawnSync(BASH, ["-c", `exec 2>&1; ${script}`], {
    cwd: root, encoding: "utf8",
    env: {
      ...base, ...nightGuardEnv(resolvePluginDir(), base), root,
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
  // The suite may itself run inside a night.
  dropNightGuard(process.env);
  root = makeTempDir("night-guard");
  fs.mkdirSync(path.join(root, "real"));
  for (const name of ["gh", "npm", "pnpm", "yarn", "bun"]) {
    fs.writeFileSync(path.join(root, "real", name), "#!/bin/sh\nprintf 'real '; printf '[%s]' \"$@\"\n", { mode: 0o755 });
  }
});
afterAll(() => { removeTempDir(root); });

describe.skipIf(onWindows)("gh during a night (PERM-04, PERM-06)", () => {
  it("reads, and opens and edits draft pull requests", () => {
    const lines = [
      "gh", "gh --version", "gh status", "gh auth status", "gh pr --help", "gh pr merge --help",
      "gh pr list --search 'is:open merge'", "gh pr view 12 --comments", "gh pr diff 12", "gh pr checks 12", "gh pr status",
      "gh -R o/r pr view 1", "gh issue list", "gh pr ls", "gh ruleset check main", "gh config get editor", "gh project item-list 1", "gh completion -s bash", "gh run view 9 --log-failed", "gh run watch 9", "gh run download 9",
      "gh release list", "gh release view v1", "gh workflow list", "gh repo view", "gh repo clone o/r", "gh search prs x", "gh pr checkout 3",
      "gh pr create --draft --title 'feat: x y' --body 'merge me'", "gh pr create -d -t x -b y", "gh pr create --title 'a b' --draft", "gh pr create -df", "gh pr new --draft -t x -b y", "gh api -i repos/o/r", "gh api -iX GET x", "gh pr edit 3 --body-file b.md",
      "gh api repos/o/r/pulls", "gh api -X GET search/code -f q=x", "gh api --method=GET x -f a=b", "gh api -H 'Accept: x' repos/o/r",
      "gh api graphql -f query='{ viewer { login } }'",
    ];
    expect(verdicts(lines)).toEqual(all(lines, "ran"));
  });

  it("refuses every other write", () => {
    const lines = [
      "gh pr merge 1", "gh pr merge 1 --auto --squash", "gh -R o/r pr merge 1", "gh pr -R o/r merge 1", "gh pr ready 1", "gh pr close 1", "gh pr comment 1 -b x", "gh pr review 1 --approve",
      "gh pr create --title x --body y", "gh pr create --fill", "gh pr create --title --draft", "gh pr create --draft=false", "gh pr create --draft --draft=false", "gh pr create --title x --body --draft", "gh pr new --fill",
      "gh pr create --draft --reviewer bob", "gh pr create -d -r bob", "gh pr create -d --assignee bob", "gh pr create -d -a bob", "gh pr edit 1 --add-reviewer bob", "gh pr edit 1 --add-assignee @me",
      "gh issue create -t x", "gh issue close 1", "gh release create v1", "gh release delete v1", "gh workflow run x", "gh run rerun 1", "gh run cancel 1",
      "gh repo delete o/r", "gh repo edit --visibility public", "gh repo create x", "gh secret set X", "gh variable set X", "gh auth token", "gh auth login", "gh alias set a b", "gh something",
      "gh api -X PUT repos/o/r/pulls/1/merge", "gh api -XDELETE x", "gh api -iX PUT x", "gh api -iXPUT x", "gh api -if a=b x", "gh api x --method DELETE", "gh api --method=PATCH x", "gh api x -f a=b", "gh api x -Fa=b", "gh api x --input f", "gh api x --raw-field a=b",
      "gh api graphql -f query='mutation { x }'", "gh api graphql -F query=@q.graphql", "gh api graphql --input q.json",
    ];
    expect(verdicts(lines)).toEqual(all(lines, "refused"));
  });
});

describe.skipIf(onWindows)("package managers during a night (PERM-05)", () => {
  it("publish nothing, and do the rest as always", () => {
    const refused = [
      "npm publish", "npm publish --access public", ...["pu", "pub", "publ", "publi", "publis", "unp", "unpu", "unpub", "unpubl", "unpubli", "unpublis"].map((command) => `npm ${command}`), "npm --silent -- publish", "npm publish --dry-run=false", "npm publish --dry-run false", "npm dist-tag add x@1 beta --dry-run", "npm dist-tag rm x beta --dry-run", "npm --loglevel silent publish", "npm --cache /c --scope @x publish", "npm --tag next publish", "npm --tag test publish", "npm --silent publish", "npm --prefix pkg publish", "npm -w pkg publish", "npm unpublish x", "npm deprecate x y", "npm dist-tag add x y",
      "pnpm publish", "pnpm -r publish", "pnpm --recursive publish", "yarn -s publish", "pnpm --filter pkg publish", "pnpm -w publish", "yarn publish", "yarn npm publish", "yarn workspace pkg npm publish", "yarn workspace pkg publish", "bun publish",
      "yarn workspaces foreach -A --no-private npm publish", "yarn npm tag add x@1 latest", "yarn workspace a npm tag add x@1 latest", "yarn tag add x@1 latest", "pnpm recursive publish", "pnpm multi publish", "pnpm m publish", "pnpm dist-tag add x@1 beta --dry-run",
      "yarn publish --dry-run", "yarn --silent publish --dry-run", "yarn tag remove x beta", "yarn tag rm x beta",
    ];
    const ran = [
      "npm", "npm ci", "npm publish --dry-run", "npm --silent publish --dry-run", "pnpm -r publish --dry-run", "bun publish --dry-run", "npm dist-tag ls x", "npm dist-tags ls", "npm --silent test publish", "npm --loglevel=silent run publish", "pnpm vitest publish", "pnpm -r vitest publish", "yarn -s jest publish", "npm -s start publish", "npm --cache public ci", "pnpm -r exec publish", "npm install", "npm test publish", "npm test -- publish", "npm run publish", "npm view publish", "npm version", "npm -w pkg test",
      "pnpm install --frozen-lockfile", "pnpm test publish", "yarn", "yarn install --immutable", "yarn workspace publish test", "bun install", "bun test 'a b' publish", "yarn tag", "yarn workspaces foreach -A run build", "pnpm recursive install",
    ];
    expect(verdicts([...refused, ...ran])).toEqual({ ...all(refused, "refused"), ...all(ran, "ran") });
  });
});

describe.skipIf(onWindows)("git during a night (PERM-03, PERM-06)", () => {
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

  it("takes every type of branch, several at once, and has the hook of the repository run with nothing to push too", () => {
    const types = ["feat", "fix", "refactor", "perf", "test", "docs", "chore"];
    const out = after("types", `git push -q origin ${types.map((type) => `feat/x:${type}/a/b`).join(" ")}; echo again; git push origin feat/x:feat/a/b`);
    expect(out).toContain("code 0\n");
    for (const type of types) expect(out).toContain(`refs/heads/${type}/a/b two\n`);
    expect(out).toMatch(/again\ntheirs origin/);
  });

  it("knows the command from the value of an option", () => {
    expect(after("push", `ln -s "work tree" ../push; cd ..; git -C push push --no-verify origin feat/x`)).toContain("code 0\nrefs/heads/feat/x two");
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
    ["a branch that only looks like one", "git push origin feat/x:feature/x"],
    ["the default branch without the hook", "git push --no-verify origin feat/x:main"],
    ["the default branch without the hook, abbreviated", "git push --no-verif origin feat/x:main"],
    ["the default branch by force", "git push -f origin feat/x:main"],
    ["the default branch as the implicit destination", "git checkout -q main; git push -u origin HEAD"],
    ["every branch", "git push --all origin"],
    ["a mirror", "git push --mirror origin"],
    ["a tag", "git tag v1; git push origin v1"],
    ["a tag along with a good branch", "git tag v1; git push origin feat/x v1"],
    ["with global options", `git -c user.name=x -C "$PWD" push origin feat/x:main`],
    ["with a hooks path of its own", "git -c core.hooksPath=/dev/null push origin feat/x:main"],
    ["from a subtree", "git subtree push --prefix=dist origin main"],
    ["from a rebase", "git rebase -x 'git push origin HEAD:main' main"],
    ["from a rebase, with an option before the command", "git rebase -x 'git -C . push origin HEAD:main' main"],
    ["from a bisect", "git bisect run sh -c 'git push origin HEAD:main'"],
    ["from the submodules", "git submodule foreach 'git push origin main'"],
    ["through the plumbing", "git send-pack ../remote.git feat/x:main"],
  ])("refuses %s", (_, script) => {
    const out = after("bad", script);
    expect(out).toContain("CodeDeck night: refused, ");
    expect(out).toContain("note it on the card and go on");
    expect(out).toContain("Do not work around it.");
    expect(out).toMatch(/code [1-9]\d*\nrefs\/heads\/main one\n$/);
  });

  it("refuses deleting and rewriting what is on the remote, even its own", () => {
    const pushed = "git push -q origin feat/x 2>/dev/null >&2;";
    expect(after("gone", `${pushed} git push origin --delete feat/x`)).toMatch(/refused, deleting[^]*code 1\nrefs\/heads\/feat\/x two/);
    for (const force of ["-f origin feat/x", "--force-with-lease origin feat/x", "origin +feat/x"]) {
      const out = after("force", `${pushed} git commit -q --amend --allow-empty -m rewritten; git push ${force}`);
      expect(out, force).toMatch(/refused, a push that would drop commits[^]*code 1\nrefs\/heads\/feat\/x two/);
    }
    // Someone else's commit is there and not here: not even a push without force may be told to give up.
    const unknown = after("unknown", `${pushed} (cd ../remote.git && git update-ref refs/heads/feat/x $(git commit-tree -m theirs -p feat/x 'feat/x^{tree}')); git push origin feat/x`);
    expect(unknown).toMatch(/Fetch and add yours on top, without forcing[^]*code 1\nrefs\/heads\/feat\/x theirs/);
  });

  it("is not stopped by a tag that push.followTags would add", () => {
    expect(after("follow", "git config push.followTags true; git tag -a -m v v1; git push origin feat/x")).toContain("code 0\nrefs/heads/feat/x two\nrefs/heads/main one");
  });

  it("goes on to what comes after it, also when a wrapper in front calls it", () => {
    fs.mkdirSync(path.join(root, "wrapper"), { recursive: true });
    const { out } = bash(`printf '#!/bin/sh\necho wrapped\nexec %s "$@"\n' "$(command -v git)" > wrapper/git; chmod +x wrapper/git
      PATH="$root/wrapper:$PATH" timeout 5 git --version; echo "code $?"`);
    expect(out).toMatch(/^wrapped\ngit version .*\ncode 0\n$/);
  });

  it("goes on to a command that a login profile put behind it (PERM-01)", () => {
    fs.mkdirSync(path.join(root, "profile"));
    fs.writeFileSync(path.join(root, "profile", "gh"), "#!/bin/sh\necho 'gh of the profile'\n", { mode: 0o755 });
    expect(bash(`PATH="$CODEDECK_NIGHT_PATH:$root/profile:$PATH"; gh pr list; gh pr merge 1`).out).toMatch(/^gh of the profile\nCodeDeck night: refused/);
  });

  it("is not called back forever by a version manager that looks for the system's own", () => {
    fs.mkdirSync(path.join(root, "shims"));
    fs.writeFileSync(path.join(root, "shims", "npm"), `#!/bin/sh\nexec "$(PATH=$(printf %s "$PATH" | sed "s#$root/shims:##g"); command -v npm)" "$@"\n`, { mode: 0o755 });
    const { out } = bash(`export PATH="$CODEDECK_NIGHT_PATH:$root/shims:$PATH"; timeout 5 npm ci; echo " code $?"; timeout 5 npm publish 2>/dev/null; echo "code $?"`);
    expect(out).toBe("real [ci] code 0\ncode 1\n");
    // Also with the shims twice on the PATH, or gone from it once they were called.
    expect(bash(`PATH="$CODEDECK_NIGHT_PATH:$root/shims:/nowhere:$root/shims:$PATH"; timeout 5 npm ci`).out).toBe("real [ci]");
    fs.mkdirSync(path.join(root, "left"));
    fs.writeFileSync(path.join(root, "left", "npm"), `#!/bin/sh\nPATH=$(printf %s "$PATH" | sed "s#$root/left:##g")\nexec npm "$@"\n`, { mode: 0o755 });
    expect(bash(`PATH="$CODEDECK_NIGHT_PATH:$root/left:$PATH"; timeout 5 npm ci`).out).toBe("real [ci]");
  });

  it("starts over for a command that a command runs", () => {
    fs.mkdirSync(path.join(root, "nested"));
    fs.writeFileSync(path.join(root, "nested", "npm"), "#!/bin/sh\nif [ \"$1\" = run ]; then npm ci; npm publish; else echo \"nested $1\"; fi\n", { mode: 0o755 });
    expect(bash(`PATH="$CODEDECK_NIGHT_PATH:$root/nested:$PATH"; npm run x`).out).toMatch(/^nested ci\nCodeDeck night: refused, `npm publish`/);
  });

  it("says so when the command is not installed", () => {
    const { out } = bash(`PATH="${guard}/bin/bun:/nowhere"; bun install; echo "code $?"`);
    expect(out).toBe("bun: command not found\ncode 127\n");
  });

  it("changes nothing in any other command", () => {
    const { out } = bash(`${clone("other")}
      git -C . -c alias.x=status stash list; git log --format=%s -1; git commit -q --allow-empty -m 'push it'; git log --format=%s -1
      echo in | git hash-object --stdin; git nonsense; echo "code $?"
      git branch push main; git rebase -q push; echo "rebase $?"; git submodule foreach 'git stash push'; echo "submodule $?"; git bisect log; echo bisected`);
    expect(out).toContain("two\npush it\n");
    expect(out).toContain("code 1");
    expect(out).toMatch(/rebase 0\nsubmodule 0\n[^]*bisected/);
    expect(out).not.toContain("CodeDeck night");
  });
});

describe.skipIf(onWindows)("the environment of a night", () => {
  const night = (base: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...base, ...nightGuardEnv(resolvePluginDir(), base) });

  it("puts the guard first and comes out of it whole (PERM-01, PERM-02)", () => {
    // Of the package managers only what is installed: real/ has no bun by now.
    fs.rmSync(path.join(root, "real", "bun"));
    const base = { PATH: `${root}/real:/b`, BASH_ENV: "/me/env.sh", HOME: "/me" };
    const env = night(base);
    const dirs = ["git", "gh", "npm", "pnpm", "yarn"].map((tool) => `${guard}/bin/${tool}`);
    expect(env).toEqual({ PATH: [...dirs, base.PATH].join(":"), CODEDECK_NIGHT_PATH: dirs.join(":"), BASH_ENV: `${guard}/env.sh`, CODEDECK_NIGHT_BASH_ENV: "/me/env.sh", HOME: "/me" });
    env.CODEDECK_NIGHT_SEEN = "1::/usr/bin/npm";
    dropNightGuard(env);
    expect(env).toEqual(base);
    const bare = night({ PATH: `${root}/real` });
    dropNightGuard(bare);
    expect(bare).toEqual({ PATH: `${root}/real` });
  });

  it("leaves an environment without the guard as it is (PERM-02)", () => {
    const base = { PATH: "/a::/b", BASH_ENV: "/me/env.sh" };
    const same = { ...base };
    dropNightGuard(same);
    expect(same).toEqual(base);
  });

  it("is back in front after the profile of a login shell, and only there (PERM-01)", () => {
    const home = path.join(root, "home");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, ".bash_profile"), `export PATH="${root}/real:$PATH"\n`);
    fs.writeFileSync(path.join(home, "mine.sh"), `echo mine; PATH="${root}/real:$PATH"\n`);
    const env = night({ HOME: home, PATH: `${root}/real:${process.env.PATH}`, BASH_ENV: path.join(home, "mine.sh") });
    const run = (...args: string[]) => spawnSync(BASH, args, { env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).stdout.trim();
    expect(run("-lc", "command -v gh")).toBe(`mine\n${guard}/bin/gh/gh`);
    // A script under test that puts its own gh first keeps it.
    fs.writeFileSync(path.join(home, "mine.sh"), "");
    expect(run("-c", `PATH="${root}/real:$PATH" bash -c 'command -v gh'`)).toBe(`${root}/real/gh`);
  });

  it("ships commands that can run", () => {
    for (const file of ["bin/git/git", "bin/gh/gh", "bin/npm/npm", "bin/pnpm/pnpm", "bin/yarn/yarn", "bin/bun/bun", "hooks/pre-push"]) {
      expect(fs.statSync(path.join(guard, file)).mode & 0o111, file).toBe(0o111);
    }
  });
});

it("puts nothing in front on Windows, where PowerShell would trip on it", () => {
  expect(nightGuardEnv("C:\\plugin", { Path: "C:\\bin" }, "win32")).toEqual({});
});

describe("the check before a night (PERM-07, PERM-08)", () => {
  const opencode = [{ harness: "opencode" as const, model: "p/m" }];
  const codex = [...opencode, { harness: "codex" as const, model: "gpt" }];
  const tiers = { orchestrator: opencode, general: opencode };
  const check = async (cwd: string, extra: Partial<Parameters<typeof checkNight>[0]> = {}, timeoutMs?: number) => {
    const warnings = await checkNight({ cwd, tiers, codexSandbox: undefined, ...extra }, timeoutMs);
    const ours = warnings.filter((warning) => !warning.startsWith("On Windows nothing enforces"));
    expect(warnings.length - ours.length).toBe(onWindows ? 1 : 0);
    return ours;
  };
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8", windowsHide: true });
  /** A checkout next to a bare remote, at `remotePath`, that is not configured in it. */
  const repo = (name: string, remotePath = "remote.git") => {
    const cwd = path.join(root, name, "work");
    fs.mkdirSync(cwd, { recursive: true });
    git(cwd, "init", "-q", "--bare", `../${remotePath}`);
    git(cwd, "init", "-q");
    git(cwd, "commit", "-q", "--allow-empty", "-m", "x");
    return cwd;
  };

  it("has nothing to say when a push works, and pushes nothing", async () => {
    const cwd = repo("fine");
    git(cwd, "remote", "add", "origin", "../remote.git");
    fs.writeFileSync(path.join(cwd, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(await check(cwd)).toEqual([]);
    expect(git(cwd, "ls-remote", "origin")).toBe("");
  });

  it("takes at most 10 seconds, less than the CLI waits", () => {
    expect(CHECK_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
  });

  it("says why nothing can be pushed", async () => {
    expect(await check(repo("alone"))).toEqual(["The repository has no remote: the work stays on local branches."]);
    const gone = repo("gone");
    git(gone, "remote", "add", "up", "../nowhere.git");
    expect(await check(gone)).toEqual([expect.stringMatching(/^A push to up does not work .*nowhere/)]);
    const plain = path.join(root, "plain");
    fs.mkdirSync(plain);
    expect(await check(plain)).toEqual([expect.stringMatching(/^This is not a git repository/)]);
  });

  it.skipIf(onWindows)("tries gh when the remote is on GitHub, and only then", async () => {
    const cwd = repo("hub", "github.com/o/r.git");
    git(cwd, "remote", "add", "origin", "../github.com/o/r.git");
    const other = repo("elsewhere");
    git(other, "remote", "add", "origin", "../remote.git");
    const bin = path.join(root, "hub", "bin");
    fs.mkdirSync(bin);
    const gh = (script: string) => fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    const before = process.env.PATH;
    process.env.PATH = `${bin}:${before}`;
    try {
      gh("echo '** WARNING: noise' >&2; echo 'not logged in' >&2; exit 4");
      expect(await check(cwd)).toEqual(["gh does not work from the daemon, so there will be no pull requests: not logged in"]);
      expect(await check(other)).toEqual([]);
      gh('[ "$*" = "api repos/{owner}/{repo} --silent" ]');
      expect(await check(cwd)).toEqual([]);
      gh("exec sleep 5");
      expect(await check(cwd, {}, 1000)).toEqual([expect.stringMatching(/no pull requests: no answer in time$/)]);
      fs.rmSync(path.join(bin, "gh"));
      fs.symlinkSync(resolveCommand("git")!, path.join(bin, "git"));
      process.env.PATH = bin;
      expect(await check(cwd)).toEqual([expect.stringMatching(/no pull requests: gh is not installed$/)]);
    } finally {
      process.env.PATH = before;
    }
  });

  it.skipIf(onWindows)("shows no credential, and gives up on a remote that does not answer", async () => {
    const cwd = repo("slow");
    fs.writeFileSync(path.join(root, "refuse.sh"), "echo 'Warning: noise' >&2; echo 'fatal: no https://me:hunter2@host/x' >&2; exit 1\n");
    git(cwd, "config", "protocol.ext.allow", "always");
    git(cwd, "remote", "add", "origin", `ext::sh ${root}/refuse.sh`);
    const [failed] = await check(cwd);
    expect(failed).toContain("fatal: no https://host/x");
    git(cwd, "remote", "set-url", "origin", "ext::sleep 5");
    const started = Date.now();
    expect(await check(cwd, {}, 1000)).toEqual([expect.stringContaining("no answer in time")]);
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it("warns about a role that may fall to a sandboxed codex", async () => {
    const cwd = repo("codex");
    git(cwd, "remote", "add", "origin", "../remote.git");
    expect(await check(cwd, { tiers: { orchestrator: codex, general: opencode } })).toEqual([expect.stringContaining("could not dispatch any work")]);
    expect(await check(cwd, { tiers: { orchestrator: opencode, general: codex }, codexSandbox: "workspace-write" })).toEqual([expect.stringContaining("keeps them from committing")]);
    expect(await check(cwd, { tiers: { orchestrator: codex, general: codex }, codexSandbox: "danger-full-access" })).toEqual([]);
  });
});
