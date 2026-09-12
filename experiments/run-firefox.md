# Reproduce the Firefox experiment

Use the pinned development dependency:

```sh
npm install --prefix experiments
node experiments/runner.mjs --skip-airline
```

Place an official Firefox app in `experiments/.scratch/Firefox.app`, or set
`FLIGHT_EXPERIMENT_FIREFOX` to its executable. The runner defaults to the local
`experiments/node_modules/.bin/web-ext`; `FLIGHT_EXPERIMENT_WEB_EXT` can select an
existing web-ext executable. Tested with Firefox 155.0.1 and web-ext 10.6.0 on
macOS Intel. The test host used Node 23.10.0; npm reported unsupported-engine
warnings for web-ext's lint dependencies. Those dependencies declare Node
20.19+, 22.13+, or 24+ (excluding 23). Browser execution itself completed.

The default run includes both synthetic isolation and public airline navigation:

```sh
node experiments/runner.mjs
```

`--only-airline` skips isolation; `--skip-airline` makes no external airline
requests. Headless is the default. `--headed` is available for explicit diagnosis.

The runner creates fresh private scratch state, holds one fixture origin across
both browser launches, writes generated extension configuration, checks each
storage surface and container mapping, and saves a uniquely named finite result
under `experiments/results/`. Each normal run closes its owned fixture and browser
launcher. A nonzero exit indicates an incomplete experiment or failed isolation;
a recorded public HTTP response does not imply successful search or login.

Public probes use truthful Firefox identity, read-only page access, and a
45-second limit per source. Do not repeatedly retry a challenge. The initial and
final observations and their limitations are in [RESULTS-firefox.md](RESULTS-firefox.md).
Real credential/session state, runtime downloads, generated configuration, and
local process/session records must never be committed with this experiment.
