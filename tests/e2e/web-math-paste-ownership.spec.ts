import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { selectDocumentText } from './helpers/math-text';

async function command(page: Page, name: string) {
  await page.locator('.doc-title-row').click();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByLabel('Search commands and notes').fill(name);
  await palette
    .getByRole('button', { name: new RegExp('^' + name) })
    .first()
    .click();
}
async function exported(page: Page) {
  const download = page.waitForEvent('download');
  await command(page, 'Export current source');
  return readFileSync((await (await download).path())!).toString('utf8');
}
const cases = [
  {
    name: 'valid inline suffix',
    prefix: '$',
    suffix: 'x$',
    raw: '$x$',
    invalid: false,
  },
  {
    name: 'invalid inline suffix',
    prefix: '$',
    suffix: String.raw`\forr$`,
    raw: String.raw`$\forr$`,
    invalid: true,
  },
  {
    name: 'display suffix',
    prefix: '$$',
    suffix: 'x$$',
    raw: '$$x$$',
    invalid: false,
  },
  {
    name: 'complete inline pair',
    prefix: '',
    suffix: '$x$',
    raw: '$x$',
    invalid: false,
  },
];
for (const extension of ['md', 'mdx']) {
  for (const sample of cases) {
    test(`${extension} plain paste promotes ${sample.name} with exact atomic history`, async ({
      page,
    }) => {
      const original =
        '\uFEFF# Paste ownership\r\n\r\nHere.\r\n\r\nKeep \\$foreign literal.\r\n';
      await page.goto('/');
      await page
        .context()
        .grantPermissions(['clipboard-read', 'clipboard-write'], {
          origin: new URL(page.url()).origin,
        });
      await page.getByLabel('Import note files').setInputFiles({
        name: 'Paste ownership.' + extension,
        mimeType: 'text/plain',
        buffer: Buffer.from(original),
      });
      await command(page, 'Preview document');
      const view = page.getByRole('textbox', { name: 'Editable document' });
      await selectDocumentText(view.getByText('Here.', { exact: true }), 5, 5);
      if (sample.prefix) await page.keyboard.type(sample.prefix);
      const literal = original.replace(
        'Here.',
        () => 'Here.' + sample.prefix.replaceAll('$', '\\$'),
      );
      expect(await exported(page)).toBe(literal);
      const visible = 'Here.' + sample.prefix;
      await selectDocumentText(
        view.getByText(visible, { exact: true }),
        visible.length,
        visible.length,
      );
      await page.evaluate(
        (value) => navigator.clipboard.writeText(value),
        sample.suffix,
      );
      await page.keyboard.press('Control+v');
      await view.getByRole('heading', { name: 'Paste ownership' }).click();
      const expected = original.replace('Here.', () => 'Here.' + sample.raw);
      expect(await exported(page)).toBe(expected);
      if (sample.invalid) {
        const raw = view.locator(
          '.rendered-math-invalid .rendered-math-source',
        );
        await expect(raw).toHaveText(sample.raw);
        await expect(raw).toHaveCSS('color', 'rgb(199, 67, 67)');
      } else {
        await expect(view.locator('.katex')).toHaveCount(1);
      }
      await expect(page.getByRole('alert')).toHaveCount(0);
      await view.getByRole('heading', { name: 'Paste ownership' }).click();
      await page.keyboard.press('Control+z');
      expect(await exported(page)).toBe(literal);
      await expect(view.getByText(visible, { exact: true })).toBeVisible();
      await view.getByRole('heading', { name: 'Paste ownership' }).click();
      await page.keyboard.press('Control+Shift+z');
      expect(await exported(page)).toBe(expected);
      await expect(page.getByRole('alert')).toHaveCount(0);
    });
  }
}
