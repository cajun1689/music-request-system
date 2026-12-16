import { app } from "electron";
import * as path from "path";
import * as fs from "fs";

// Only the separately built local rehearsal target uses this data directory.
// This must run before electron-store is initialized.
export const rehearsal = ["Gaslight Rehearsal", "DJ Bridge Preview"].includes(app.getName());
if (rehearsal) {
  const directory = path.join(app.getPath("appData"), app.getName());
  fs.mkdirSync(directory, { recursive: true });
  app.setPath("userData", directory);
  app.setPath("sessionData", directory);
}
