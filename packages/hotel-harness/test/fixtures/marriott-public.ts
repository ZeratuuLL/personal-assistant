import fs from 'node:fs';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { setupMarriottPublicRoute } from '../../src/providers/marriott/state.js';
import { hotelConnectionFixture } from './host.js';
export function marriottFixture(t:TestContext){
 const fixture=hotelConnectionFixture(t);
 fs.writeFileSync(path.join(fixture.bridge,'account.json'),'not-an-account',{mode:0o600});
 return {...fixture,route:()=>setupMarriottPublicRoute('personal','hilton','transport',fixture.sessions)};
}
