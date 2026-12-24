/** A hotel error's text as the hotel CLI and the layered results render it. errors.ts is compiled
 * into the signed worker, so its texts change only with the next worker release; until then the
 * parts that still name the removed Hotels extension or the removed `hotel browser setup` are
 * rendered for the joint installation. */
import {jointExtensionName} from '../../browser-extension/src/installation-name.mjs';

const replacements: ReadonlyArray<readonly [string, string]> = [
    ['Personal Assistant — Hotels', jointExtensionName],
    // The same code also reports a connection that dropped during the command.
    ['The Hotels extension did not connect to this command.', 'The browser extension did not connect to this command, or its connection was lost during it.'],
    [', then run hotel browser setup --profile NAME. That one connection serves the Hilton, IHG and Marriott profiles named NAME. Then repeat the command.',
        '. That one installation serves every hotel profile. Then repeat the command.'],
    ['; hotel browser setup does not build or install anything.', '.'],
];

export function renderedHotelMessage(message: string): string {
    return replacements.reduce((text, [removed, current]) => text.replaceAll(removed, current), message);
}
