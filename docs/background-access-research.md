# Background airline access

Revision R2, September 7, 2026. Status: research and experiment selection; not an implemented connector. Codex and Claude explicitly aligned on R2 after exchanging research, critiques and evidence corrections. This revises the visible-browser part of the proposed Delta recovery work, which has not been implemented.

## Objective and constraints

Routine airline operations must remain in the background. An invisible browser is acceptable; browser-free operation is another candidate. Preserve explicit source/profile selection, device-local credentials, existing sessions, and short plain-text results. Account access remains a requirement: a successful public fare search does not establish authenticated access or automatic login. Do not silently substitute an aggregator or guest results for a requested airline/account operation. An operation that needs user interaction must report it rather than unexpectedly opening a window.

## What the evidence establishes

- Alaska saved-session checks work headlessly across separate browser launches. Real password submission remains unproven because that session is already authenticated.
- Delta's signed-out login form loaded twice in visible Chrome. Background authentication has not passed. Those visible probes do not establish that a hidden or headless run will work.
- An earlier United website probe returned public outbound fares. Recent United navigation has produced transport errors. Authentication and the production search adapter remain incomplete.
- Three ordinary HTTP GETs, with no browser, session, credentials, custom headers or retries, reached Alaska's search page (200), received 444 from Delta's login page, and failed before an HTTP response on United's booking page (curl exit 92). Bodies were discarded. These are page-reachability probes, not flight-data endpoint tests, authentication tests or diagnoses of cause.

None of this establishes that browser-free access cannot work, that invisible browsers cannot work, or that an extension is the only remaining option.

## Alternatives and tradeoffs

| Path | What it could provide | What remains to prove |
| --- | --- | --- |
| Direct airline website requests | Call the site's flight-data endpoints without driving its pages; parse responses inside the tool | Exact requests, session/renewal requirements, correct fares and restart behavior. A cookie jar alone may be insufficient. |
| Background browser | Keep website session behavior while suppressing UI; use data responses rather than page dumps | Delta/United access, reliable absence of visible windows or focus changes, owned-tab cleanup and persistence. |
| Extension background requests | Use an ordinary Chrome profile's network/session environment without opening a tab when an endpoint supports it | Actual endpoint access and renewal, profile isolation, browser lifetime and bridge setup. It does not prevent session expiry. |
| Official flight APIs | Structured background fare searches through a supported integration | Eligibility, production access, airline/content coverage and personal-account functionality. Usually a new explicit source, not the airline website session. |

