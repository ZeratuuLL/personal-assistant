import {exactKeys} from '../../../../browser-extension/src/protocol.js';
import type {UnitedPageResult} from './protocol.js';

// Extension-internal only: removed before the unchanged v4 result guard.
const generalFailures=['fare-copy','locale','row-selector','aria','time','duration','stops','connection','unknown'] as const;
export const unitedSelectorSites=['summary','stops','details-button','segment','fare-content','basic-checkbox','select-button'] as const;
export type UnitedSelectorSite=typeof unitedSelectorSites[number];
const counts=['0','1','many'] as const;
type Count=typeof counts[number];
export type UnitedParserFailure=typeof generalFailures[number]|`row-${UnitedSelectorSite}-missing`|`row-${UnitedSelectorSite}-multiple-visible-${Count}`|`row-${'summary'|'stops'}-missing-family-${Count}-visible-${Count}`;
export const unitedParserFailures:readonly UnitedParserFailure[]=[...generalFailures,
 ...unitedSelectorSites.flatMap(site=>[`row-${site}-missing`,...counts.map(count=>`row-${site}-multiple-visible-${count}`)] as UnitedParserFailure[]),
 ...(['summary','stops'] as const).flatMap(site=>counts.flatMap((total,i)=>counts.slice(0,i+1).map(visible=>`row-${site}-missing-family-${total}-visible-${visible}` as UnitedParserFailure))),
];
export type UnitedPageObservation=UnitedPageResult|{state:'error';reason:'page-unrecognized';parserFailure:UnitedParserFailure};
export const validUnitedParserFailure=(value:unknown):value is UnitedParserFailure=>typeof value==='string'&&(unitedParserFailures as readonly string[]).includes(value);
export function stripUnitedParserDiagnostic(value:unknown):{value:unknown;label?:UnitedParserFailure}|undefined {
 if(!value||typeof value!=='object'||!Object.hasOwn(value,'parserFailure'))return {value};
 if(!exactKeys(value,['state','reason','parserFailure'])||value.state!=='error'||value.reason!=='page-unrecognized'||!validUnitedParserFailure(value.parserFailure))return undefined;
 return {value:{state:'error',reason:'page-unrecognized'},label:value.parserFailure};
}
// Unused, but compiled into the signed helper (esbuild keeps it): it goes with the helper's next rebuild.
export const unitedParserDiagnosticTtlMs=5*60_000;
