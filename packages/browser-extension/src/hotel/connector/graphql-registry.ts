/** Registered read documents: underlying paths and argument signatures form authority.
 * Curated from the provider page readers; guest intentionally selects identity only.
 * CLI may use a selection subset or aliases/fragments, but cannot add field authority.
 *
 * Core assembler: each provider module registers its own documents; IDs are
 * disjoint and provider-prefixed (registry/shared.ts). */
import {assemble} from './registry/shared.js';
import {hilton} from './registry/hilton.js';
import {ihg} from './registry/ihg.js';
import {marriott} from './registry/marriott.js';
export const readDocuments = assemble('readDocuments', {hilton: hilton.readDocuments, ihg: ihg.readDocuments, marriott: marriott.readDocuments});
export type GraphOperation = keyof typeof readDocuments;
const alternates: Readonly<Record<string, readonly string[]>> = assemble('readDocumentAlternates', {hilton: hilton.readDocumentAlternates, ihg: ihg.readDocumentAlternates, marriott: marriott.readDocumentAlternates});

/** The pre-dual-unit catalog remains expressible by older CLI logic. Each
 * complete registered document is validated separately; signatures are not mixed. */
export const readDocumentPolicies = (id: GraphOperation): readonly string[] =>
    Object.hasOwn(alternates, id) ? [readDocuments[id], ...alternates[id]!] : [readDocuments[id]];
