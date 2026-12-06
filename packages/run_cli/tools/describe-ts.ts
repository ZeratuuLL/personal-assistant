/**
 * Print the option tables the TypeScript launchers export, as one JSON document on stdout.
 *
 * Audience: `packages/run_cli/check.py`, the declaration check. It is a private dependency of that check.
 * Run from the repository root with `node --import tsx packages/run_cli/tools/describe-ts.ts`.
 * It only imports tables; it never runs a command (every imported module guards its own
 * entry point, and the hotel table lives apart from `cli.ts` for that reason).
 * The tables are printed as declared; the check normalizes them.
 */
import { commandGroups, commandOptions, flagOptions } from '../../flight-harness/src/args.js';
import { commands as browserCommands, options as browserOptions } from '../../browser-extension/src/cli.js';
import { cliOptions } from '../../hotel-harness/src/cli-options.js';
import { commonFlags, commandFlags } from '../../hotel-harness/src/layers/request.js';
import { allowed, valueFlags } from '../../hotel-harness/src/connector-install.js';

const tables = {
  flight: { commandGroups, commandOptions, flagOptions },
  browser: { commands: browserCommands, options: browserOptions },
  hotel: { cliOptions, commonFlags, commandFlags },
  'hotel-connector': { allowed, valueFlags: [...valueFlags] },
};
process.stdout.write(JSON.stringify(tables) + '\n');
