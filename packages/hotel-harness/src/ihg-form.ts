import type {Page} from 'playwright-core';
import {HotelError} from './session.js';

export function displayDate(iso: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || !Number.isFinite(Date.parse(iso)) || new Date(iso).toISOString().slice(0,10) !== iso) throw new HotelError('INVALID_SEARCH');
  return `${iso.slice(5,7)}/${iso.slice(8,10)}/${iso.slice(0,4)}`;
}
export async function selectStay(page: Page, checkIn: string, checkOut: string): Promise<void> {
  const dates = [displayDate(checkIn), displayDate(checkOut)];
  if (checkOut <= checkIn) throw new HotelError('INVALID_SEARCH');
  await page.locator('button[aria-label^="Stay:"]').click();
  const panel = page.locator('[data-pc-section="panel"]');
  for (const [index, date] of dates.entries()) {
    const day = panel.locator(`[data-datestring="${date}"]`);
    for (let advance = 0; !await day.count(); advance++) {
      if (advance >= 24) throw new HotelError('INVALID_SEARCH');
      await panel.getByRole('button', {name:'Next',exact:true}).click();
    }
    // PrimeNG listens on the day span, not its surrounding table cell.
    await day.first().click();
    if (await page.locator('.calendar-input').nth(index).inputValue() !== date) throw new HotelError('SITE_CHANGED',index===0?'check-in-value':'check-out-value');
  }
}
