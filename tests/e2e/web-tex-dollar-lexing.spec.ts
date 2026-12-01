import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openMath, selectDocumentText } from './helpers/math-text';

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
async function open(page: Page, source: string, extension: string) {
  await page.goto('/');
  await page.getByLabel('Import note files').setInputFiles({
    name: 'TeX dollar.' + extension,
    mimeType: 'text/plain',
    buffer: Buffer.from(source),
  });
  await command(page, 'Preview document');
  return page.getByRole('textbox', { name: 'Editable document' });
}
async function exported(page: Page) {
  const download = page.waitForEvent('download');
  await command(page, 'Export current source');
  return readFileSync((await (await download).path())!).toString('utf8');
}

for (const extension of ['md', 'mdx']) {
  test(`${extension} preserves escaped inner TeX dollars through inline demotion and repair`, async ({
    page,
  }) => {
    const raw = String.raw`$a\$b$`;
    const original =
      '\uFEFF# TeX dollar\r\n\r\n' +
      raw +
      '\r\n\r\nKeep \\$foreign literal.\r\n';
    const editor = await open(page, original, extension);
    await editor.getByRole('heading', { name: 'TeX dollar' }).click();
    await expect(editor.locator('.katex')).toHaveCount(1);
    const math = await openMath(page, raw);
    await selectDocumentText(math, raw.length, raw.length);
    await page.keyboard.press('Backspace');
    await expect(
      editor.locator('.rendered-math-host,.rendered-math-invalid,.katex'),
    ).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    const literal = editor.locator('p').filter({ hasText: String.raw`$a\$b` });
    await expect(literal).toHaveText(String.raw`$a\$b`);
    const length = (await literal.textContent())!.length;
    await selectDocumentText(literal, length, length);
    await page.keyboard.insertText('$');
    await editor.getByRole('heading', { name: 'TeX dollar' }).click();
    await expect(editor.locator('.katex')).toHaveCount(1);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await exported(page)).toBe(original);
  });

  test(`${extension} keeps a closed invalid TeX command and both delimiters uniformly red without a notice`, async ({
    page,
  }) => {
    const raw = String.raw`$\forr{\$}$`;
    const source = '# Red source\n\n' + raw + ' and $y$.\n\nContinue.\n';
    const editor = await open(page, source, extension);
    const invalid = editor.locator(
      '.rendered-math-invalid .rendered-math-source',
    );
    await expect(invalid).toHaveText(raw);
    await expect(invalid).toBeVisible();
    const colours = await invalid.evaluate((element) =>
      [element, ...element.querySelectorAll('*')].map(
        (e) => getComputedStyle(e).color,
      ),
    );
    expect(new Set(colours).size).toBe(1);
    const rgb = colours[0]!.match(/[\d.]+/g)!.map(Number);
    expect(rgb[0]).toBeGreaterThan(rgb[1]! + 20);
    expect(rgb[0]).toBeGreaterThan(rgb[2]! + 20);
    await editor.getByText('Continue.', { exact: true }).click();
    await page.keyboard.press('End');
    await page.keyboard.insertText(' Still editable.');
    await expect(editor).toContainText('Continue. Still editable.');
    await expect(invalid).toHaveText(raw);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await exported(page)).toBe(
      source.replace('Continue.', 'Continue. Still editable.'),
    );
  });
}
