// Compatibility wrapper for the frozen United selected-tab prototype. The new
// background package owns the single shared implementation of local transport.
import {createHost} from '../../../browser-extension/src/host.js';
import {FlightError, type ErrorCode} from '../errors.js';
import {pageSummary, requireBridgeOperation, type BridgeOperation, type PageSummary} from './protocol.js';
export interface BridgeHost {
  port: number; connected(): boolean; command(operation: BridgeOperation): Promise<PageSummary>; close(): Promise<void>;
}
function legacyError(error: unknown): FlightError {
  const code = (error as {code?: string})?.code;
  return new FlightError((['PROFILE_BUSY','SITE_CHANGED','UNEXPECTED_RESPONSE','INVALID_INPUT'].includes(code ?? '') ? code : 'BROWSER_CONNECTION_REQUIRED') as ErrorCode);
}
export async function createBridgeHost(token: string, port = 0): Promise<BridgeHost> {
  try {
    const host = await createHost({token, port, operation:requireBridgeOperation, result:pageSummary, legacyTakeover:true, timeoutMs:30000});
    return {...host, command:async operation => { try { return await host.command(operation); } catch (error) { throw legacyError(error); } }};
  } catch (error) { throw legacyError(error); }
}
