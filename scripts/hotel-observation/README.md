# Fixed Hilton developer observation

Implements development milestone `3.4C-Hilton-observe-r1` in
`docs/plans/multi-hotel-search.md`. It is not a supported hotel search or quote.

Prerequisites: the selected ordinary Chrome hotel connection is already prepared,
the current isolated hotel extension is installed/enabled (Reload an older bundle),
and normal masked account attachment plus a bound account check have succeeded.
The observer does not set up, install, attach, launch Chrome, request passwords,
focus a tab or repair missing prerequisites.

Run from the repository, substituting the explicit profile and future dates:

```sh
HOTEL_DEV_OBSERVATION=1 node --import tsx scripts/hotel-observation/hilton-search.mts \
  --source hilton --profile PROFILE --destination 'Miami, Florida, USA' \
  --check-in 2026-11-23 --check-out 2026-11-25
```

This accepts only the five shown data flags. Occupancy is one room, one adult,
no children, using the native cash search once. It returns a finite outcome and
a private sanitized JSON file under the OS temporary `hotel-dev-observations`
directory. No whole-page, app/account payload, request headers, tokens, raw error
messages or unrelated GraphQL responses are exported. Location-to-property binding
remains explicitly unverified. Native amount fields carry no interpreted price
scope, tax/fee inclusion, cancellation or availability claim.

`captured` means bounded developer evidence passed query/document/account checks
and owned-tab cleanup; it does not prove successful hotel retrieval. Other outcomes
exit nonzero. Unsupported transport or full navigation is capture-unavailable;
there is no retry, visible fallback or alternate browser mode. The normal hotel
search guard and caches remain unchanged. Remove or supersede this bootstrap after
real dated parsing and ordinary-tool live acceptance are implemented.

Packaged regression fixture (temporary browser and local synthetic routes only):

```sh
npm run build:hotel-browser-extension
HOTEL_OBSERVATION_BROWSER_TEST=1 node --import tsx --test \
  packages/browser-extension/test/hotel-observation-packaged.test.ts
```

Run browser fixtures only within a coordinated browser testing window. This test
does not replace the fresh consumer's real future-dated developer invocation after
installation, attachment and bound check. The existing account package fixture
remains `FLIGHT_BROWSER_TEST=1 node --import tsx --test packages/browser-extension/test/hotel-packaged.test.ts`.
