import fs from 'node:fs';
import path from 'node:path';
import {handleSchema} from '../../../../browser-extension/src/hotel/connector/contract.js';
import type {RetainedReference} from '../../connector/operation.js';

export const ihgAnchorReferenceName = '.ihg-anchor-reference.json';
/** The one retained-session-anchor reference, kept in the IHG profile directory.
 * The connector's durable ledger is the authority; this file only lets the next
 * operation present the reference to `tab.adopt`. Without a directory nothing is kept. */
export class IhgAnchorStore {
    constructor(private readonly directory?: string) {}
    read(): RetainedReference | undefined {
        if (!this.directory) return undefined;
        try {
            const value = JSON.parse(fs.readFileSync(path.join(this.directory, ihgAnchorReferenceName), 'utf8'));
            return value && value.provider === 'ihg' && value.purpose === 'ihg-anchor' && typeof value.installationId === 'string' && typeof value.epoch === 'string' && handleSchema.check(value.resource) && value.resource.kind === 'retained-resource' ? value as RetainedReference : undefined;
        } catch { return undefined; }
    }
    write(reference: RetainedReference): void {
        if (!this.directory) return;
        const file = path.join(this.directory, ihgAnchorReferenceName), temporary = file + '.' + process.pid;
        fs.writeFileSync(temporary, JSON.stringify(reference) + '\n', {mode: 0o600});
        fs.renameSync(temporary, file);
    }
    clear(): void {
        if (this.directory) fs.rmSync(path.join(this.directory, ihgAnchorReferenceName), {force: true});
    }
}
