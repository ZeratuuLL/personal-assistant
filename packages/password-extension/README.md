# Password extension

**Personal Assistant Passwords** is a second, small Chrome extension with one job:
it receives a saved airline or hotel password, sealed, from the signed worker and
fills the sign-in form. It works only on the sites that are switched on. On every
other site the browser extension (**Personal Assistant Joint**) enters the password.

It is separate so that an update of the browser extension needs nothing here: no
load, no pairing, no worker install and no approval.

It is not:

- a reader or a pilot of pages. The [browser extension](../browser-extension/README.md)
  still reads pages, opens tabs and types everything that is not a saved login;
- a place for decisions. Local code chooses the page, the fields, the button and
  whether to go on. The extension checks a request and carries it out;
- a password store. Saved logins stay in the Keychain behind the
  [accessor](../credential-accessor/README.md). The extension keeps its pairing keys
  and the pairing, never a password;
- the place for a site's rules. The only thing it knows about a site is the list of
  addresses where a password may be filled (`sites` in `src/protocol.ts`).

[Device setup](../../docs/setup.md#add-the-password-extension) gives the order of a
first setup and the way back from each step.
[Saved state](../../docs/device-local-state.md#password-extension) lists the files.

## Commands

Run them from the repository root. SITE is `alaska`, `delta`, `united`, `hilton`,
`ihg` or `marriott`.

| Command | What it does |
| --- | --- |
| `bin/password-extension install` | Builds the extension into its private folder. The first time it names the folder to load in Chrome. Later it replaces the files and restarts the extension, and keeps the pairing. |
| `bin/password-extension pair` | Waits up to five minutes for the loaded extension, checks the signed worker's signature and pairs the two. Repeating it is safe: it only confirms an existing pairing. |
| `bin/password-extension status` | Shows whether the extension is installed, running and paired, whether the signed worker and the browser extension are new enough, and which sites are on. Changes nothing. |
| `bin/password-extension on SITE` | The password extension enters this site's password from now on. Refuses, and says why, unless the extension answers and is paired, and the signed worker and the browser extension are new enough. |
| `bin/password-extension off SITE` | The browser extension enters it again, from the next sign-in. |

After changing this package, run `install`. A Chrome load or a new pairing is not
needed. A new sign-in address needs the worker updated too: it keeps its own list
(`packages/credential-worker/src/prepared-recovery/policy.ts`).

## When the extension does not answer

Every command then says the same:

> Chrome must be running, and in chrome://extensions "Developer mode" must be on and
> "Personal Assistant Passwords" enabled.

Developer mode must stay on. With it off, Chrome disables the extension the next
time the extension restarts, for example after `install`. `status` then shows
`Running in Chrome: no answer`, and says about the pairing only that it is unknown.
Turn Developer mode on, enable the extension and run `status` again; the pairing is
kept.

A sign-in on a site that is on waits up to 15 seconds for the extension. Without an
answer nothing is entered and the person is asked to sign in. The password never goes
through the browser extension instead.

If the extension was removed in Chrome, its half of the pairing is gone. Load the
folder again and run `pair`.

## How a password is entered

1. The harness finds the sign-in page and its fields through the browser extension.
   It marks the tab and the fields, and sets `data-pa-private` on the page, so that
   the browser extension withholds the page's inputs from then on.
2. It asks the password extension to prepare. The password extension marks the
   elements it found, and the harness checks through the browser extension that they
   are the ones it chose.
3. The accessor starts the signed worker, which seals the login to the paired
   extension. The harness passes the sealed frames on and cannot read them.
4. The password extension checks that the page is still the prepared one, fills the
   fields and, when asked to submit, clicks the button once.

The harness and the extension talk over one port on this Mac per site, so sign-ins on
different sites do not wait for each other. Each side proves that it knows the
installation's token.

If the answer to a fill is lost, the password may have been sent. From then on the
harness refuses every further action on the page through the browser extension, and
that sign-in does not enter the login again.

## Known limits

- The browser extension keeps the username private only by its own rule about
  `data-pa-private`, which it has from version 1.0.5. The
  [browser extension's guide](../browser-extension/README.md#how-a-flight-request-runs)
  says what the rule does not cover, such as a page search that tests the value
  written in a field's HTML.
- Local code cannot type into the fields of a marked sign-in page.
- The accessor still requires the browser extension's installation record. An update
  keeps that record. A brand-new installation of the browser extension needs each
  airline account
  [associated again](../../docs/flight-accounts.md), without a password.
- A password is not entered in a hidden tab.

## Code

- `src/protocol.ts`: what local code and the extension say to each other, and the
  allowed addresses. `src/sealed.ts`: the sealed exchange with the worker.
- `src/worker.ts`, `src/fill.ts`, `src/page.ts`, `src/main-page.ts`, `src/pairing.ts`,
  `src/store.ts` and `src/wake/`: the extension.
- `src/local/`: the local side. The flight and hotel harnesses use only
  `src/local/index.ts`; the commands start in `src/local/cli.ts`.

Nothing here loads code from the browser extension at run time. Only types are shared.
`node packages/password-extension/build.mjs OUT` writes the extension into a folder
`OUT` of your choice without installing it. Check a change with `npm run check` and
`npm --prefix packages/password-extension test`. Tests use made-up logins only.
