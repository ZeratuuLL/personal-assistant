import { withDiagnostics, diagnosticStep, reportFailure, type FailureContext } from "./diagnostics.js";
import { createInterface } from "node:readline/promises";
import { FlightError } from "./errors.js";
import { pathToFileURL } from "node:url";
import { parseArgs, usage } from "./args.js";
import * as core from "./core.js";
import { renderResults } from "./render.js";
export function main(argv = process.argv.slice(2)): Promise<number> {
  return withDiagnostics(() => execute(argv));
}
async function execute(argv: string[]): Promise<number> {
  let context: FailureContext = {};
  try {
    const command = parseArgs(argv);
    context = command.kind === "search" ? {operation:"search", source:command.query.provider, profile:command.query.profile} : {operation:command.kind, ...("source" in command ? {source:command.source} : {}), ...("profile" in command ? {profile:command.profile} : {})};
    diagnosticStep("operation-started");
    switch (command.kind) {
      case "help": console.log(usage); break;
      case "sources": console.log(core.listSources().join("\n")); break;
      case "profiles": {
        const names = core.listProfiles(command.source).map(p => `${p.profile} · ${p.source}`);
        console.log(names.length ? names.join("\n") : `No profiles configured for ${command.source}. Use profile add --source ${command.source} --profile NAME.`);
        break;
      }
      case "profile-add": core.createProfile(command.source, command.profile); console.log(`Created ${command.source} profile '${command.profile}'.`); break;
      case "profile-delete": await core.deleteProfile(command.source, command.profile, command.confirmed); console.log("Local browser profile deleted."); break;
      case "auth-check": await core.checkAuthentication(command.source, command.profile); console.log(`${command.source} profile '${command.profile}' is authenticated.`); break;
      case "auth-login": {
        if (!process.stdin.isTTY || !process.stdout.isTTY) throw new FlightError("TERMINAL_REQUIRED");
        console.log("Sign in manually in the dedicated browser. Keep it open, then return here.");
        await core.login(command.source, command.profile, async () => {
          const terminal = createInterface({ input: process.stdin, output: process.stdout });
          try { await terminal.question("After completing sign-in, press Enter to verify and save the session: "); }
          finally { terminal.close(); }
        });
        console.log(`Alaska profile '${command.profile}' is authenticated. Session saved for headless reuse.`);
        break;
      }
      case "search": console.log(renderResults(await core.searchFlights(command.query, command.options))); break;
    }
    return 0;
  } catch (error) {
    const rendered = reportFailure(error, context);
    console.error(rendered.text);
    return rendered.exitCode;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
