// Settings for the Quest AI scripts, read the way the app reads them: what is already set wins, then
// .env.local, then .env. In the Docker image there is no file: the container's settings are used.
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export function loadEnv(names: string[]) {
  for (const file of [".env.local", ".env"]) {
    if (!existsSync(file)) continue;
    const env = parseEnv(readFileSync(file, "utf8")) as Record<string, string>;
    for (const name of names) if (env[name]) process.env[name] ||= env[name];
  }
}
