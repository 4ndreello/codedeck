// Tests point HOME at a temp directory to keep the real one out of reach.
// os.homedir() reads USERPROFILE on Windows and would ignore that, so there
// it follows HOME whenever a test has set it.
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";

if (process.platform === "win32") {
  const homedir = os.homedir;
  os.homedir = () => process.env.HOME || homedir();
  syncBuiltinESMExports();
}
