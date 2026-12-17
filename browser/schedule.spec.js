import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import { baseline, parseSchedule, validateAssignments } from '../public/model.js';
import { sample } from '../public/sample.js';

const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

test('imports a published schedule, repairs a room closure, and exports the result', async ({ page }, info) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  const file = { name: 'schedule.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(sample)) };
  await page.locator('#import-file').setInputFiles(file);
  await expect(page.getByRole('status')).toHaveText('Schedule imported.');

  await page.getByLabel('Select room').selectOption('dock');
  await page.getByLabel('Room out of service').check();
  await page.getByRole('button', { name: 'Save disruption' }).click();
  const original = page.getByRole('table', { name: 'Original timetable' });
  await expect(original.getByRole('row', { name: /Mapping the shoreline/ })).toContainText('Conflict');
  await page.getByRole('button', { name: 'Repair schedule' }).click();
  await expect(page.getByRole('status')).toHaveText('Optimal repair');
  await expect(page.getByRole('region', { name: 'Repair summary' })).toContainText('2 changed · 0 unassigned · 0 minutes moved');
  const proposal = page.getByRole('table', { name: 'Proposed timetable' });
  await expect(proposal.getByRole('row', { name: /Opening briefing/ })).toContainText('Locked');
  await expect(proposal.getByRole('row', { name: /Mapping the shoreline/ })).toContainText('Assembly Hall');
  const screenshot = info.outputPath('repaired-desktop.png');
  await page.screenshot({ path: screenshot, animations: 'disabled', fullPage: true });
  expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);

  await page.getByRole('button', { name: 'Changes', exact: true }).click();
  await expect(page.getByText('Dock Studio is unavailable.').first()).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export proposal' }).click();
  const path = await (await download).path();
  const output = parseSchedule(JSON.parse(await readFile(path, 'utf8')));
  expect(validateAssignments(output, baseline(output))).toEqual([]);
  expect(output.events.find(event => event.id === 'maps').placement.room).toBe('hall');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.getByRole('region', { name: 'Timetable' }).getByRole('button', { name: 'Mapping the shoreline', exact: true }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Event details' })).toBeVisible();
  await page.getByLabel('Start', { exact: true }).selectOption('2');
  await page.getByRole('button', { name: 'Set placement' }).press('Enter');
  await expect(page.getByRole('status')).toHaveText(/overlaps Coastal funding roundtable/);
  await page.screenshot({ path: info.outputPath('comparison-mobile.png'), animations: 'disabled', fullPage: true });
  expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);
  expect(errors).toEqual([]);
});

test('reports locked infeasibility and resource shortages as separate outcomes', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Room out of service').check();
  await page.getByRole('button', { name: 'Save disruption' }).click();
  await page.getByRole('button', { name: 'Repair schedule' }).click();
  await expect(page.getByRole('status')).toContainText('locked assignments conflict');
  await expect(page.getByText('Assembly Hall is unavailable.', { exact: true })).toBeVisible();

  await page.getByLabel('Room out of service').uncheck();
  await page.getByRole('button', { name: 'Save disruption' }).click();
  await page.getByLabel('Disruption type').selectOption('resource');
  await page.getByLabel('Available units').fill('0');
  await page.getByRole('button', { name: 'Save disruption' }).click();
  await page.getByRole('button', { name: 'Repair schedule' }).click();
  await expect(page.getByRole('status')).toContainText('full schedule infeasible');
  await expect(page.getByRole('region', { name: 'Repair summary' })).toContainText('2 unassigned');
});

