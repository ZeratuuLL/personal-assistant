// @ts-nocheck
// Page and payload fixtures kept from the retired marriott-native-search-page.test.ts (read by fixtureDeclarations; not a test).
const label='MiamiFL USA';
const input='<input name="input-text-Destination" aria-controls="places">';
const option=(id='fresh-choice',text=label)=>`<li role="option" id="${id}">${text}</li>`;
const catalog=(body=option())=>`<ul id="places" role="listbox">${body}</ul>`;
