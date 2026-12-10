#!/usr/bin/env node
/**
 * Browser test of the console: the Phase 1 exit gate done the way an admin does it, by clicking.
 *
 * Why it exists: unit tests prove the API; this proves a person can run the platform from the console without a
 *   developer: log in with a user ID, password and authenticator, add places and people, give them user IDs, request a role, have a second
 *   person approve it, change a setting and find it all in the audit log.
 * Purpose: reset a disposable test database, migrate, bootstrap the owner and set their user ID with the admin
 *   command line, start the
 *   built API (which serves the built console), and drive Chromium through the screens. Fails on any browser console
 *   error (including Content-Security-Policy violations). SCREENSHOT_DIR=path keeps a screenshot of each screen.
 * Must never: run without GETITALL_TEST_DATABASE_URL naming a database with "test" in its name, or use real numbers.
 * Dependencies: playwright (Chromium; PLAYWRIGHT_CHROMIUM_PATH may point at an installed one), built dist/ and
 *   apps/console/out. Consumers: npm run test:browser, CI.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const ROOT = new URL('..', import.meta.url).pathname;
const require = createRequire(import.meta.url);
const databaseUrl = process.env.GETITALL_TEST_DATABASE_URL;
if (!databaseUrl) { console.log('browser test skipped: GETITALL_TEST_DATABASE_URL not set'); process.exit(0); }
if (!existsSync(join(ROOT, 'apps/console/out/index.html'))) { console.error('✗ build the console first (npm run build)'); process.exit(1); }

const { chromium } = require('playwright');
const { createPool, migrate, resetTestDatabase } = require(join(ROOT, 'packages/db/dist/index.js'));
const { codeAt, currentStep } = require(join(ROOT, 'apps/api/dist/identity/totp.js'));
const shots = process.env.SCREENSHOT_DIR;
if (shots) mkdirSync(shots, { recursive: true });

const port = await new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const env = {
  ...process.env, GETITALL_ENV: 'test', LOG_LEVEL: 'warn', PORT: String(port), DATABASE_URL: databaseUrl, DATABASE_REQUIRED: 'true',
  GETITALL_SECRET_KEY: Buffer.alloc(32, 9).toString('base64'), MESSAGING_PROVIDER: 'log', GETITALL_RELEASE_DIR: ROOT, GETITALL_REVISION: 'browser',
};
const admin = (...args) => execFileSync(process.execPath, [join(ROOT, 'apps/api/dist/admin.js'), ...args], { env, encoding: 'utf8' });

const pool = createPool(databaseUrl, 'browser-setup');
await resetTestDatabase(pool);
await migrate(pool, join(ROOT, 'db', 'migrations'));
await pool.end();
admin('bootstrap-owner', 'Owner One', '9000000001');
// The authenticator is optional by default (DEC-33); this run requires it for staff so the second-factor screens stay covered.
admin('setting', 'identity.staff_mfa_required', 'true');
// 0.27.0: ordering opens everywhere for the checkout flow (it is off by default and switched on per area at launch).
admin('setting', 'feature.customer_ordering', 'true');
execFileSync(process.execPath, [join(ROOT, 'apps/api/dist/admin.js'), 'set-login', '9000000001', 'owner.one'], { env, input: 'boss passphrase 0001' });

const api = spawn(process.execPath, [join(ROOT, 'apps/api/dist/main.js')], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let apiLog = '';
api.stdout.on('data', (d) => { apiLog += d; });
api.stderr.on('data', (d) => { apiLog += d; });
const base = `http://127.0.0.1:${port}`;
for (let i = 0; i < 50; i++) {
  if (await fetch(`${base}/health`).then((r) => r.ok, () => false)) break;
  await new Promise((r) => setTimeout(r, 200));
}

const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {});
const problems = [];
let step = 0;
async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, deviceScaleFactor: shots ? 2 : 1 });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 40[0134]/.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(e.message));
  return page;
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: join(shots, `${String(++step).padStart(2, '0')}-${name}.png`), fullPage: true }); };
const check = (ok, message) => { if (!ok) throw new Error(message); };

/**
 * User ID and password, then the authenticator (enrolling on first login), then a new password when an administrator
 * chose the first one; returns the page on the console home.
 */
