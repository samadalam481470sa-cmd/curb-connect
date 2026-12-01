import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { pdfFromPages } from '../../api/test/fixtures/plan-pdf';
import { CAD_TAKEOFF_FIXTURE } from '../../api/test/fixtures/takeoff-cad';

import { chooseDevIdentity } from './dev-identity';

async function withRejectedPreferenceWrite(page: Page, key: string, check: () => Promise<void>) {
  const setter = await page.evaluateHandle(() => Storage.prototype.setItem);
  try {
    await page.evaluate(
      ({ original, key: rejected }) => {
        Storage.prototype.setItem = function (name, value) {
          if (name === rejected)
            throw new DOMException('Storage unavailable', 'QuotaExceededError');
          original.call(this, name, value);
        };
      },
      { original: setter, key },
    );
    await check();
  } finally {
    await page.evaluate((original) => {
      Storage.prototype.setItem = original;
    }, setter);
    await setter.dispose();
  }
}

test('opens a prior private plan revision, renders the selected sheet, and restores zoom', async ({
  page,
  baseURL,
}) => {
  test.skip(
    process.env.E2E_ENTERPRISE_DEV !== '1',
    'Requires the seeded local development identity provider.',
  );
  test.setTimeout(180_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Ftakeoff');
  await page.waitForURL('**/enterprise/takeoff');
  await expect(page.getByRole('heading', { name: 'Digital Takeoff', exact: true })).toBeVisible({
    timeout: 15_000,
  });
  const me = await page.request.get('/v1/me');
  expect(me.status()).toBe(200);
  expect((await me.json()).user.email).toBe('demo-roof-owner@example.test');

  const headers = { origin };
  const status = await page.request.get('/v1/enterprise/status');
  expect(status.status()).toBe(200);
  const wasEnabled = (await status.json()).enabled === true;
  if (!wasEnabled) {
    const enabled = await page.request.put('/v1/enterprise/status', {
      headers,
      data: { enabled: true },
    });
    expect(enabled.status()).toBe(200);
  }

  async function create(path: string, data: object, revision?: number) {
    const requestHeaders =
      revision === undefined ? headers : { ...headers, 'if-match': '"' + revision + '"' };
    const result = await page.request.post(path, { headers: requestHeaders, data });
    expect(result.status(), await result.text()).toBe(201);
    return result.json();
  }

  try {
    const project = await create('/v1/enterprise/projects', {
      name: 'Takeoff viewer browser fixture ' + randomUUID(),
      originalContractMinor: 10000000,
    });
    const root = '/v1/enterprise/projects/' + project.id;
    const original = await create(root + '/documents', {
      title: 'Original canopy drawings',
      category: 'plans',
      filename: 'issue-a.pdf',
      contentBase64: Buffer.from(
        pdfFromPages([
          {
            width: 1224,
            height: 792,
            content: [
              'q 2 0 0 2 50 0 cm 25 50 m 100 50 l S Q',
              '400 200 12 12 re S 500 240 10 10 re S 610 280 20 10 re S',
              '600 448.928 m 594 438.536 l 606 438.536 l h S',
              '700 576 m 704 576 l 704 582 l 710 582 l 710 586 l 704 586 l 704 592 l 700 592 l 700 586 l 694 586 l 694 582 l 700 582 l h S',
              '808 442 m 808 446.418278 804.418278 450 800 450 c 795.581722 450 792 446.418278 792 442 c 792 437.581722 795.581722 434 800 434 c 804.418278 434 808 437.581722 808 442 c S',
            ].join('\n'),
          },
          { width: 612, height: 792, rotation: 90 },
        ]),
      ).toString('base64'),
      clientRequestId: randomUUID(),
    });
    const laterVersion = await create(
      root + '/documents/' + original.documentSetId + '/versions',
      {
        filename: 'issue-b.pdf',
        contentBase64: Buffer.from(pdfFromPages([{ width: 600, height: 600 }])).toString('base64'),
        revisionNote: 'Replacement revision with a different page count.',
        clientRequestId: randomUUID(),
      },
      1,
    );
    const earlierPlan = await create(root + '/takeoff/plan-sets', {
      title: 'Canopy review drawings',
      revisionLabel: 'Issue A',
      versionIds: [original.id],
      clientRequestId: randomUUID(),
    });

    await page.reload();
    await page.getByRole('combobox', { name: /^Commercial project/ }).selectOption(project.id);
    await page.getByRole('button', { name: /^Canopy review drawings/ }).click();
    await page.getByRole('button', { name: 'Open sheet 2' }).click();
    const viewer = page.getByRole('region', { name: 'Plan sheet viewer' });
    await expect(
      viewer.getByText('Issue A · Original canopy drawings · Vault version 1'),
    ).toBeVisible();
    const canvas = viewer.getByRole('img', { name: 'Rendered drawing for sheet 2' });
    await expect(canvas).toBeVisible({ timeout: 15_000 });
    expect(
      await canvas.evaluate((element) => {
        if (!(element instanceof HTMLCanvasElement)) return false;
        const pixels = element
          .getContext('2d')
          ?.getImageData(0, 0, element.width, element.height).data;
        if (!pixels) return false;
        for (let i = 0; i < pixels.length; i += 4) {
          if ((pixels[i] ?? 255) < 245 && (pixels[i + 3] ?? 0) > 0) return true;
        }
        return false;
      }),
    ).toBe(true);

    await viewer.getByRole('button', { name: 'Fit sheet' }).click();
    await viewer.getByRole('button', { name: 'Zoom in' }).click();
    await expect(viewer.getByLabel('View zoom')).toHaveText('125% of fit');
    await expect(canvas).toBeVisible();
    const viewport = viewer.getByLabel('Drawing viewport for sheet 2');
    const scrollKey = await viewport.evaluate((element) =>
      element.scrollHeight > element.clientHeight ? 'ArrowDown' : 'ArrowRight',
    );
    await viewport.press(scrollKey);
    await expect
      .poll(() => viewport.evaluate((element) => Math.max(element.scrollTop, element.scrollLeft)))
      .toBeGreaterThan(0);
    const thumbnails = viewer.getByRole('navigation', { name: 'Sheets in this PDF' });
    await expect(thumbnails.locator('canvas:not([hidden])').first()).toBeVisible();
    const ratio = async () =>
      canvas.evaluate((element) =>
        element instanceof HTMLCanvasElement ? element.width / element.height : 0,
      );
    await expect.poll(ratio).toBeGreaterThan(1);
    await viewer.getByRole('button', { name: 'Rotate clockwise' }).click();
    await expect(canvas).toBeVisible();
    await expect.poll(ratio).toBeLessThan(1);
    await thumbnails.getByRole('button', { name: 'Sheet 1' }).click();
    await expect(viewer.getByRole('img', { name: 'Rendered drawing for sheet 1' })).toBeVisible();
    await viewer.getByRole('button', { name: 'Close sheet' }).click();
    await expect(page.getByRole('button', { name: 'Open sheet 2' })).toBeFocused();

    await test.step('Snap to transformed PDF endpoints and lines within the enabled tolerance', async () => {
      const openFirst = page.getByRole('button', { name: 'Open sheet 1', exact: true });
      await openFirst.click();
      const sheetOne = viewer.getByRole('img', { name: 'Rendered drawing for sheet 1' });
      const comparison = viewer.getByRole('checkbox', { name: 'Snap to geometry' });
      const calibration = viewer.getByRole('region', { name: 'Sheet scale calibration' });
      const coordX = calibration.getByLabel('Reference point A X (pt)', { exact: true });
      const coordY = calibration.getByLabel('Reference point A Y (pt)', { exact: true });
      await expect(sheetOne).toBeVisible();
      await expect(comparison).toBeChecked();
      await calibration.getByRole('button', { name: 'Calibrate scale' }).click();

      async function pickAt(x: number, yOffset: number, enabled: boolean) {
        await calibration.getByRole('button', { name: 'Pick reference point a' }).click();
        if (enabled) await expect(sheetOne).toHaveAttribute('data-geometry-snap', 'ready');
        const box = await sheetOne.boundingBox();
        if (!box) throw new Error('The vector fixture drawing is missing.');
        await sheetOne.click({
          position: { x: (x / 1224) * box.width, y: (692 / 792) * box.height + yOffset },
        });
      }

      await pickAt(103, 3, true);
      await expect(coordX).toHaveValue('100');
      await expect(coordY).toHaveValue('692');
      await expect(viewer.getByText('Snapped to drawing endpoint')).toBeVisible();
      await pickAt(150, 4, true);
      await expect(coordY).toHaveValue('692');
      expect(Math.abs(Number(await coordX.inputValue()) - 150)).toBeLessThan(8);
      await expect(viewer.getByText('Snapped to drawing line')).toBeVisible();

      await withRejectedPreferenceWrite(
        page,
        'fieldpro.enterprise.takeoff.snap-to-geometry',
        async () => {
          await comparison.click();
          await expect(comparison).toBeChecked();
          await expect(viewer.getByText(/The device setting could not be saved/)).toBeVisible();
        },
      );
      await comparison.uncheck();
      await pickAt(150, 4, false);
      expect(Number(await coordY.inputValue())).toBeGreaterThan(692);
      await expect(viewer.locator('[data-snap-kind]')).toHaveCount(0);
      await calibration.getByRole('button', { name: 'Cancel calibration' }).click();
      await viewer.getByRole('button', { name: 'Close sheet' }).click();
      await openFirst.click();
      await expect(comparison).not.toBeChecked();
      await comparison.check();
      await viewer.getByRole('button', { name: 'Close sheet' }).click();
    });

    await page.getByRole('button', { name: 'Open sheet 2' }).click();
    await expect(viewer.getByLabel('View zoom')).toHaveText('125% of fit');

    await test.step('Capture and save a sheet calibration from two reference points', async () => {
      const calibration = viewer.getByRole('region', { name: 'Sheet scale calibration' });
      await calibration.getByRole('button', { name: 'Calibrate scale' }).click();
      await calibration.getByRole('button', { name: 'Pick reference point a' }).click();
      await expect(viewer.getByText('Select reference point a on the drawing.')).toBeVisible();
      const drawing = await canvas.boundingBox();
      if (!drawing) throw new Error('The rotated sheet is missing.');
      await canvas.click({ position: { x: 50, y: 90 } });
      const pointAX = calibration.getByLabel('Reference point A X (pt)', { exact: true });
      const pointAY = calibration.getByLabel('Reference point A Y (pt)', { exact: true });
      await expect(pointAX).not.toHaveValue('');
      expect(
        Math.abs(Number(await pointAX.inputValue()) - (90 / drawing.height) * 612),
      ).toBeLessThan(2);
      expect(
        Math.abs(Number(await pointAY.inputValue()) - (1 - 50 / drawing.width) * 792),
      ).toBeLessThan(2);
      await calibration.getByRole('button', { name: 'Pick reference point b' }).click();
      await canvas.click({ position: { x: 150, y: 90 } });
      const pointBX = calibration.getByLabel('Reference point B X (pt)', { exact: true });
      await expect(pointBX).not.toHaveValue('');

      await pointAX.fill('10');
      await pointAY.fill('15');
      await pointBX.fill('110');
      await calibration.getByLabel('Reference point B Y (pt)', { exact: true }).fill('15');
      await calibration.getByLabel('Known reference length').fill('10');
      await expect(
        calibration.getByText('Computed scale · 0.1 ft per drawing point'),
      ).toBeVisible();
      await calibration
        .getByRole('checkbox', { name: 'Verify against a second dimension' })
        .check();
      await calibration.getByLabel('Check point A X (pt)', { exact: true }).fill('10');
      await calibration.getByLabel('Check point A Y (pt)', { exact: true }).fill('15');
      await calibration.getByLabel('Check point B X (pt)', { exact: true }).fill('260');
      await calibration.getByLabel('Check point B Y (pt)', { exact: true }).fill('15');
      const knownCheck = calibration.getByLabel('Known check length (ft)', { exact: true });
      await knownCheck.fill('24');
      await expect(
        calibration.getByText(/Check the marked dimensions before using this scale/),
      ).toBeVisible();
      await knownCheck.fill('25');
      await expect(calibration.getByText(/Check dimension · 25 ft/)).toBeVisible();
      await calibration.getByRole('button', { name: 'Save calibration' }).click();
      await expect(calibration.getByText('Revision 1 · 0.1 ft per drawing point')).toBeVisible();

      await viewer.getByRole('button', { name: 'Close sheet' }).click();
      await page.getByRole('button', { name: 'Open sheet 2' }).click();
      await expect(
        viewer
          .getByRole('region', { name: 'Sheet scale calibration' })
          .getByText('Revision 1 · 0.1 ft per drawing point'),
      ).toBeVisible();
    });

    await test.step('Draw and save a calibrated polyline, then flag the earlier length after recalibration', async () => {
      const measures = viewer.getByRole('region', { name: 'Sheet length measurements' });
      await measures.getByRole('button', { name: 'Start length measurement' }).click();
      const constrain = measures.getByRole('checkbox', {
        name: 'Constrain segments to 45° increments',
      });
      await test.step('Keep orthogonal mode after reopening and constrain the captured segment', async () => {
        await expect(constrain).not.toBeChecked();
        await constrain.check();
        await viewer.getByRole('button', { name: 'Close sheet' }).click();
        await page.getByRole('button', { name: 'Open sheet 2' }).click();
        await measures.getByRole('button', { name: 'Start length measurement' }).click();
        await expect(constrain).toBeChecked();
        await canvas.click({ position: { x: 72, y: 99 } });
        await canvas.dblclick({ position: { x: 139, y: 149 } });
        const first = {
          x: Number(await measures.getByLabel('Vertex 1 X (pt)', { exact: true }).inputValue()),
          y: Number(await measures.getByLabel('Vertex 1 Y (pt)', { exact: true }).inputValue()),
        };
        const second = {
          x: Number(await measures.getByLabel('Vertex 2 X (pt)', { exact: true }).inputValue()),
          y: Number(await measures.getByLabel('Vertex 2 Y (pt)', { exact: true }).inputValue()),
        };
        expect(Math.abs(second.x - first.x)).toBeGreaterThan(0);
        expect(Math.abs(second.x - first.x)).toBeCloseTo(Math.abs(second.y - first.y), 5);
        await withRejectedPreferenceWrite(
          page,
          'fieldpro.enterprise.takeoff.constrain-direction',
          async () => {
            await constrain.click();
            await expect(constrain).toBeChecked();
            await expect(viewer.getByText(/The device setting could not be saved/)).toBeVisible();
          },
        );
        await constrain.uncheck();
      });
      await expect(measures.getByRole('button', { name: 'Continue drawing' })).toBeVisible();
      await expect(viewer.locator('.enterprise-takeoff-path circle')).toHaveCount(2);
      await measures.getByLabel('Vertex 1 X (pt)', { exact: true }).fill('80');
      await measures.getByLabel('Vertex 1 Y (pt)', { exact: true }).fill('80');
      await measures.getByLabel('Vertex 2 X (pt)', { exact: true }).fill('110');
      await measures.getByLabel('Vertex 2 Y (pt)', { exact: true }).fill('120');
      await expect(measures.getByText('Length · 5 ft')).toBeVisible();
      await expect(viewer.locator('.enterprise-takeoff-measurement-label')).toHaveText('5 ft');

      await measures.getByText('Add a measurement category', { exact: true }).click();
      await measures.getByLabel('Category name').fill('Steel beam');
      await measures.getByRole('button', { name: 'Add category', exact: true }).click();
      await expect(
        measures.getByRole('combobox', { name: /^Measurement category/ }),
      ).not.toHaveValue('');
      await measures.getByRole('button', { name: 'Save length measurement' }).click();
      await expect(measures.getByText('Steel beam · 5 ft')).toBeVisible();

      const calibration = viewer.getByRole('region', { name: 'Sheet scale calibration' });
      await calibration.getByRole('button', { name: 'Recalibrate sheet' }).click();
      await calibration.getByLabel('Known reference length').fill('20');
      await calibration.getByRole('button', { name: 'Save calibration' }).click();
      await expect(calibration.getByText('Revision 2 · 0.2 ft per drawing point')).toBeVisible();
      await expect(measures.getByText('Steel beam · 5 ft')).toBeVisible();
      await expect(
        measures.getByText('Review required · Saved with an earlier scale'),
      ).toBeVisible();
    });

    await test.step('Draw an area with a deduction and verify the net area and perimeters', async () => {
      const areas = viewer.getByRole('region', { name: 'Sheet area measurements' });
      await areas.getByRole('button', { name: 'Start area measurement' }).click();
      await canvas.click({ position: { x: 40, y: 70 } });
      await canvas.click({ position: { x: 120, y: 70 } });
      await canvas.click({ position: { x: 120, y: 145 } });
      await canvas.dblclick({ position: { x: 40, y: 145 } });
      await expect(areas.getByRole('button', { name: 'Add a deduction boundary' })).toBeVisible();

      async function setRing(name: string, vertices: number[][]) {
        for (const [index, vertex] of vertices.entries()) {
          await areas
            .getByLabel(name + ' vertex ' + (index + 1) + ' X (pt)', { exact: true })
            .fill(String(vertex[0]));
          await areas
            .getByLabel(name + ' vertex ' + (index + 1) + ' Y (pt)', { exact: true })
            .fill(String(vertex[1]));
        }
      }
      await setRing('Exterior', [
        [10, 20],
        [60, 20],
        [60, 80],
        [10, 80],
      ]);
      await areas.getByRole('button', { name: 'Add a deduction boundary' }).click();
      await canvas.click({ position: { x: 65, y: 91 } });
      await canvas.click({ position: { x: 91, y: 91 } });
      await canvas.click({ position: { x: 91, y: 111 } });
      await canvas.dblclick({ position: { x: 65, y: 111 } });
      await setRing('Deduction 1', [
        [20, 30],
        [30, 30],
        [30, 45],
        [20, 45],
      ]);

      const deduction = areas.getByLabel('Deduction 1 vertex 1 X (pt)', { exact: true });
      await deduction.fill('100');
      await expect(areas.getByRole('button', { name: 'Save area measurement' })).toBeDisabled();
      await deduction.fill('20');
      await expect(
        areas.getByText(
          /Net area · 114 sq ft.*Exterior perimeter · 44 ft.*Deduction perimeter · 10 ft/,
        ),
      ).toBeVisible();
      await expect(viewer.locator('.enterprise-takeoff-measurement-label')).toHaveText('114 sq ft');
      await expect(
        viewer.locator('.enterprise-takeoff-area path[fill-rule="evenodd"]'),
      ).toHaveAttribute('d', /Z.*Z/);
      await areas.getByRole('button', { name: 'Save area measurement' }).click();
      await expect(areas.getByText('114 sq ft · 44 ft exterior perimeter')).toBeVisible();
      await expect(areas.getByText('6 sq ft deducted')).toBeVisible();
      await viewer.getByRole('button', { name: 'Close sheet' }).click();
      await page.getByRole('button', { name: 'Open sheet 2' }).click();
      await expect(
        viewer
          .getByRole('region', { name: 'Sheet area measurements' })
          .getByText('114 sq ft · 44 ft exterior perimeter'),
      ).toBeVisible();
    });

    await test.step('Count symbols, warn on a nearby marker, undo, and remove exactly one saved marker', async () => {
      const counts = viewer.getByRole('region', { name: 'Sheet object counts' });
      await counts.getByRole('button', { name: 'Start object count' }).click();
      await counts
        .getByRole('combobox', { name: /^Count category/ })
        .selectOption({ label: 'Steel beam' });
      await counts.getByRole('combobox', { name: /^Marker symbol/ }).selectOption('triangle');
      await canvas.click({ position: { x: 75, y: 90 } });
      await expect(counts.getByText('Draft count · 1')).toBeVisible();
      await canvas.click({ position: { x: 77, y: 92 } });
      await expect(
        counts.getByRole('alert').filter({ hasText: 'A marker is already near this position.' }),
      ).toBeVisible();
      await counts.getByRole('button', { name: 'Skip nearby marker' }).click();
      await canvas.click({ position: { x: 147, y: 130 } });
      await expect(counts.getByText('Draft count · 2')).toBeVisible();
      await counts.getByRole('button', { name: 'Undo last marker' }).click();
      await expect(counts.getByText('Draft count · 1')).toBeVisible();
      await canvas.click({ position: { x: 147, y: 130 } });
      await counts.getByRole('button', { name: 'Save object count' }).click();
      await expect(counts.getByText('Steel beam · 2 objects')).toBeVisible();
      await expect(viewer.locator('.enterprise-takeoff-count g path')).toHaveCount(2);

      await counts.getByText('Marker history', { exact: true }).click();
      await counts.getByRole('button', { name: 'Remove marker 1', exact: true }).click();
      await expect(counts.getByText('Steel beam · 1 object')).toBeVisible();
      await expect(counts.getByText('Marker 1 · Removed')).toBeVisible();
      await expect(viewer.locator('.enterprise-takeoff-count g path')).toHaveCount(1);
    });

    await test.step('Persist label visibility and keep the original count markers and quantity', async () => {
      const labels = viewer.getByRole('checkbox', { name: 'Show measurement labels' });
      const annotation = viewer.locator('.enterprise-takeoff-measurement-label');
      const marker = viewer.locator('.enterprise-takeoff-count g');
      const counts = viewer.getByRole('region', { name: 'Sheet object counts' });
      await expect(labels).toBeChecked();
      await expect(annotation).toHaveText('1 object');
      const position = await marker.getAttribute('transform');
      await labels.uncheck();
      await expect(annotation).toHaveCount(0);
      await expect(marker).toHaveAttribute('transform', position ?? '');
      await expect(counts.getByText('Steel beam · 1 object')).toBeVisible();

      await viewer.getByRole('button', { name: 'Close sheet' }).click();
      await page.getByRole('button', { name: 'Open sheet 2' }).click();
      await expect(labels).not.toBeChecked();
      await counts.getByRole('button', { name: 'Show markers' }).click();
      await expect(marker).toHaveAttribute('transform', position ?? '');
      await expect(annotation).toHaveCount(0);
      await labels.check();
      await expect(annotation).toHaveText('1 object');

      await withRejectedPreferenceWrite(
        page,
        'fieldpro.enterprise.takeoff.show-measurement-labels',
        async () => {
          await labels.click();
          await expect(viewer.getByText(/The device setting could not be saved/)).toBeVisible();
          await expect(labels).toBeChecked();
          await expect(annotation).toHaveText('1 object');
          await expect(viewer.getByRole('region', { name: 'Takeoff markup export' })).toHaveCount(
            1,
          );
        },
      );
      await labels.uncheck();
      await expect(viewer.getByText(/The device setting could not be saved/)).toHaveCount(0);
      await expect(annotation).toHaveCount(0);
      await labels.check();
      await expect(annotation).toHaveText('1 object');
    });

    await test.step('Tag measurements by floor and room and show only the selected floor', async () => {
      const tags = viewer.getByRole('region', { name: 'Measurement conditions' });
      await tags.getByText('Add a project condition', { exact: true }).click();
      const add = tags.getByRole('button', { name: 'Add condition', exact: true });
      const name = tags.getByLabel('Condition name', { exact: true });
      const kind = tags.getByRole('combobox', { name: /^Condition type/ });
      await name.fill('North floor');
      await add.click();
      await expect(tags.getByText('Floor added · North floor')).toBeVisible();
      await name.fill('South floor');
      await add.click();
      await expect(tags.getByText('Floor added · South floor')).toBeVisible();

      await kind.selectOption('room');
      await name.fill('Lobby');
      await tags
        .getByRole('combobox', { name: /^Parent floor/ })
        .selectOption({ label: 'North floor' });
      await add.click();
      await expect(tags.getByText('Room added · Lobby')).toBeVisible();
      await kind.selectOption('material');
      await name.fill('Structural steel');
      await add.click();
      await expect(tags.getByText('Material added · Structural steel')).toBeVisible();

      await tags.getByRole('button', { name: 'Tag Length · 5 ft', exact: true }).click();
      await tags
        .getByRole('combobox', { name: /^Condition to apply/ })
        .selectOption({ label: 'Material · Structural steel' });
      await tags
        .getByRole('combobox', { name: /^Assignment floor/ })
        .selectOption({ label: 'North floor' });
      await tags
        .getByRole('combobox', { name: /^Assignment room/ })
        .selectOption({ label: 'Lobby' });
      await tags.getByRole('button', { name: 'Save condition assignment' }).click();
      await expect(tags.getByText('Structural steel · North floor · Lobby')).toBeVisible();

      await tags.getByRole('button', { name: 'Tag Area · 114 sq ft', exact: true }).click();
      await tags
        .getByRole('combobox', { name: /^Condition to apply/ })
        .selectOption({ label: 'Floor · South floor' });
      await tags.getByRole('button', { name: 'Save condition assignment' }).click();
      await expect(
        tags
          .getByRole('listitem')
          .filter({ hasText: 'Area · 114 sq ft' })
          .getByText('South floor', { exact: true }),
      ).toBeVisible();

      await expect(tags.getByText('Count · 1 object', { exact: true })).toBeVisible();
      const floors = tags.getByRole('combobox', { name: /^Filter measurements by floor/ });
      await floors.selectOption({ label: 'North floor' });
      await expect(tags.getByText('Length · 5 ft', { exact: true })).toBeVisible();
      await expect(tags.getByText('Area · 114 sq ft', { exact: true })).toHaveCount(0);
      await expect(tags.getByText('Count · 1 object', { exact: true })).toHaveCount(0);
      await floors.selectOption({ label: 'South floor' });
      await expect(tags.getByText('Area · 114 sq ft', { exact: true })).toBeVisible();
      await expect(tags.getByText('Length · 5 ft', { exact: true })).toHaveCount(0);
    });

    await test.step('Keep scale warnings visible and sign off the exact saved count', async () => {
      const tags = viewer.getByRole('region', { name: 'Measurement conditions' });
      const area = tags.getByRole('listitem').filter({ hasText: 'Area · 114 sq ft' });
      await area.locator('summary').click();
      await expect(area.getByText(/calibration check found an incorrect scale/i)).toBeVisible();
      await expect(area.getByRole('button', { name: 'Submit for review' })).toHaveCount(0);

      await tags.getByRole('combobox', { name: /^Filter measurements by floor/ }).selectOption('');
      const count = tags.getByRole('listitem').filter({ hasText: 'Count · 1 object' });
      await count.getByText('Review measurement', { exact: true }).click();
      await count
        .getByLabel('Reason for review')
        .fill('Read the one remaining symbol on the sheet.');
      await count.getByRole('button', { name: 'Submit for review' }).click();
      await expect(
        count.getByRole('list', { name: 'Review history' }).getByText('Ready for review'),
      ).toBeVisible();
      await count.getByLabel('Review decision').selectOption('approved');
      await count.getByLabel('Decision reason').fill('Confirmed the symbol count on drawings.');
      await count.getByRole('button', { name: 'Record decision' }).click();
      await expect(
        count.getByRole('list', { name: 'Review history' }).getByText('Approved', { exact: true }),
      ).toBeVisible();
      await count.getByText('Review measurement', { exact: true }).click();
      await count.getByText('Review measurement', { exact: true }).click();
      await expect(count.getByText('Confirmed the symbol count on drawings.')).toBeVisible();
    });

    await test.step('Preview and confirm a reviewed takeoff transfer without silently replacing a quantity', async () => {
      const draft = await create(root + '/estimates', {
        title: 'Reviewed canopy quantities',
        currency: 'USD',
        quantityPrecision: 3,
        clientRequestId: randomUUID(),
      });
      const estimate = root + '/estimates/' + draft.id;
      await create(
        estimate + '/lines',
        {
          description: 'Canopy fittings',
          unit: 'ea',
          quantity: '2',
          clientRequestId: randomUUID(),
        },
        1,
      );
      const count = viewer
        .getByRole('region', { name: 'Measurement conditions' })
        .getByRole('listitem')
        .filter({ hasText: 'Count · 1 object' });
      await count.getByText('Push to estimate', { exact: true }).click();
      const transfer = count.getByRole('region', { name: 'Transfer takeoff quantity' });
      await transfer.getByLabel('Target estimate revision').selectOption(draft.id);
      await transfer.getByRole('checkbox', { name: /Canopy fittings/ }).check();
      await transfer.getByRole('button', { name: 'Preview quantity transfer' }).click();
      await expect(transfer.getByText('Quantity to save · 1 each')).toBeVisible();
      await expect(
        transfer.getByRole('button', { name: 'Confirm quantity transfer' }),
      ).toBeDisabled();
      await transfer.getByRole('button', { name: 'Cancel preview' }).click();

      const before = await page.request.get(estimate);
      expect(before.status()).toBe(200);
      expect((await before.json()).lines[0]).toMatchObject({ quantity: '2', sourceReviewId: null });
      await transfer
        .getByLabel(/Reason to replace Canopy fittings/)
        .fill('Replace the allowance with the reviewed count.');
      await transfer.getByRole('button', { name: 'Preview quantity transfer' }).click();
      await expect(transfer.getByText('Before rounding · 1 each')).toBeVisible();
      await transfer.getByRole('button', { name: 'Confirm quantity transfer' }).click();
      await expect(transfer.getByText('Quantity transfer recorded')).toBeVisible();
      const after = await page.request.get(estimate);
      expect(after.status()).toBe(200);
      expect((await after.json()).lines[0]).toMatchObject({
        quantity: '1',
        sourceReviewId: expect.any(String),
      });
    });

    await test.step('Download a markup PDF of the approved count on the original sheet', async () => {
      const markup = viewer.getByRole('region', { name: 'Takeoff markup export' });
      const opener = markup.getByRole('button', { name: 'Export markup', exact: true });
      const form = markup.getByRole('form', { name: 'Export approved markup PDF' });
      const planPath = root + '/takeoff/plan-sets/' + earlierPlan.id;
      const plan = await page.request.get(planPath);
      expect(plan.status()).toBe(200);
      const originalSheet = (await plan.json()).sheets[1];
      const markupPath = planPath + '/sheets/' + originalSheet.id + '/markup-exports';
      await opener.click();
      await expect(markup.getByRole('heading', { name: 'Markup PDF' })).toBeFocused();
      await form.getByRole('button', { name: 'Close markup export' }).click();
      await expect(opener).toBeFocused();
      expect((await (await page.request.get(markupPath)).json()).items).toEqual([]);

      await opener.click();
      await form.getByRole('checkbox', { name: 'Lengths' }).uncheck();
      await form.getByRole('checkbox', { name: 'Net areas' }).uncheck();
      await expect(form.getByText('Counts · 1 each', { exact: true })).toBeVisible();
      await expect(form.getByText(/Revision Issue A/)).toBeVisible();
      await form.getByRole('button', { name: 'Create markup PDF' }).click();
      const link = markup.getByRole('link', { name: 'Download markup PDF', exact: true });
      await expect(link).toBeVisible({ timeout: 20_000 });
      const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
      expect(await download.failure()).toBeNull();
      expect(download.suggestedFilename()).toMatch(/^takeoff-markup-[\da-f-]+\.pdf$/);
      const exports = await page.request.get(markupPath);
      expect(exports.status()).toBe(200);
      expect((await exports.json()).items).toMatchObject([
        {
          filename: download.suggestedFilename(),
          sheetId: originalSheet.id,
          revisionId: earlierPlan.id,
          visibleLayers: ['count'],
          totals: [{ layer: 'count', quantity: '1', unit: 'each' }],
        },
      ]);
      await form.getByRole('button', { name: 'Close markup export' }).click();
      await opener.click();
      await markup.getByText('Saved markup exports').click();
      await expect(markup.getByRole('link', { name: download.suggestedFilename() })).toBeVisible();
      await form.getByRole('button', { name: 'Close markup export' }).click();
    });

    await test.step('Review alignment and compare drawing changes without changing approval', async () => {
      const laterPlan = await create(root + '/takeoff/plan-sets', {
        title: 'Canopy current drawings',
        revisionLabel: 'Issue B',
        versionIds: [laterVersion.id],
        clientRequestId: randomUUID(),
      });
      const openComparison = page.getByRole('button', { name: 'Compare revisions', exact: true });
      const comparison = page.getByRole('region', { name: 'Compare plan revisions' });
      async function selectDrawings() {
        await page.reload();
        await page.getByRole('combobox', { name: /^Commercial project/ }).selectOption(project.id);
        await openComparison.click();
        await comparison.getByLabel('Earlier plan set').selectOption(earlierPlan.id);
        await comparison.getByLabel('Current plan set').selectOption(laterPlan.id);
        await comparison
          .getByLabel('Earlier sheet')
          .selectOption({ label: 'Sheet 2 · Original canopy drawings · Vault version 1' });
        await comparison
          .getByLabel('Current sheet')
          .selectOption({ label: 'Sheet 1 · Original canopy drawings · Vault version 2' });
      }
      await selectDrawings();
      const preview = comparison.getByRole('button', { name: 'Preview drawing overlay' });
      await preview.click();
      await expect(
        comparison.getByRole('heading', { name: 'Review alignment before comparing' }),
      ).toBeVisible();
      await expect(comparison.getByText('The page size or orientation differs.')).toBeVisible();
      await expect(comparison.getByRole('img', { name: 'Compared plan drawings' })).toHaveCount(0);
      const acknowledgement = comparison.getByRole('checkbox', {
        name: /I reviewed the alignment/,
      });
      await acknowledgement.check();
      await comparison.getByLabel('Horizontal offset (pt)').fill('12');
      await expect(acknowledgement).not.toBeChecked();
      await acknowledgement.check();
      await preview.click();
      await expect(
        comparison.getByRole('heading', { name: 'Alignment reviewed', exact: true }),
      ).toBeVisible();
      const overlay = comparison.getByRole('region', { name: 'Drawing overlay' });
      await expect(overlay).toHaveAttribute('data-renderer', 'server', { timeout: 15_000 });
      await expect(overlay.getByRole('img', { name: 'Compared plan drawings' })).toBeVisible();
      await expect(
        overlay.getByText(/^[1-9]\d* added pixels · [1-9]\d* removed pixels$/),
      ).toBeVisible();
      await overlay.getByRole('button', { name: 'Current drawing' }).click();
      await expect(overlay.getByRole('button', { name: 'Current drawing' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await test.step('Save and reopen an anchored comparison note', async () => {
        const notes = overlay.getByRole('region', { name: 'Comparison review notes' });
        const noteBody = 'Verify the revised canopy edge against the site clearance.';
        const notePin = notes.getByRole('button', { name: 'Show comparison note 1' });
        const noteRow = notes.getByRole('listitem').filter({ hasText: noteBody });
        await notes.getByRole('button', { name: 'Add comparison note' }).click();
        await notes.getByLabel('Horizontal position (%)').fill('38');
        await notes.getByLabel('Vertical position (%)').fill('62');
        await notes.getByLabel('Review note').fill(noteBody);
        await notes.getByRole('button', { name: 'Save comparison note' }).click();
        await expect(notes.getByText('Comparison note saved')).toBeVisible();
        await notePin.click();
        await expect(noteRow).toBeFocused();

        await selectDrawings();
        await comparison.getByLabel('Horizontal offset (pt)').fill('12');
        await preview.click();
        await acknowledgement.check();
        await preview.click();
        await expect(overlay).toHaveAttribute('data-renderer', 'server', { timeout: 15_000 });
        await expect(noteRow).toBeVisible();
        await expect(notePin).toHaveAttribute('style', /left: 38%; top: 62%;/);
      });
      await comparison.getByRole('button', { name: 'Close comparison' }).click();
      await expect(openComparison).toBeFocused();

      await page.getByRole('button', { name: /^Canopy review drawings/ }).click();
      await page.getByRole('button', { name: 'Open sheet 2' }).click();
      const count = viewer
        .getByRole('region', { name: 'Measurement conditions' })
        .getByRole('listitem')
        .filter({ hasText: 'Count · 1 object' });
      await count.getByText('Review measurement', { exact: true }).click();
      await expect(
        count.getByRole('list', { name: 'Review history' }).getByText('Approved', { exact: true }),
      ).toBeVisible();
    });

    await test.step('Request and approve a new scale for a locked sheet', async () => {
      const calibration = viewer.getByRole('region', { name: 'Sheet scale calibration' });
      await expect(calibration.getByText('Revision 2 · 0.2 ft per drawing point')).toBeVisible();
      await calibration.getByText('Calibration lock and requests', { exact: true }).click();
      const settings = calibration.getByRole('form', { name: 'Calibration lock setting' });
      await settings.getByLabel('Calibration lock mode').selectOption('locked');
      await settings
        .getByLabel('Reason for the lock setting')
        .fill('Preserve the reviewed canopy reference.');
      await settings.getByRole('button', { name: 'Save lock setting' }).click();
      await expect(
        calibration.getByText('Calibration locked · Lead approval required'),
      ).toBeVisible();
      await expect(
        calibration
          .getByRole('list', { name: 'Calibration lock history' })
          .getByText('Always locked'),
      ).toBeVisible();

      await calibration.getByRole('button', { name: 'Recalibrate sheet' }).click();
      await calibration.getByLabel('Known reference length').fill('10');
      await calibration
        .getByLabel('Reason for the scale change')
        .fill('Use the confirmed 10-foot reference.');
      await calibration.getByRole('button', { name: 'Request calibration approval' }).click();
      await expect(
        calibration.getByText('Calibration change requested for lead approval.'),
      ).toBeVisible();
      const requests = calibration.getByRole('region', { name: 'Calibration change requests' });
      await expect(requests.getByText('Pending lead approval')).toBeVisible();
      await expect(requests.getByText('Revision 2 · 0.2 ft per drawing point')).toBeVisible();
      await expect(requests.getByText('Proposed scale · 0.1 ft per drawing point')).toBeVisible();
      const decision = requests.getByRole('form', { name: 'Decide calibration request' });
      await decision
        .getByLabel('Calibration decision reason')
        .fill('Confirmed the scale against the checked dimension.');
      await decision.getByRole('button', { name: 'Record calibration decision' }).click();
      await expect(requests.getByText('Approved', { exact: true })).toBeVisible();
      await expect(calibration.getByText('Revision 3 · 0.1 ft per drawing point')).toBeVisible();
    });

    await test.step('Save only a confirmed square from the company symbol beta', async () => {
      const settingPath = '/v1/enterprise/takeoff/symbol-detection';
      const initial = await page.request.get(settingPath);
      expect(initial.status()).toBe(200);
      const originalSetting = (await initial.json()).enabled;
      await page.getByText('Symbol detection beta', { exact: true }).click();
      const settings = page.getByRole('form', { name: 'Company symbol detection' });
      const toggle = settings.getByRole('checkbox', {
        name: 'Enable symbol suggestions for this company',
      });
      async function changeSetting(enabled: boolean) {
        await toggle.setChecked(enabled);
        await settings
          .getByLabel('Reason for the symbol detection setting')
          .fill('Verify the estimating team beta setting.');
        await settings.getByRole('button', { name: 'Save symbol detection setting' }).click();
        await expect(
          settings.getByText(enabled ? 'Symbol detection is on' : 'Symbol detection is off'),
        ).toBeVisible();
      }

      try {
        if (originalSetting) await changeSetting(false);
        await expect(settings.getByText('Symbol detection is off')).toBeVisible();
        await viewer.getByRole('button', { name: 'Close sheet' }).click();
        await page.getByRole('button', { name: 'Open sheet 1', exact: true }).click();
        const counts = viewer.getByRole('region', { name: 'Sheet object counts' });
        const planPath = root + '/takeoff/plan-sets/' + earlierPlan.id;
        const plan = await page.request.get(planPath);
        expect(plan.status()).toBe(200);
        const sheetPath = planPath + '/sheets/' + (await plan.json()).sheets[0].id;
        await counts.getByRole('button', { name: 'Start object count' }).click();
        await counts
          .getByRole('combobox', { name: /^Count category/ })
          .selectOption({ label: 'Steel beam' });
        await counts.getByRole('combobox', { name: /^Marker symbol/ }).selectOption('square');
        const find = counts.getByRole('button', { name: 'Find square symbols', exact: true });
        await expect(find).toHaveCount(0);
        await expect(counts.getByText('Draft count · 0')).toBeVisible();

        await changeSetting(true);
        await find.click();
        const suggestions = counts.getByRole('list', { name: 'Unverified square suggestions' });
        await expect(suggestions.getByRole('listitem')).toHaveCount(2);
        await expect(counts.getByText('Draft count · 0')).toBeVisible();
        const first = suggestions.getByRole('listitem').filter({ hasText: '406, 586 pt' });
        await first.getByRole('button', { name: 'Show on drawing' }).click();
        await expect(viewer.locator('.enterprise-takeoff-symbol-proposal')).toHaveText(
          'Unverified square',
        );
        await first.getByRole('button', { name: 'Confirm square' }).click();
        await suggestions.getByRole('button', { name: 'Dismiss square' }).click();
        await expect(counts.getByText('Draft count · 1')).toBeVisible();
        expect((await (await page.request.get(sheetPath + '/counts')).json()).items).toEqual([]);
        await counts.getByRole('button', { name: 'Save object count' }).click();
        await expect(counts.getByText('Steel beam · 1 object')).toBeVisible();
        const saved = await page.request.get(sheetPath + '/counts');
        expect(saved.status()).toBe(200);
        expect((await saved.json()).items).toMatchObject([
          { symbol: 'square', total: 1, markers: [{ point: { x: 406, y: 586 } }] },
        ]);

        const shapes = [
          { symbol: 'triangle', x: 600, y: 350 },
          { symbol: 'cross', x: 702, y: 208 },
          { symbol: 'circle', x: 800, y: 350 },
        ];
        for (const [index, { symbol, x, y }] of shapes.entries()) {
          await test.step(
            'Confirm and save one ' + symbol + ' from the private vector sheet',
            async () => {
              await counts.getByRole('button', { name: 'Start object count' }).click();
              await counts
                .getByRole('combobox', { name: /^Count category/ })
                .selectOption({ label: 'Steel beam' });
              await counts.getByRole('combobox', { name: /^Marker symbol/ }).selectOption(symbol);
              await counts.getByRole('button', { name: 'Find ' + symbol + ' symbols' }).click();
              const matches = counts.getByRole('list', {
                name: 'Unverified ' + symbol + ' suggestions',
              });
              await expect(matches.getByRole('listitem')).toHaveCount(1);
              await expect(matches).toContainText(x + ', ' + y + ' pt');
              await expect(counts.getByText('Draft count · 0')).toBeVisible();
              await matches.getByRole('button', { name: 'Show on drawing' }).click();
              const preview = viewer.locator('.enterprise-takeoff-symbol-proposal');
              await expect(preview).toHaveText('Unverified ' + symbol);
              await matches.getByRole('button', { name: 'Confirm ' + symbol }).click();
              await expect(preview).toHaveCount(0);
              await expect(counts.getByText('Draft count · 1')).toBeVisible();
              const beforeSave = await page.request.get(sheetPath + '/counts');
              expect(beforeSave.status()).toBe(200);
              expect((await beforeSave.json()).items).toHaveLength(index + 1);

              await counts.getByRole('button', { name: 'Save object count' }).click();
              await expect(
                counts.getByRole('button', { name: 'Start object count' }),
              ).toBeVisible();
              const afterSave = await page.request.get(sheetPath + '/counts');
              expect(afterSave.status()).toBe(200);
              const { items } = (await afterSave.json()) as {
                items: {
                  symbol: string;
                  total: number;
                  markers: { point: { x: number; y: number } }[];
                }[];
              };
              expect(items).toHaveLength(index + 2);
              const matching = items.find((item) => item.symbol === symbol);
              expect(matching?.total).toBe(1);
              expect(matching?.markers).toHaveLength(1);
              expect(matching?.markers[0]?.point.x).toBeCloseTo(x, 1);
              expect(matching?.markers[0]?.point.y).toBeCloseTo(y, 1);
            },
          );
        }
        await changeSetting(false);
        await expect(counts.getByText('Square markers · Revision 1')).toBeVisible();
      } finally {
        const current = await page.request.get(settingPath);
        if (current.ok()) {
          const record = await current.json();
          if (record.enabled !== originalSetting) {
            const restored = await page.request.put(settingPath, {
              headers: { ...headers, 'if-match': '"' + record.revision + '"' },
              data: {
                enabled: originalSetting,
                reason: 'Restore the original browser fixture setting.',
                clientRequestId: randomUUID(),
              },
            });
            expect(restored.status(), await restored.text()).toBe(200);
          }
        }
      }
    });

    await test.step('Open the project takeoff and reload the exact sheet workspace', async () => {
      const projectUrl = '/enterprise/projects/' + project.id + '/takeoff';
      await page.getByRole('link', { name: 'Open project takeoff' }).click();
      await page.waitForURL('**' + projectUrl);
      await expect(page.getByText(project.name, { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Import plan set' })).toBeVisible();
      await page.getByRole('button', { name: /^Canopy review drawings/ }).click();
      const deepLink = page.getByRole('link', { name: 'Open sheet 2 workspace' });
      const sheetUrl = await deepLink.getAttribute('href');
      if (!sheetUrl) throw new Error('The sheet workspace URL is missing.');
      await deepLink.click();
      await page.waitForURL('**' + sheetUrl);
      await expect(viewer.getByRole('img', { name: 'Rendered drawing for sheet 2' })).toBeVisible();
      await page.reload();
      await expect(viewer.getByRole('img', { name: 'Rendered drawing for sheet 2' })).toBeVisible();
      await page.goto(sheetUrl.replace(/[\da-f-]{36}/g, (id) => id.toUpperCase()));
      await expect(viewer.getByRole('img', { name: 'Rendered drawing for sheet 2' })).toBeVisible();
      await expect(
        viewer.getByText('Issue A · Original canopy drawings · Vault version 1'),
      ).toBeVisible();
      const count = viewer
        .getByRole('region', { name: 'Measurement conditions' })
        .getByRole('listitem')
        .filter({ hasText: 'Count · 1 object' });
      await count.getByText('Review measurement', { exact: true }).click();
      await expect(
        count.getByRole('list', { name: 'Review history' }).getByText('Approved', { exact: true }),
      ).toBeVisible();
      await viewer
        .getByRole('navigation', { name: 'Sheets in this PDF' })
        .getByRole('button', { name: 'Sheet 1' })
        .click();
      await expect(viewer.getByRole('img', { name: 'Rendered drawing for sheet 1' })).toBeVisible();
      await expect(page).not.toHaveURL(new RegExp(sheetUrl + '$'));
      await page.reload();
      await expect(viewer.getByRole('img', { name: 'Rendered drawing for sheet 1' })).toBeVisible();
      await viewer.getByRole('button', { name: 'Close sheet' }).click();
      await page.waitForURL('**' + projectUrl);

      await page.goto('/enterprise/takeoff/' + earlierPlan.id + '/sheets/' + randomUUID());
      await expect(page.getByRole('region', { name: 'Plan sheet' }).getByRole('alert')).toHaveText(
        'This plan sheet is unavailable.',
      );
      await expect(viewer).toHaveCount(0);
    });

    await test.step('Retry a scoped takeoff load without leaving its project route', async () => {
      const projectUrl = '/enterprise/projects/' + project.id + '/takeoff';
      await page.route(
        '**' + root + '/takeoff/plan-sets',
        (intercepted) =>
          intercepted.fulfill({
            status: 503,
            contentType: 'application/problem+json',
            json: {
              type: 'https://errors.fieldline.invalid/dependency-unavailable',
              title: 'Service temporarily unavailable',
              detail: 'Plan sets are temporarily unavailable.',
              code: 'dependency_unavailable',
              correlationId: 'takeoff-route-retry',
              status: 503,
              retryable: true,
            },
          }),
        { times: 1 },
      );
      await page.goto(projectUrl);
      await expect(page.getByText('Reference takeoff-route-retry')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Import plan set' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Retry loading plan sets' }).click();
      await expect(page.getByRole('button', { name: /^Canopy review drawings/ })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(projectUrl + '$'));

      await page.goto('/enterprise/projects/' + randomUUID() + '/takeoff');
      await expect(
        page.getByRole('alert').filter({ hasText: 'This project’s takeoff is unavailable.' }),
      ).toBeVisible();
      await expect(page.getByRole('button', { name: 'Import plan set' })).toHaveCount(0);
    });
  } finally {
    if (!wasEnabled) {
      await page.request.put('/v1/enterprise/status', { headers, data: { enabled: false } });
    }
  }
});

test('uploads a scanned PNG and opens the converted sheet in the takeoff viewer', async ({
  page,
  baseURL,
}) => {
  const imagePath = process.env.E2E_TAKEOFF_IMAGE_FIXTURE;
  test.skip(
    process.env.E2E_ENTERPRISE_DEV !== '1' || !imagePath,
    'Requires a seeded workspace and its isolated image scanner fixture.',
  );
  test.setTimeout(120_000);
  const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
  const headers = { origin };
  await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Ftakeoff');
  if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1') {
    await chooseDevIdentity(page, 'demo-roof-owner');
  }
  await page.waitForURL('**/enterprise/takeoff');
  await expect(page.getByRole('heading', { name: 'Digital Takeoff', exact: true })).toBeVisible({
    timeout: 15_000,
  });
  const status = await page.request.get('/v1/enterprise/status');
  expect(status.status()).toBe(200);
  const wasEnabled = (await status.json()).enabled === true;
  if (!wasEnabled) {
    const enabled = await page.request.put('/v1/enterprise/status', {
      headers,
      data: { enabled: true },
    });
    expect(enabled.status()).toBe(200);
  }
  try {
    const marker = randomUUID().slice(0, 8);
    const owner = await page.request.post('/v1/enterprise/projects', {
      headers,
      data: { name: 'Raster plan ' + marker },
    });
    expect(owner.status(), await owner.text()).toBe(201);
    const projectId = (await owner.json()).id;
    await page.goto('/enterprise/projects/' + projectId + '/takeoff');
    await page.getByRole('button', { name: 'Import plan set' }).click();
    await page.getByText('Add a plan image', { exact: true }).click();
    const upload = page.getByRole('form', { name: 'Upload a plan image' });
    await upload.getByLabel('Image title').fill('Scanned elevation ' + marker);
    await upload.getByLabel('PNG or JPEG plan image').setInputFiles(imagePath!);
    await upload.getByRole('button', { name: 'Queue image for scanning' }).click();
    const processing = page.getByRole('list', { name: 'Plan image processing' });
    await expect(processing.getByText('480 × 320 pixels', { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(processing.getByText(/Ready to select as a plan PDF/)).toBeVisible();
    await page.getByLabel('Plan set name').fill('Elevation scan set');
    await page.getByLabel('Revision label').fill('Scan A');
    await page.getByRole('checkbox', { name: new RegExp('Scanned elevation ' + marker) }).check();
    await page.getByRole('button', { name: 'Create plan set' }).click();
    await expect(page.getByRole('heading', { name: 'Elevation scan set' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText('480 × 320', { exact: true })).toBeVisible();
    await expect(page.getByText(/Scan passed/)).toBeVisible();
    await page.getByRole('button', { name: 'Open sheet 1', exact: true }).click();
    await expect(page.locator('canvas').first()).toBeVisible();
  } finally {
    if (!wasEnabled)
      await page.request.put('/v1/enterprise/status', { headers, data: { enabled: false } });
  }
});

const cadSamples = [
  {
    format: 'DXF',
    filename: 'cad-a.dxf',
    mimeType: 'application/dxf',
    unit: 'feet',
    dimensions: '1248 × 648',
    localizedDimensions: '1,248 × 648',
    fixture: () => Promise.resolve(Buffer.from(CAD_TAKEOFF_FIXTURE)),
    available: process.env.E2E_TAKEOFF_CAD_SCANNER === '1',
  },
  {
    format: 'DWG',
    filename: 'line-autocad-2000.dwg',
    mimeType: 'image/vnd.dwg',
    unit: 'inches',
    dimensions: '967 × 1248',
    localizedDimensions: '967 × 1,248',
    fixture: () => readFile(process.env.E2E_TAKEOFF_DWG_FIXTURE!),
    available: Boolean(process.env.E2E_TAKEOFF_DWG_FIXTURE),
  },
];

for (const cad of cadSamples) {
  test(
    'uploads a scanned ' + cad.format + ' and opens the generated vector plan sheet',
    async ({ page, baseURL }) => {
      test.skip(
        process.env.E2E_ENTERPRISE_DEV !== '1' || !cad.available,
        'Requires a seeded workspace and its isolated CAD scanner fixture.',
      );
      test.setTimeout(120_000);
      const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
      const headers = { origin };
      await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Ftakeoff');
      if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1') {
        await chooseDevIdentity(page, 'demo-roof-owner');
      }
      await page.waitForURL('**/enterprise/takeoff');
      await expect(
        page.getByRole('heading', { name: 'Digital Takeoff', exact: true }),
      ).toBeVisible();
      const status = await page.request.get('/v1/enterprise/status');
      expect(status.status()).toBe(200);
      const wasEnabled = (await status.json()).enabled === true;
      if (!wasEnabled) {
        const enabled = await page.request.put('/v1/enterprise/status', {
          headers,
          data: { enabled: true },
        });
        expect(enabled.status()).toBe(200);
      }
      try {
        const marker = randomUUID().slice(0, 8);
        const created = await page.request.post('/v1/enterprise/projects', {
          headers,
          data: { name: 'CAD plan ' + marker },
        });
        expect(created.status(), await created.text()).toBe(201);
        const { id } = await created.json();
        await page.goto('/enterprise/projects/' + id + '/takeoff');
        await page.getByRole('button', { name: 'Import plan set' }).click();
        await page.getByText('Add a CAD plan', { exact: true }).click();
        const form = page.getByRole('form', { name: 'Upload a CAD plan' });
        await form.getByLabel('CAD plan title').fill('Scanned CAD ' + marker);
        await form.getByLabel('DXF or DWG CAD plan').setInputFiles({
          name: cad.filename,
          mimeType: cad.mimeType,
          buffer: await cad.fixture(),
        });
        await form.getByRole('button', { name: 'Queue CAD plan for scanning' }).click();
        const state = page.getByRole('list', { name: 'CAD plan processing' });
        await expect(
          state.getByText(cad.dimensions + ' pt · Drawing units: ' + cad.unit, { exact: true }),
        ).toBeVisible({ timeout: 30_000 });
        await expect(state.getByText(/Ready to select as a plan PDF/)).toBeVisible();
        await page.getByLabel('Plan set name').fill('Measured CAD plan');
        await page.getByLabel('Revision label').fill('CAD A');
        await page.getByRole('checkbox', { name: new RegExp('Scanned CAD ' + marker) }).check();
        await page.getByRole('button', { name: 'Create plan set' }).click();
        await expect(page.getByRole('heading', { name: 'Measured CAD plan' })).toBeVisible({
          timeout: 20_000,
        });
        await expect(
          page.getByRole('cell', { name: cad.localizedDimensions, exact: true }),
        ).toBeVisible();
        await page.getByRole('button', { name: 'Open sheet 1', exact: true }).click();
        await expect(page.locator('canvas').first()).toBeVisible();
      } finally {
        if (!wasEnabled)
          await page.request.put('/v1/enterprise/status', { headers, data: { enabled: false } });
      }
    },
  );
}

for (const autoPrepare of [false, true]) {
  const testTitle = autoPrepare
    ? 'queues exact high-resolution tiles while importing the earlier plan revision'
    : 'prepares private high-resolution tiles for the selected earlier revision';
  test(testTitle, async ({ page, baseURL }) => {
    test.skip(
      process.env.E2E_ENTERPRISE_DEV !== '1' || process.env.E2E_TAKEOFF_TILES_SCANNER !== '1',
      'Requires the seeded workspace, isolated PDF scanner, and tile worker.',
    );
    test.setTimeout(180_000);
    const origin = new URL(baseURL ?? 'http://localhost:3000').origin;
    const pdf = (width: number, height: number) =>
      Buffer.from(
        pdfFromPages([{ width, height, content: '0 0 0 rg 0 200 1000 100 re f' }]),
      ).toString('base64');
    async function api(
      method: string,
      path: string,
      status: number,
      data?: object,
      revision?: number,
    ) {
      const response = await page.request.fetch('/v1/enterprise' + path, {
        method,
        data,
        headers: { origin, ...(revision === undefined ? {} : { 'if-match': String(revision) }) },
      });
      expect(response.status(), await response.text()).toBe(status);
      return response.json();
    }
    await page.goto('/v1/auth/login/dev?returnTo=%2Fenterprise%2Ftakeoff', {
      waitUntil: 'domcontentloaded',
    });
    if (process.env.FIELDPRO_E2E_EVIDENCE_ACTORS === '1')
      await chooseDevIdentity(page, 'demo-roof-owner');
    await page.waitForURL('**/enterprise/takeoff');
    if (!(await api('GET', '/status', 200)).enabled)
      await api('PUT', '/status', 200, { enabled: true });
    const project = await api('POST', '/projects', 201, {
      name: 'Tile proof ' + randomUUID().slice(0, 8),
    });
    const root = '/projects/' + project.id;
    const first = await api('POST', root + '/documents', 201, {
      title: 'Retail wing drawings',
      category: 'plans',
      filename: 'retail-wing-a.pdf',
      contentBase64: pdf(1200, 600),
      clientRequestId: randomUUID(),
    });
    expect(first.scanStatus).toBe('clean');
    if (autoPrepare) {
      await page.goto('/enterprise/projects/' + project.id + '/takeoff', {
        waitUntil: 'domcontentloaded',
      });
      await page.getByRole('button', { name: 'Import plan set' }).click();
      await page.getByLabel('Plan set name').fill('Retail wing release A');
      await page.getByLabel('Revision label').fill('Release A');
      await page.getByRole('checkbox', { name: /Retail wing drawings/ }).check();
      await expect(
        page.getByRole('checkbox', { name: 'Prepare high-resolution tiles for scanned sheets' }),
      ).toBeChecked();
      await page.getByRole('button', { name: 'Create plan set' }).click();
      await expect(page.getByRole('heading', { name: 'Retail wing release A' })).toBeVisible({
        timeout: 20_000,
      });
    } else {
      await api('POST', root + '/takeoff/plan-sets', 201, {
        title: 'Retail wing release A',
        revisionLabel: 'Release A',
        prepareTiles: false,
        versionIds: [first.id],
        clientRequestId: randomUUID(),
      });
    }
    await api(
      'POST',
      root + '/documents/' + first.documentSetId + '/versions',
      201,
      {
        filename: 'retail-wing-b.pdf',
        revisionNote: 'New vault revision with different dimensions.',
        contentBase64: pdf(900, 900),
        clientRequestId: randomUUID(),
      },
      1,
    );

    await page.goto('/enterprise/takeoff', { waitUntil: 'domcontentloaded' });
    await page.getByRole('combobox', { name: /^Commercial project/ }).selectOption(project.id);
    await page.getByRole('button', { name: /^Retail wing release A/ }).click();
    await page.getByRole('button', { name: 'Open sheet 1' }).click();
    const viewer = page.getByRole('region', { name: 'Plan sheet viewer' });
    await expect(
      viewer.getByText('Release A · Retail wing drawings · Vault version 1'),
    ).toBeVisible();
    await viewer.getByText('High-resolution tiles', { exact: true }).click();
    if (!autoPrepare)
      await viewer.getByRole('button', { name: 'Prepare high-resolution tiles' }).click();
    await expect(
      viewer.getByText('High-resolution tiles ready for this sheet revision.'),
    ).toBeVisible({
      timeout: 45_000,
    });
    const tile = viewer.locator('[data-takeoff-tile-level] img').first();
    await expect
      .poll(() => tile.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(512);
    const source = await tile.getAttribute('src');
    expect(source).toContain('sourceVersionId=' + first.id);
    const response = await page.request.get(source!);
    expect(response.ok()).toBe(true);
    expect(response.headers()['content-type']).toBe('image/png');
    expect(response.headers()['cache-control']).toBe('private, no-store');
    await viewer.getByRole('button', { name: 'Zoom in' }).click();
    await expect(viewer.getByLabel('View zoom')).toHaveText('125% of fit');
    await viewer.getByRole('button', { name: 'Rotate clockwise' }).click();
    await expect
      .poll(() => tile.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(512);
    await expect(viewer.locator('[data-takeoff-tile-level]')).toHaveCSS(
      'transform',
      /^matrix\(0, 1, -1, 0,/,
    );
  });
}
