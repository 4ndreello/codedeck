// Makes two directories mean on Windows what the tests take them to mean.
import fs from "node:fs";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";

if (process.platform === "win32") {
  // Tests point HOME at a temp directory to keep the real one out of reach.
  // os.homedir() reads USERPROFILE and would ignore that, so it follows HOME
  // whenever a test has set it.
  const homedir = os.homedir;
  os.homedir = () => process.env.HOME || homedir();

  // The temp directory can come as a short name (C:\Users\RUNNER~1 on GitHub's
  // runner). git and realpath answer with the long one, and the two never
  // compare equal.
  const tmpdir = fs.realpathSync.native(os.tmpdir());
  os.tmpdir = () => tmpdir;

  syncBuiltinESMExports();
}
