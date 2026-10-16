import type {CaptureContext, CaptureHooks} from '../capture-core.js';

/** Marriott capture mechanics (C1b-4), composed with capture-core.ts by the
 * generated dispatcher for https://www.marriott.com documents only. Serialized
 * alone: type-only imports, every helper inside this function. */
export function marriottCapture(ctx: CaptureContext): CaptureHooks {
    const {request, own, path, fact, truth} = ctx;
    return {
        readContinuity: undefined, rootCheck: undefined, renderedSelector: undefined, headerFacts: undefined, negativeForm: undefined, sdk: undefined, prepareFetch: undefined, statusOnlyCompleteness: undefined, afterFetch: undefined,
        responseFacts: value => {
            if (String(request.source).startsWith('marriott.session')) {
                fact('session.authenticated', truth(own(value, 'authenticated')));
                for (const [id, keys] of [['session.data-mem-state', ['data', 'AriesCommon', 'memState']], ['session.cache-mem-state', ['cacheData', 'data', 'AriesCommon', 'memState']]] as const) {
                    const v = path(value, [...keys]); fact(id, v === undefined ? 'absent' : v === 'authenticated' ? 'authenticated' : v === 'REMEMBERED_STATE' || v === 'remembered' ? 'remembered' : v === 'UNAUTHENTICATED' || v === 'unauthenticated' ? 'unauthenticated' : 'other');
                }
                // Native unavailable diagnostics: account-page:195–204 at
                // 27d525f. Only these two already-read paths, fixed classes,
                // no values or additional identity comparison authority.
                for(const [prefix,keys] of [['data',['data']],['cache',['cacheData','data']]] as const){
                    const consumer=path(value,[...keys,'consumerID']),mem=path(value,[...keys,'AriesCommon','memState']);
                    fact('session.'+prefix+'-consumer-class',consumer===undefined?'absent':consumer===null?'null':typeof consumer==='string'?consumer===''?'empty':consumer.length<=64&&!/[\x00-\x1f\x7f]/.test(consumer)?'string':'other':typeof consumer==='number'?'number':'other');
                    fact('session.'+prefix+'-mem-state-exact',mem===undefined?'absent':['authenticated','remembered','unauthenticated'].includes(mem)?mem:'other');
                }
                const a = path(value, ['data', 'consumerID']), b = path(value, ['cacheData', 'data', 'consumerID']);
                fact('session.consumer-paths-equal', a === undefined || b === undefined ? 'absent' : a === b ? 'equal' : 'different');
            }
            if (request.source === 'marriott.identity') {
                const status = own(value, 'status'); fact('identity.status', status === undefined ? 'absent' : typeof status === 'string' && status.toLowerCase() === 'success' ? 'success' : 'other');
                // Member type/shape as fixed classes only; the value is never compared or exported.
                if (request.fetch?.rule.facts.includes('identity.member-class')) {
                    const member = own(value, 'memberNumber');
                    fact('identity.member-class', member === undefined ? 'absent' : member === null ? 'null' : typeof member === 'string' ? member === '' ? 'empty' : member.length <= 64 && !/[\x00-\x1f\x7f]/.test(member) ? 'string' : 'other' : typeof member === 'number' ? 'number' : 'other');
                    fact('identity.member-decimal', typeof member === 'string' && member !== '' ? /^[0-9]+$/.test(member) ? 'true' : 'false' : 'absent');
                }
            }
        },
    };
}
