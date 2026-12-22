// The automatic sign-in every command runs (`runWork`: saved session, saved password, human sign-in)
// with no page work, through each provider's production driver, method list and error labelling.
import {runWork, type ConnectorRun, type ConnectorSeams} from '../../src/providers/connector-run.js';
import {labelHiltonAccountError} from '../../src/providers/hilton/account-errors.js';
import {HiltonAccountDriver} from '../../src/providers/hilton/connector-account.js';
import {hiltonMethods} from '../../src/providers/hilton/layers.js';
import {MarriottAccountDriver} from '../../src/providers/marriott/connector-account.js';
import {labelMarriottAccountError} from '../../src/providers/marriott/errors.js';
import {marriottMethods} from '../../src/providers/marriott/layers.js';
import {validate, type Sessions} from '../../src/session.js';

/** A run of the command path with no page work. */
export const runSignIn = (run: ConnectorRun): Promise<void> => runWork(run, async () => undefined);

interface Options {sessions?: Sessions; onHumanLogin?: (message: string) => void; signal?: AbortSignal; connector?: ConnectorSeams}
const seams = (options: Options): ConnectorSeams | undefined => options.sessions ? {...options.connector, sessions: options.connector?.sessions ?? options.sessions} : options.connector;

export async function hiltonSignIn(profile: string, options: Options): Promise<void> {
    validate('hilton', profile);
    let driver: HiltonAccountDriver | undefined;
    try { await runSignIn({source: 'hilton', profile, methods: hiltonMethods, driver: () => driver = new HiltonAccountDriver(), signal: options.signal, onHumanLogin: options.onHumanLogin, seams: seams(options)}); }
    catch (error) { throw labelHiltonAccountError(error, driver?.trace); }
}
export async function marriottSignIn(profile: string, options: Options): Promise<void> {
    validate('marriott', profile);
    // One fresh driver per operation, as the command path does; a failure is labelled from the latest.
    let driver: MarriottAccountDriver | undefined;
    try { await runSignIn({source: 'marriott', profile, methods: marriottMethods, driver: () => driver = new MarriottAccountDriver(options.connector?.marriottTiming), signal: options.signal, onHumanLogin: options.onHumanLogin, seams: seams(options)}); }
    catch (error) { throw driver ? labelMarriottAccountError(error, driver.trace) : error; }
}