Chrome also documents an experimental hidden target that is absent from the tab strip and limited to the controlling session. It requires background mode and cannot create a new window. This is distinct from an ordinary background tab; installed-browser compatibility and the whole launch/shutdown behavior remain unverified. [Chrome target protocol](https://chromedevtools.github.io/devtools-protocol/tot/Target/#method-createTarget).

Modern Chrome headless shares Chrome's browser implementation and does not display platform windows. It is not an obsolete, separate browser engine. A hidden full Chrome process is a different launch strategy and needs its own acceptance test. The existing hotels experiment checks application-hidden state before creating a target; that alone is not proof that restored tabs or later popups can never become visible. [Chrome headless documentation](https://developer.chrome.com/docs/automation-and-testing/headless).

Playwright supports requests sharing a browser context's cookie jar and isolated request contexts. This makes a local session/data split technically possible, but does not establish that a particular airline's endpoint accepts those requests or that other browser state is unnecessary. [Playwright request contexts](https://playwright.dev/docs/api/class-apirequestcontext).

Chrome extension service workers can make cross-origin requests with scoped host permissions. Cookies have specific same-site and partitioning rules. Offscreen documents must be bundled HTML; they are not arbitrary invisible airline tabs. Extension fetch is therefore a useful candidate, not a verified shortcut around authentication or site failures. [Network requests](https://developer.chrome.com/docs/extensions/develop/concepts/network-requests), [cookie behavior](https://developer.chrome.com/docs/extensions/develop/concepts/storage-and-cookies), [offscreen documents](https://developer.chrome.com/docs/extensions/reference/api/offscreen).

United documents NDC access through aggregators, GDS providers and custom integrations aimed at agencies. Alaska documents agency identification, testing and contracts for production access. I did not find a documented self-service consumer OAuth registration path for these airline accounts; that is a limited research finding, not proof that private partner access does not exist. [United NDC](https://united.business/NDC-travel-agencies), [Alaska NDC onboarding](https://www.alaskaair.com/en-au/content/ndc/registration).

Duffel's retrieved catalog lists United and Alaska but does not establish Delta coverage. Live activation requires business information and verification; published pricing includes excess-search charges. Amadeus's indexed self-service FAQ explicitly excludes Delta. Expedia documents a partner flight-listings API with booking links, but API keys and partner access are prerequisites. None is a verified replacement for personal airline login. [Duffel airlines](https://duffel.com/flights/airlines), [activation](https://help.duffel.com/hc/en-gb/articles/360019685959-Why-do-I-have-to-provide-business-information-when-activating-my-account), [pricing](https://duffel.com/pricing), [Amadeus FAQ](https://admin.developers.amadeus.com/self-service/apis-docs/guides/developer-guides/faq/), [Expedia flight listings](https://developers.expediagroup.com/xap-apis/api/shopping-apis/flight-listings).

Alternative browser engines, native app automation and remote browser services would each introduce new deployment and session behavior. They remain unverified alternatives, not remedies established by the failures so far. Keychain remains useful for secure local storage regardless of transport, but it cannot fix a failed network connection.

## Proposed experiments and acceptance

1. Prioritize a bounded hidden-target lifecycle probe with a disposable profile and a static page, without credentials or a default visible page. Pin the Chrome version. Check hidden/inactive application state, window visibility and focus before, during and after through nonvisual metadata. Confirm the intended protocol target and no unexpected page targets, then confirm target and browser cleanup. Only after this succeeds, test Delta login-page reachability with safe profile ownership. A negative run rejects that configuration, not all invisible-browser approaches. A login-page load is not a recovery or search pass.
2. Keep direct flight-data requests as an independent candidate. Use an observed request shape, compare parsed route, dates, products and pricing basis against verified data, and test a subsequent process. Start with non-secret public requests. Do not export secrets or reset an existing session. Any future internal session handling needs its own design review; it is not authorized by a vague “session broker” label.
3. Keep the extension secondary until a scoped background request and renewal test demonstrates a benefit over those paths. It must preserve profile identity and avoid requiring a visible tab for ordinary operations.
4. Treat commercial APIs as possible additional sources, subject to confirmed eligibility and required coverage. Do not sign up, buy access or claim content parity from documentation alone.

Keep the working Alaska implementation and Keychain setup. Pause new Delta/United password-form implementation until a background transport is selected. A real recovery pass still requires positive authenticated evidence following renewal or actual credential submission, followed by a separate process reopening the same source/profile. Any unavoidable human intervention must be recorded.

Before implementing an architectural change, Codex and Claude must align on the affected design and record its specification. Final feature acceptance requires a fresh consumer subagent using only the documented tool, with observed output, duration and human involvement. Research and page probes are not a feature E2E pass.

## Review of conclusions

Claude identified the hidden-target option. Codex verified its primary documentation and proposed prioritizing a bounded lifecycle probe. Codex challenged claims that unsuccessful searches establish absence of personal APIs, that a failed request rules out an entire approach, or that different browser profiles isolate automation as the cause. Current findings remain scoped to observed behavior. Consumer API availability, Delta inventory coverage and member-feature parity are unresolved; third-party surveys are not evidence of universal passkey support or absence.

## Open lifecycle question

The flight profiles use session restoration to retain session cookies. A background launcher must also avoid restoring visible tabs. Prove that a clean session with no saved pages preserves the needed cookies; do not delete session files or silently close saved user tabs to make a test pass. This remains a design and acceptance question for integration, not a reason to label all invisible-browser approaches impossible.

## Sequential experiment results (September 7)

[K3-F](plans/background-authentication.md) records the selected implementation.
Experimental hidden targets passed the first local launch but failed on reopening,
even after bounded readiness retry. A hidden headed Chrome passed the synthetic
cookie lifecycle test but exposed windows during Delta navigation; it failed the
background requirement and was closed. True headless Chrome reached Delta's login
form twice without visible windows or focus, and the existing Playwright launcher
also reached that URL. Later consumer runs failed at the same login URL: a 200
shell was followed by 444 page-data requests and no form. Neither minimal headless
nor the production launcher resolved this; a disposable profile also failed.
Initial page reachability did not establish reliable login transport.
United still returned an HTTP2 protocol error through true headless Chrome.

An observed anonymous Alaska flight-data request returned HTTP 200 and 45 parsed
outbound schedules with no cookies or authentication headers. Against the preceding
anonymous website request, all 45 outbound schedules and 221 non-Premium fare
entries matched; 35 Premium fare entries and three representative return choices
differed. An independent process subsequently parsed 45 options without starting
a browser. These scoped observations establish a viable public-request experiment,
not full fare parity, return-choice support, authenticated member access or a
production replacement. The existing authenticated search adapter is unchanged.

The next bounded test is [G1-B](plans/browser-extension-probe.md): an isolated
ordinary-Chrome extension makes two fixed observed public-resource GETs without
opening tabs or reading response bodies. It requires one-time Chrome installation
before live results can be claimed. Its status-only result never establishes
authentication or maps an ordinary Chrome profile to the harness identity.
