import {deltaDomFixturePage,type DeltaDomFixtureMode} from './delta-dom-search-fixture.js';
import {searchForm} from './delta-search-fixture.js';
import {unitedFixturePage} from './united-search-fixture.js';
// Reuse the established lazy-panel machinery, replacing only differences observed
// on the public native one-way pages (September 12, 2026). No provider account data.
export const deltaOneWayForm=searchForm.replaceAll('Round Trip','One Way').replace(' - ReturnDate Nov 11','');
export function deltaOneWayPage(mode:DeltaDomFixtureMode='normal'):string {
 return deltaDomFixturePage(mode)
  .replace("request.variables.offerSearchCriteria.offersCriteria.flightRequestCriteria.currentTripIndexId=","request.variables.offerSearchCriteria.offersCriteria.flightRequestCriteria.searchOriginDestination=request.variables.offerSearchCriteria.offersCriteria.flightRequestCriteria.searchOriginDestination.slice(0,1);request.variables.offerSearchCriteria.offersCriteria.flightRequestCriteria.currentTripIndexId=")
  .replaceAll('Edit trip type: Round Trip','Edit trip type: One Way')
  .replaceAll('>Round Trip</div>','>One-Way</div>')
  .replaceAll('Nov 9 - 11','Nov 9')
  .replace("(back?'Return':'Outbound')","(back?'Return':'One Way')")
  .replace('Fares are round-trip per passenger, including taxes and fees.','Fares are per passenger, including taxes and fees.')
  .replace("Delta '+(back?name:name.slice(0,name.lastIndexOf(' ')))", "'+code")
  .replace("(back?'':'<div class=\"from-label\">From</div>')", "''")
  .replace('Round Trip From','One-Way')
  .replace("const code=button.id.replace('drawer-select-cta-','');", "window.recordSelection?.(false);const code=button.id.replace('drawer-select-cta-','');");
}
export function unitedOneWayPage():string {
 return unitedFixturePage()
  .replace('All fares shown are the total price roundtrip, per person.','Fares are for the entire one-way trip, per person.')
  .replace("(returning?'':'<div>From</div>')", "''");
}