async function logIn(page, loginId, password, name, newPassword) {
  await page.goto(`${base}/`);
  await page.waitForURL('**/console/login/');
  await page.getByLabel('User ID').fill(loginId);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await shot(page, `login-${loginId}`);
  await page.getByRole('button', { name: 'Log in' }).click();
  const secret = await page.getByTestId('mfa-secret').textContent();
  await shot(page, `authenticator-${loginId}`);
  await page.getByLabel('Code from the app').fill(codeAt(secret, currentStep()));
  await page.getByRole('button', { name: 'Confirm' }).click();
  if (newPassword) {
    await page.getByLabel('Current password').fill(password);
    await page.getByLabel('New password', { exact: true }).fill(newPassword);
    await page.getByLabel('Repeat the new password').fill(newPassword);
    await shot(page, `new-password-${loginId}`);
    await page.getByRole('button', { name: 'Save and continue' }).click();
  }
  await page.waitForURL(`${base}/console/`);
  await page.getByText(name, { exact: true }).first().waitFor();
}

/** On People and access, an administrator gives a person a user ID and a first password. */
async function setLogin(page, name, loginId, password) {
  await page.getByRole('cell', { name, exact: true }).click();
  await page.getByRole('heading', { name, exact: true }).waitFor();
  await page.getByRole('button', { name: 'Set user ID' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByLabel('User ID').fill(loginId);
  await dialog.getByLabel('First password').fill(password);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await page.getByText(`User ID ${loginId} set.`).waitFor();
}

try {
  const owner = await newPage();
  await logIn(owner, 'owner.one', 'boss passphrase 0001', 'Owner One');
  await shot(owner, 'home');

  // Places: India › Karnataka › Bengaluru › HSR Layout (with pincodes).
  await owner.getByRole('navigation').getByRole('link', { name: 'Places' }).click();
  await owner.getByRole('link', { name: 'India' }).click();
  const add = async (button, name, code, extra) => {
    await owner.getByRole('button', { name: button }).click();
    const dialog = owner.locator('dialog[open]');
    await dialog.getByLabel('Name', { exact: true }).fill(name);
    await dialog.getByLabel('Code', { exact: true }).fill(code);
    if (extra) await extra(dialog);
    await dialog.getByRole('button', { name: button }).click();
    await owner.getByRole('heading', { name, exact: true }).waitFor();
  };
  await add('Add state', 'Karnataka', 'KA', (d) => d.getByLabel('GST state code').fill('29'));
  await add('Add city', 'Bengaluru', 'BLR');
  await add('Add area', 'HSR Layout', 'HSR', (d) => d.getByLabel('Pincodes').fill('560102, 560068'));
  await owner.getByRole('button', { name: 'All places' }).click();
  await owner.getByLabel('Pincode, or latitude, longitude').fill('560102');
  await owner.getByRole('button', { name: 'Check' }).click();
  await owner.getByText('Served by').waitFor();
  check((await owner.getByText('Served by').textContent()).includes('HSR Layout'), 'pincode 560102 should resolve to HSR Layout');
  await shot(owner, 'places');

  // People: add two people; the checker gets platform_admin by break-glass so a second person exists.
  await owner.getByRole('navigation').getByRole('link', { name: 'People and access' }).click();
  for (const [name, phone] of [['City Lead', '9000000002'], ['Second Admin', '9000000003']]) {
    await owner.getByRole('button', { name: 'Add person' }).click();
    const dialog = owner.locator('dialog[open]');
    await dialog.getByLabel('Full name').fill(name);
    await dialog.getByLabel('Mobile number').fill(phone);
    await dialog.getByRole('button', { name: 'Add' }).click();
    await owner.getByRole('heading', { name, exact: true }).waitFor();
  }
  admin('grant', '9000000003', 'platform_admin');
  await setLogin(owner, 'Second Admin', 'second.admin', 'first passphrase 0003');
  await setLogin(owner, 'City Lead', 'city.lead', 'first passphrase 0002');
  await owner.getByRole('cell', { name: 'City Lead' }).click();
  await owner.getByRole('button', { name: 'Give a role' }).click();
  const grant = owner.locator('dialog[open]');
  await grant.getByLabel('Role').selectOption('city_manager');
  await grant.getByLabel('Where').selectOption({ label: 'India › Karnataka › Bengaluru (city)' });
  await grant.getByRole('button', { name: 'Request' }).click();
  await owner.getByText('Sent for approval').waitFor();
  await shot(owner, 'people');

  // The maker cannot approve their own request.
  await owner.getByRole('navigation').getByRole('link', { name: /Approvals/ }).click();
  await owner.getByRole('cell', { name: /City Lead as City manager/ }).click();
  await owner.getByText('You made this request').waitFor();
  check(await owner.getByRole('button', { name: 'Approve', exact: true }).count() === 0, 'the maker must not see Approve');

  // Support channels (0.30.0): both messengers listed, not connected, with their key forms.
  await owner.getByRole('navigation').getByRole('link', { name: 'Support channels' }).click();
  await owner.getByRole('heading', { name: 'WhatsApp', exact: true }).waitFor();
  await owner.getByRole('heading', { name: 'Telegram', exact: true }).waitFor();
  await owner.getByLabel('Bot token').waitFor();
  await owner.getByLabel('Phone number ID').waitFor();
  await shot(owner, 'support-channels');

  // Settings: a plain change applies now; a risky one waits for approval.
  await owner.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  const row = (label) => owner.getByRole('row').filter({ has: owner.getByText(label, { exact: true }) });
  await row('One-time code lifetime').getByRole('button', { name: 'Change' }).click();
  let dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('New value').fill('420');
  await dialog.getByLabel('Why (kept in the history)').fill('browser test');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await owner.getByText('One-time code lifetime: changed.').waitFor();
  // The notice shows at once; the table reloads just after, so wait for the new value rather than reading it once.
  await row('One-time code lifetime').getByText('420 seconds').waitFor({ timeout: 10_000 });
  await row('Wrong code attempts').getByRole('button', { name: 'Change' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('New value').fill('4');
  await dialog.getByRole('button', { name: 'Request change' }).click();
  await owner.getByText('Wrong code attempts: sent for approval').waitFor();
  await shot(owner, 'settings');

  // A second person approves both requests.
  const checker = await newPage();
  await logIn(checker, 'second.admin', 'first passphrase 0003', 'Second Admin', 'my own passphrase 0003');
  await checker.getByRole('navigation').getByRole('link', { name: /Approvals/ }).click();
  for (const summary of [/City Lead as City manager/, /Wrong code attempts/]) {
    await checker.getByRole('cell', { name: summary }).click();
    await checker.getByRole('button', { name: 'Approve', exact: true }).click();
    await checker.getByText('approved', { exact: true }).first().waitFor();
  }
  await shot(checker, 'approved');

  // The owner sees the effect and the record.
  await owner.reload();
  await owner.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await row('Wrong code attempts').getByText('4', { exact: true }).waitFor();
  await owner.getByRole('navigation').getByRole('link', { name: 'People and access' }).click();
  await owner.getByRole('cell', { name: 'City Lead' }).click();
  await owner.getByRole('cell', { name: 'Bengaluru (city)' }).waitFor();
  await owner.getByRole('navigation').getByRole('link', { name: 'Audit log' }).click();
  await owner.getByLabel('Action starts with').fill('settings.');
  await owner.getByRole('button', { name: 'Filter' }).click();
  await owner.getByRole('cell', { name: 'settings.value.changed' }).first().waitFor();
  await shot(owner, 'audit');
  // Search jumps to a record even on the screen already open (the query string alone changes).
  await owner.getByRole('navigation').getByRole('link', { name: 'People and access' }).click();
  await owner.getByRole('cell', { name: 'City Lead' }).click();
  await owner.getByRole('heading', { name: 'City Lead', exact: true }).waitFor();
  await owner.getByPlaceholder('Search places, people, roles, listings, settings').fill('Second');
  await owner.locator('.results').getByRole('link', { name: /Second Admin/ }).click();
  await owner.getByRole('heading', { name: 'Second Admin', exact: true }).waitFor();

  // Catalogue: a category, a product drafted and published, switched on for the platform, then explained for an area.
  await owner.getByRole('navigation').getByRole('link', { name: 'Categories' }).click();
  await owner.getByRole('button', { name: 'Add category' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Name', { exact: true }).fill('Home appliances');
  await dialog.getByLabel('Code', { exact: true }).fill('home-appliances');
  await dialog.getByLabel('HSN code').fill('8509');
  await dialog.getByLabel('GST rate (%)').fill('18');
  await dialog.getByLabel('Return window (days)').fill('10');
  await dialog.getByRole('button', { name: 'Add category' }).click();
  await owner.getByRole('heading', { name: 'Home appliances', exact: true }).waitFor();
  await shot(owner, 'catalogue-category');
  await owner.getByRole('navigation').getByRole('link', { name: 'Products and services' }).click();
  await owner.getByRole('button', { name: 'Add product or service' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Category').selectOption({ label: 'Home appliances' });
  await dialog.getByLabel('Name', { exact: true }).fill('Mixer grinder 750 W');
  await dialog.getByRole('button', { name: 'Create and open the editor' }).click();
  await owner.waitForURL('**/console/item/?id=*');
  await owner.getByRole('button', { name: 'Add variant' }).click();
  const variant = owner.locator('.card.inset').first();
  await variant.getByLabel('Name', { exact: true }).fill('750 W, white');
  await variant.getByLabel('MRP (₹)').fill('4,999.50');
  await owner.getByRole('button', { name: 'Save draft' }).click();
  await owner.getByText('Draft saved.').waitFor();
  await owner.getByRole('button', { name: 'Check' }).click();
  await owner.getByText('Ready to publish: nothing is missing.').waitFor();
  await owner.getByRole('button', { name: 'Publish', exact: true }).click();
  await owner.getByText('Published: the listing is live').waitFor();
  await owner.getByRole('cell', { name: /MRP ₹4,999\.50/ }).waitFor();
  await shot(owner, 'catalogue-item');
  await owner.getByRole('navigation').getByRole('link', { name: 'Availability by place' }).click();
  await owner.getByRole('button', { name: 'Switch a category' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Category').selectOption({ label: 'Home appliances' });
  await dialog.getByLabel('Note').fill('launch');
  await dialog.getByRole('button', { name: 'Save switch' }).click();
  await owner.getByRole('link', { name: 'Home appliances' }).waitFor();
  await shot(owner, 'catalogue-availability');
  await owner.getByPlaceholder('Search places, people, roles, listings, settings').fill('Mixer');
  await owner.locator('.results').getByRole('link', { name: /Mixer grinder 750 W/ }).click();
  await owner.waitForURL('**/console/item/?id=*');
  await owner.getByRole('heading', { name: 'Where is it offered?' }).waitFor();
  await owner.getByLabel('Place').selectOption({ label: 'Karnataka › Bengaluru › HSR Layout (area)' });
  await owner.getByText('Offered here to retail, business, institution buyers.').waitFor();
  await shot(owner, 'catalogue-explain');

  // Pricing: a retail list for everyone with GST included, one price, active; then "Why this price?" for an area.
  await owner.getByRole('navigation').getByRole('link', { name: 'Price lists' }).click();
  await owner.getByRole('button', { name: 'New price list' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Name', { exact: true }).fill('Retail');
  await dialog.getByRole('button', { name: 'Create price list' }).click();
  await owner.getByRole('heading', { name: 'Retail', exact: true }).waitFor();
  await owner.getByRole('button', { name: 'Add price' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Listing').fill('Mixer grinder 750 W');
  await dialog.getByLabel('Variant').locator('option', { hasText: '750 W, white' }).waitFor({ state: 'attached' });
  await dialog.getByLabel('Variant').selectOption({ label: '750 W, white (MRP ₹4,999.50)' });
  await dialog.getByLabel(/^Price \(₹/).fill('5,200');
  await dialog.getByRole('button', { name: 'Save price' }).click();
  await dialog.getByText('above the MRP').waitFor();
  await dialog.getByLabel(/^Price \(₹/).fill('4,499');
  await dialog.getByRole('button', { name: 'Save price' }).click();
  await owner.getByText('Price saved.').waitFor();
  await owner.getByRole('button', { name: 'Make active' }).click();
  await owner.locator('.card').filter({ has: owner.getByRole('heading', { name: 'Retail', exact: true }) }).getByText('active', { exact: true }).waitFor();
  await shot(owner, 'pricing-list');
  await owner.getByRole('navigation').getByRole('link', { name: 'Why this price?' }).click();
  await owner.getByLabel('Listing').fill('Mixer grinder 750 W');
  await owner.getByLabel('Variant').locator('option', { hasText: '750 W, white' }).waitFor({ state: 'attached' });
  await owner.getByLabel('Variant').selectOption({ label: '750 W, white (MRP ₹4,999.50)' });
  await owner.getByLabel('Place').selectOption({ label: 'Karnataka › Bengaluru › HSR Layout (area)' });
  await owner.getByText('Price list "Retail" wins').waitFor();
  check((await owner.locator('dl.facts').first().textContent()).includes('₹4,499 with GST'), 'the price with GST is shown');
  await shot(owner, 'pricing-why');

  // Accounts: a business account with a GSTIN site, sent for verification by a second person.
  await owner.getByRole('navigation').getByRole('link', { name: 'Business accounts' }).click();
  await owner.getByRole('button', { name: 'New account' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Legal name').fill('Sri Lakshmi Stores');
  await dialog.getByLabel('Looked after by').selectOption({ label: 'India › Karnataka › Bengaluru (city)' });
  await dialog.getByRole('button', { name: 'Create account' }).click();
  await owner.getByRole('heading', { name: 'Sri Lakshmi Stores', exact: true }).waitFor();
  await owner.getByRole('button', { name: 'Add site' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Site name').fill('Shop');
  await dialog.getByLabel('Address').fill('12 Main Road, HSR Layout');
  await dialog.getByLabel('Pincode').fill('560102');
  await dialog.getByLabel(/^GSTIN/).fill('29ABCDE1234F1ZW');
  await dialog.getByRole('button', { name: 'Add site' }).click();
  await owner.getByText('Site added.').waitFor();
  await owner.getByRole('button', { name: 'Ask to verify and activate' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('What was checked').fill('GSTIN certificate seen');
  await dialog.getByRole('button', { name: 'Send for verification' }).click();
  await owner.getByText('Sent for verification').waitFor();
  await shot(owner, 'accounts');

  // Partners: a distributor added with its PAN; the person who entered the details cannot verify them, a second admin does.
  await owner.getByRole('navigation').getByRole('link', { name: 'Partners', exact: true }).click();
  await owner.getByRole('button', { name: 'New partner' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Legal name').fill('Annapoorna Distributors LLP');
  await dialog.getByLabel('Trade name').fill('Annapoorna');
  await dialog.getByLabel('Constitution').selectOption('llp');
  await dialog.getByLabel('Looked after by').selectOption({ label: 'India › Karnataka › Bengaluru (city)' });
  await dialog.getByRole('button', { name: 'Add partner' }).click();
  await owner.getByRole('heading', { name: /Annapoorna PT-1001/ }).waitFor();
  await owner.getByText('Business details are not verified yet.').waitFor();
  await owner.locator('.card').filter({ has: owner.getByRole('heading', { name: 'PAN, GSTIN and Udyam' }) }).getByRole('button', { name: 'Add' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Number').fill('AAAFA1234B');
  await dialog.getByRole('button', { name: 'Add' }).click();
  await owner.getByRole('cell', { name: 'AAAFA1234B' }).waitFor();
  check(await owner.getByRole('button', { name: 'Verify or reject' }).count() === 0, 'the person who entered a part must not see Verify');
  await shot(owner, 'partner-file');
  await checker.goto(`${base}/console/partners/`);
  await checker.getByRole('cell', { name: /Annapoorna/ }).first().click();
  await checker.getByRole('button', { name: 'Verify or reject' }).first().click();
  dialog = checker.locator('dialog[open]');
  await dialog.getByLabel(/What you checked/).fill('LLP deed and address proof seen');
  await dialog.getByRole('button', { name: 'Verify', exact: true }).click();
  await checker.locator('dl.facts').getByText('verified', { exact: true }).waitFor();
  await checker.getByText('LLP deed and address proof seen').first().waitFor();
  await shot(checker, 'partner-verified');

  // 0.25.0: bulk import checks a file and lists errors by row; assortments, AMC templates and the academy open.
  await owner.getByRole('navigation').getByRole('link', { name: 'Bulk import' }).click();
  await owner.getByLabel('Category').selectOption({ label: 'Home appliances' });
  await owner.getByLabel('CSV file').setInputFiles({ name: 'mixers.csv', mimeType: 'text/csv', buffer: Buffer.from('item_code,name,variant_code,mrp_rupees\nmixer-2,Mixer two,white,abc\n') });
  await owner.getByRole('button', { name: 'Check the file' }).click();
  await owner.getByRole('heading', { name: 'IMP-1001' }).waitFor();
  await owner.getByText('mrp_rupees must be an amount in rupees').waitFor();
  check(await owner.getByRole('button', { name: 'Apply' }).count() === 0, 'a file with errors cannot be applied');
  await shot(owner, 'bulk-import-errors');
  await owner.getByRole('navigation').getByRole('link', { name: 'Assortments' }).click();
  await owner.getByRole('button', { name: 'New assortment' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Name').fill('Hospital approved list');
  await dialog.getByRole('button', { name: 'Create assortment' }).click();
  await owner.getByRole('heading', { name: 'Hospital approved list', exact: true }).waitFor();
  await shot(owner, 'assortment');
  await owner.getByRole('navigation').getByRole('link', { name: 'AMC templates' }).click();
  await owner.getByText('No AMC templates yet.').waitFor();
  await owner.getByRole('navigation').getByRole('link', { name: 'Academy' }).click();
  await owner.getByRole('heading', { name: 'My skills' }).waitFor();
  await owner.getByRole('heading', { name: 'Who holds which skill' }).waitFor();
  await shot(owner, 'academy');

  // 0.26.0: stock is received at a Bengaluru warehouse; the shop at pincode 560102 finds the mixer in stock and the cart prices it.
  await owner.getByRole('navigation').getByRole('link', { name: 'Stock' }).click();
  await owner.getByRole('button', { name: 'New location' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Name').fill('Bengaluru warehouse');
  await dialog.getByLabel('Code', { exact: true }).fill('blr-wh-1');
  await dialog.getByLabel(/^Place/).selectOption({ label: 'India › Karnataka › Bengaluru (city)' });
  await dialog.getByRole('button', { name: 'Create location' }).click();
  await owner.getByRole('heading', { name: 'Bengaluru warehouse' }).waitFor();
  await owner.getByRole('button', { name: 'Receive stock' }).click();
  dialog = owner.locator('dialog[open]');
  await dialog.getByLabel('Listing').fill('Mixer grinder 750 W');
  await dialog.getByLabel('Variant').selectOption({ label: '750 W, white (MRP ₹4,999.50)' });
  await dialog.getByLabel('Units received').fill('5');
  await dialog.getByLabel('Reason').fill('Opening stock');
  await dialog.getByRole('button', { name: 'Receive', exact: true }).click();
  await owner.getByRole('cell', { name: '+5 → 5' }).waitFor();
  await shot(owner, 'stock-location');
  await owner.getByRole('navigation').getByRole('link', { name: 'Shop' }).click();
  await owner.getByLabel('Pincode').fill('560102');
  await owner.getByRole('button', { name: 'Deliver here' }).click();
  await owner.getByText('Delivering to HSR Layout (560102).').waitFor();
  await owner.getByLabel('Search products').fill('mixer');
  await owner.getByRole('cell', { name: /Mixer grinder 750 W/ }).click();
  await owner.getByRole('cell', { name: '5 left' }).waitFor();
  await owner.getByRole('button', { name: 'Add to cart' }).click();
  await owner.getByText('Total ₹4,499').waitFor();
  await shot(owner, 'shop-cart');
  // 0.27.0: check out, pay in the sandbox, and find the placed order.
  await owner.getByRole('link', { name: 'Check out' }).click();
  await owner.getByLabel('Delivery address').fill('12 Main Road, HSR Layout, Bengaluru');
  await owner.getByLabel('Mobile number').fill('9000000001');
  await owner.getByRole('button', { name: /Place order/ }).click();
  await owner.getByRole('button', { name: 'Pay in the sandbox' }).click();
  await owner.getByText('Thank you. Your order is placed.').waitFor();
  await shot(owner, 'checkout-paid');
  await owner.getByRole('link', { name: 'See my orders' }).click();
  await owner.getByRole('cell', { name: /OD-100001/ }).click();
  await owner.getByText('Mixer grinder 750 W').first().waitFor();
  await shot(owner, 'order');
  // 0.28.0: GETITALL staff fulfil it (sandbox courier), the invoice opens, the buyer returns it, it is refunded.
  await owner.getByRole('button', { name: 'Accept' }).click();
  await owner.getByRole('button', { name: 'Mark packed' }).click();
  await owner.getByRole('button', { name: 'Dispatch', exact: true }).click();
  const dispatch = owner.getByRole('dialog', { name: 'Dispatch' });
  await dispatch.getByRole('combobox').selectOption('sandbox');
  await dispatch.getByRole('button', { name: 'Dispatch and issue invoice' }).click();
  await owner.getByText(/SH-100001 · Sandbox courier · AWB SBX100001/).waitFor();
  await owner.getByRole('button', { name: 'delivered', exact: true }).click(); // its optional note prompt is dismissed
  await owner.getByRole('button', { name: 'Return items' }).waitFor();
  const invoiceLink = owner.getByRole('link', { name: /Tax invoice GI\// });
  const invoiceHref = await invoiceLink.getAttribute('href');
  await owner.getByRole('button', { name: 'Return items' }).click();
  const returning = owner.getByRole('dialog', { name: 'Return items' });
  await returning.getByLabel(/Mixer grinder 750 W/).fill('1');
  await returning.getByLabel('Why are you returning them?').fill('Too loud');
  await returning.getByRole('button', { name: 'Ask for the return' }).click();
  await owner.getByRole('cell', { name: /RT-100001/ }).waitFor();
  await owner.getByRole('button', { name: 'Approve', exact: true }).click();
  await owner.getByRole('button', { name: 'Received, back in stock' }).click();
  await owner.getByText(/RF-100001 · ₹4,499/).waitFor();
  await owner.getByRole('link', { name: /Credit note GI\// }).waitFor();
  await shot(owner, 'order-returned');
  await owner.goto(`${base}${invoiceHref}`);
  await owner.getByRole('heading', { name: /Tax invoice GI\// }).waitFor();
  await owner.getByText('Supply within the state: CGST and SGST.', { exact: false }).waitFor();
  await shot(owner, 'invoice');

  // A city manager starts Places at their own city and can open what is inside it.
  const lead = await newPage();
  await logIn(lead, 'city.lead', 'first passphrase 0002', 'City Lead', 'my own passphrase 0002');
  await lead.getByRole('navigation').getByRole('link', { name: 'Places' }).click();
  await lead.getByRole('link', { name: 'Bengaluru' }).click();
  await lead.getByRole('heading', { name: 'Bengaluru', exact: true }).waitFor();
  await lead.getByRole('link', { name: 'HSR Layout' }).click();
  await lead.getByRole('heading', { name: 'HSR Layout', exact: true }).waitFor();
  check(await lead.getByRole('button', { name: 'India' }).count() === 0, 'places above the scope are not offered');
  await shot(lead, 'city-manager-places');

  // 0.32.0: the theme choice applies at once and survives a reload; System follows the device again.
  await owner.getByRole('button', { name: /Account menu/ }).click();
  await owner.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'Dark' }).click();
  check(await owner.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'Dark theme should apply at once');
  await owner.reload();
  await owner.getByRole('button', { name: /Account menu/ }).waitFor();
  check(await owner.evaluate(() => document.documentElement.dataset.theme) === 'dark', 'the Dark theme should survive a reload');
  await shot(owner, 'theme-dark');
  await owner.getByRole('button', { name: /Account menu/ }).click();
  await owner.getByRole('group', { name: 'Theme' }).getByRole('button', { name: 'System' }).click();
  check(await owner.evaluate(() => document.documentElement.dataset.theme) === undefined, 'System should follow the device');
  await owner.getByRole('menuitem', { name: 'Log out' }).click();
  await owner.waitForURL('**/console/login/');
  await owner.goto(`${base}/console/settings/`);
  await owner.waitForURL('**/console/login/');

  if (problems.length) throw new Error('browser console errors:\n' + problems.join('\n'));
  console.log(`browser OK: owner and a second admin ran the Phase 1 gate, the catalogue, pricing, accounts, partners, import, assortment, academy, stock, shop, checkout, fulfilment, invoice and return flows in the console on port ${port}`);
} catch (error) {
  console.error('✗ ' + (error.stack ?? error));
  if (problems.length) console.error(problems.join('\n'));
  console.error(apiLog.slice(-3000));
  process.exitCode = 1;
} finally {
  await browser.close();
  api.kill('SIGTERM');
}
