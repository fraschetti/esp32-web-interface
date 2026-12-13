import { test, expect, openApp, gotoTab } from './fixtures.mjs';

const row = (page, name) => page.locator('#spotValues tbody tr', { has: page.locator('.sv-name', { hasText: name }) });
const favOnly = (page) => page.locator('#spotvalues .toggle-row', { hasText: '★ Favorites only' });

test('starring a spot value does not turn on Favorites only', async ({ page, mock }) => {
  await openApp(page, mock);
  await gotoTab(page, 'Spot Values');
  await expect(favOnly(page).locator('input')).not.toBeChecked();
  await row(page, 'udc').getByRole('button', { name: '☆' }).click();
  await expect(row(page, 'udc').getByRole('button', { name: '★' })).toBeVisible();
  await expect(favOnly(page).locator('input')).not.toBeChecked();
  await expect(row(page, 'tmphs')).toBeVisible();
});

test('a device with saved favourites opens filtered to them', async ({ page, mock }) => {
  await mock.putFile('favorites.json', { p: [], s: ['udc'] });
  await openApp(page, mock);
  await gotoTab(page, 'Spot Values');
  await expect(favOnly(page).locator('input')).toBeChecked();
  await expect(page.locator('#spotValues tbody tr')).toHaveCount(1);
  await expect(row(page, 'udc')).toBeVisible();
});

test("favouriting serial doesn't stop the other favourites updating", async ({ page, mock }) => {
  // 'serial' is in every json reply but isn't a parameter: 'get serial' prints
  // an error line, which used to void the reply for every favourite in it
  await mock.putFile('favorites.json', { p: [], s: ['udc', 'serial'] });
  await openApp(page, mock);
  await gotoTab(page, 'Spot Values');
  await expect(page.locator('#spotValues tbody tr')).toHaveCount(2);
  await expect.poll(async () => await mock.commands()).toContain('get udc');
  // Far inside the 3 s json poll, so only the fast loop can deliver it
  await mock.setSpot('udc', 222.75);
  await expect(row(page, 'udc').locator('.sv-val')).toHaveText('222.75', { timeout: 1500 });
  await expect(row(page, 'serial').locator('.sv-val')).toHaveText('1A2B3C4D');
  expect((await mock.commands()).filter(c => c.startsWith('get ') && c.includes('serial'))).toEqual([]);
});

test('virtual CAN values stay in the fast loop', async ({ page, mock }) => {
  await mock.enableCan();
  await mock.putFile('virtualvals.json', { items: [{ name: 'v_pack', unit: 'V', id: 0x355, pos: 0, len: 16, gain: 0.1, offset: 0, signed: true }] });
  await mock.putFile('favorites.json', { p: [], s: ['udc', 'v_pack', 'serial'] });
  await openApp(page, mock);
  await gotoTab(page, 'Spot Values');
  await expect.poll(async () => await mock.commands()).toContain('get udc,v_pack');
});
