import type {Handle, Method, OperationOwner, Params, Results} from '../../../browser-extension/src/hotel/connector/contract.js';

/** The subset of LocalHotelOperation the provider engines use. A fixture can
 * implement it over HotelPrimitives; LocalHotelOperation satisfies it as is. */
export interface ConnectorOperation {
    /** `end`: a page step's fixed absolute request end (contract 4b); an implementation may ignore it. */
    call<M extends Method>(method: M, params: Params<M>, options?: {timeoutMs?: number; end?: number}): Promise<Results<M>>;
    remaining(): number;
    readonly signal: AbortSignal;
    readonly deadline: number;
    readonly reference: {readonly owner: OperationOwner};
}
export type Observation = Results<'fetch.read'>;
export type Fact = Observation['facts'][number]['value'];
type Cell = {path: readonly (string | number)[]; responsePath?: readonly (string | number)[]};

export const factOf = (observation: Observation, id: string): Fact | undefined => observation.facts.find(f => f.id === id)?.value;
export const identityOf = (observation: Observation, id: string) => observation.identities.find(i => i.id === id);
/** 'bytes' limits come from the privacy filter dropping one leaf; 0.3 treated such a
 * leaf as unusable text. Every other limit means the read is truncated. */
export const truncated = (observation: Observation): boolean => !observation.complete && observation.limit !== 'bytes';
export const resultHandle = (observation: Observation): Handle & {kind: 'private-result'} => observation.result;

export const withheld = Symbol('withheld');
/** Rebuilds the provider response from the projected observation: kinds and
 * lengths from `structure`, leaves from `public` cells. GraphQL aliases are
 * addressed by response path, matching what the page-side 0.3 code read. */
export function rebuildTree(observation: Observation): unknown {
    const coords = (cell: Cell) => cell.responsePath ?? cell.path;
    const container = (kind: string, length?: number): unknown => kind === 'object' ? {} : kind === 'array' ? Array.from({length: length ?? 0}, () => undefined) : kind === 'null' ? null : undefined;
    const holder: {root: unknown} = {root: undefined};
    const put = (path: readonly (string | number)[], value: unknown): void => {
        if (!path.length) { holder.root = value; return; }
        let node: any = holder.root;
        if (node === undefined || node === null || typeof node !== 'object') node = holder.root = typeof path[0] === 'number' ? [] : {};
        for (let i = 0; i < path.length - 1; i++) {
            let next = node[path[i]!];
            if (next === undefined || next === null || typeof next !== 'object') next = node[path[i]!] = typeof path[i + 1] === 'number' ? [] : {};
            node = next;
        }
        node[path[path.length - 1]!] = value;
    };
    for (const entry of [...observation.structure].sort((a, b) => coords(a).length - coords(b).length)) {
        // A present scalar that has no public cell was withheld by the privacy filter:
        // it stays present but unusable, like 0.3's publicText() null, never absent.
        const value = ['string', 'number', 'boolean', 'other', 'over-limit'].includes(entry.kind) ? withheld : container(entry.kind, entry.length);
        if (value !== undefined) put(coords(entry), value);
    }
    for (const cell of observation.public) put(coords(cell), cell.value);
    return holder.root;
}

export const rootKind = (observation: Observation): string => observation.structure.find(s => s.path.length === 0)?.kind ?? 'absent';
export const own = (value: unknown, key: string | number): any => value !== null && typeof value === 'object' ? (value as any)[key] : undefined;
export const at = (value: unknown, path: readonly (string | number)[]): any => path.reduce<any>((v, k) => own(v, k), value);
