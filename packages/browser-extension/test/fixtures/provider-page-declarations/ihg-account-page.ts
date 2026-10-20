// @ts-nocheck
// Page and payload fixtures kept from the retired ihg-account-page.test.ts (read by fixtureDeclarations; not a test).
const nativeIn='<a class="logIn-link login-signin" role="button" aria-haspopup="dialog">Sign In</a>';
const nativeOut='<a class="logIn-link logOut login-signout">Sign Out</a>';
const header=(inner:string)=>`<header class="site-header">${inner}</header>`;
const fallbackIn='<a class="logIn-link logIn-block login-signin" role="button" aria-label="Account Home"><span>Sign in</span><span hidden>Sign in</span><span hidden>PRIVATE Jane</span></a>';
