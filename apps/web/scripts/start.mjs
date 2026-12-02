import { access, cp } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const standalone = resolve(".next", "standalone");
const workspaceApp = resolve(standalone, "apps", "web");
let directory = standalone;
try {
  await access(resolve(workspaceApp, "server.js"));
  directory = workspaceApp;
} catch {
  await access(resolve(standalone, "server.js"));
}

await cp(resolve(".next", "static"), resolve(directory, ".next", "static"), { recursive: true });
const port = process.argv.findIndex(argument => argument === "-p" || argument === "--port");
if (port !== -1 && process.argv[port + 1]) process.env.PORT = process.argv[port + 1];
process.env.HOSTNAME = process.env.WEB_HOSTNAME || "0.0.0.0";
await import(pathToFileURL(resolve(directory, "server.js")).href);