test('allows correcting an imported lock with no placement', async ({ page }) => {
  await page.goto('/');
  const unplaced = { ...sample.events[0], placement: null };
  const input = { ...sample, events: [unplaced, ...sample.events.slice(1)] };
  await page.locator('#import-file').setInputFiles({ name: 'locked.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(input)) });
  await expect(page.getByRole('status')).toHaveText('Schedule imported.');
  await page.getByRole('button', { name: 'Repair schedule' }).click();
  await expect(page.getByRole('status')).toContainText('locked assignments conflict');
  await page.getByRole('button', { name: 'Event', exact: true }).click();
  await page.getByLabel('Lock original placement').uncheck();
  await page.getByRole('button', { name: 'Repair schedule' }).click();
  await expect(page.getByRole('status')).toHaveText('Optimal repair');
  await expect(page.getByRole('region', { name: 'Repair summary' })).toContainText('0 unassigned');
});

test('editing an event cannot widen an explicitly empty start window', async ({ page }) => {
  await page.goto('/');
  const input = { ...sample, events: [{ ...sample.events[1], allowedStarts: [] }] };
  await page.locator('#import-file').setInputFiles({ name: 'restricted.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(input)) });
  await expect(page.getByRole('status')).toHaveText('Schedule imported.');
  await page.getByRole('button', { name: 'Event', exact: true }).click();
  await page.getByRole('button', { name: 'Edit event' }).click();
  await expect(page.getByLabel('Limit start slots')).toBeChecked();
  await page.getByLabel('Event name').fill('Shoreline session');
  await page.getByRole('button', { name: 'Save event' }).click();
  await page.getByRole('button', { name: 'Repair schedule' }).click();
  await expect(page.getByRole('region', { name: 'Repair summary' })).toContainText('1 unassigned');
});

async function repairStudio(page) {
  await page.goto('/');
  await page.locator('#import-file').setInputFiles('docs/must-fit.json');
  await expect(page.getByRole('status')).toHaveText('Schedule imported.');
  await page.getByRole('button', { name: 'Repair schedule' }).click();
  await expect(page.getByRole('status')).toContainText('Best possible coverage');
}

for (const width of [1440, 390]) {
  test(`compares a verified alternate without replacing the proposal at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 950 });
    await repairStudio(page);
    const proposal = page.getByRole('table', { name: 'Proposed timetable' });
    const before = await proposal.innerText();
    const summary = page.getByRole('region', { name: 'Repair summary' });
    const fit = page.getByRole('button', { name: /What if this event must fit\? Printmaking/ });
    await expect(proposal.getByRole('button', { name: /must fit/ })).toHaveCount(1);
    if (width === 390) await page.getByRole('button', { name: 'Changes' }).click();
    await fit.press('Enter');
    const alternate = page.getByRole('region', { name: /Read-only alternate · Printmaking/ });
    await expect(alternate.getByRole('heading')).toBeFocused();
    await expect(alternate).toContainText('Optimal alternate');
    await expect(alternate).toContainText('09:30–10:30 · Studio · Jo');
    const changes = alternate.getByRole('listitem');
    await expect(changes).toHaveCount(2);
    await expect(changes.filter({ hasText: 'Drawing' }).getByRole('definition')).toHaveText([
      '09:00–10:00 · Studio · Jo', 'Unassigned',
    ]);
    const review = changes.filter({ hasText: 'Portfolio review' });
    await expect(review).toContainText('Moved');
    await expect(review.getByRole('definition')).toHaveText(['10:00–10:30 · Studio · Jo', '09:00–09:30 · Studio · Jo']);
    await expect(alternate.getByRole('definition').filter({ hasText: '→' })).toHaveText([
      '1 → 1 (0)', '0 → 3 (+3)', '0 → 60 (+60)', '0 → 1 (+1)',
    ]);
    await expect(summary).toContainText('0 changed · 1 unassigned · 0 minutes moved');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: info.outputPath(`alternate-${width}.png`), fullPage: true });
    expect((await new AxeBuilder({ page }).withTags(tags).analyze()).violations).toEqual([]);

    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export proposal' }).click();
    const exported = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    const original = parseSchedule(JSON.parse(await readFile('docs/must-fit.json', 'utf8')));
    expect(exported).toEqual(original);
    await alternate.getByRole('button', { name: 'Close' }).press('Enter');
    await expect(fit).toBeFocused();
    if (width === 390) await page.getByRole('button', { name: 'Proposed' }).click();
    expect(await proposal.innerText()).toBe(before);
  });
}

test('compares with the displayed manual proposal and respects a new lock', async ({ page }) => {
  await repairStudio(page);
  const table = page.getByRole('table');
  await table.getByRole('button', { name: 'Portfolio review' }).click();
  await page.getByRole('button', { name: 'Unassign', exact: true }).click();
  const fit = page.getByRole('button', { name: /must fit\? Printmaking/ });
  await fit.click();
  const alternate = page.getByRole('region', { name: /Read-only alternate/ });
  const review = alternate.getByRole('listitem').filter({ hasText: 'Portfolio review' });
  await expect(review.getByText('Assigned', { exact: true })).toBeVisible();
  await expect(review.getByRole('definition')).toHaveText(['Unassigned', '09:00–09:30 · Studio · Jo']);
  await expect(alternate).toContainText('2 → 1 (-1)');
  await expect(table.getByRole('row', { name: /Portfolio review/ })).toContainText('Unassigned');

  await table.getByRole('button', { name: 'Drawing', exact: true }).click();
  await page.getByLabel('Lock original placement').check();
  await page.getByRole('button', { name: 'Repair schedule' }).click();
  await fit.click();
  await expect(alternate).toContainText('Proven infeasible');
  await expect(alternate.getByRole('definition')).toHaveCount(0);
});

// Deliver even cancelled requests so the app must reject stale replies itself.
async function holdReplies(page) {
  await page.evaluate(() => {
    window.replies = [];
    window.Worker = class extends EventTarget {
      postMessage(request) {
        window.replies.push(async (options = {}, override = {}) => {
          const { repair } = await import('/solver.js');
          const result = repair(request.schedule, { requiredEventId: request.requiredEventId, ...options });
          this.dispatchEvent(new MessageEvent('message', { data: { result: { ...result, ...override } } }));
        });
      }
      terminate() {}
    };
  });
}

test('ignores late replies after a different selection, an edit, and a new repair', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await repairStudio(page);
  await page.getByRole('table').getByRole('button', { name: 'Portfolio review' }).click();
  await page.getByRole('button', { name: 'Unassign', exact: true }).click();
  await holdReplies(page);
  const print = page.getByRole('button', { name: /must fit\? Printmaking/ });
  const review = page.getByRole('button', { name: /must fit\? Portfolio review/ });
  const alternate = page.getByRole('region', { name: /Read-only alternate/ });
  await print.click();
  await review.click();
  await page.evaluate(() => window.replies[0]());
  await expect(alternate).toContainText('Searching');
  await page.evaluate(() => window.replies[1]());
  await expect(alternate).toContainText('10:00–10:30 · Studio · Jo');

  await print.click();
  await page.getByLabel('Start', { exact: true }).selectOption('2');
  await page.getByRole('button', { name: 'Set placement' }).click();
  await expect(page.getByRole('status')).toHaveText('Portfolio review placement updated.');
  await page.evaluate(() => window.replies[2]());
  await expect(alternate).toBeHidden();
  await expect(page.locator('#comparison')).toBeEmpty();
  await expect(page.getByRole('status')).toHaveText('Portfolio review placement updated.');

  await print.click();
  await page.getByRole('button', { name: 'Repair schedule' }).click();
  await page.evaluate(() => window.replies[3]());
  await expect(page.getByRole('status')).toContainText('Repairing');
  await page.evaluate(() => window.replies[4]());
  await expect(page.getByRole('status')).toContainText('Best possible coverage');
  await expect(alternate).toBeHidden();
});

test('reports limited searches separately and rejects an invalid alternate', async ({ page }) => {
  await repairStudio(page);
  await holdReplies(page);
  const fit = page.getByRole('button', { name: /must fit\? Printmaking/ });
  const alternate = page.getByRole('region', { name: /Read-only alternate/ });
  await fit.click();
  await page.evaluate(() => window.replies[0]({ budget: 0 }));
  await expect(alternate).toContainText('optimality unproven');
  await expect(alternate).toContainText('09:30–10:30 · Studio · Jo');
  await fit.click();
  await page.evaluate(() => window.replies[1]({ budget: 0 }, { assignments: null }));
  await expect(alternate).toContainText('Unknown');
  await expect(alternate.getByRole('definition')).toHaveCount(0);
  await fit.click();
  await page.evaluate(() => window.replies[2]({ requiredEventId: undefined }));
  await expect(alternate).toContainText('failed independent schedule validation');
  await expect(alternate.getByRole('definition')).toHaveCount(0);
});
