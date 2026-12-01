import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { selectDocumentText } from './helpers/math-text';

test('a first dollar entered by composition remains escaped until normal typing completes its owned pair', async ({
  page,
}) => {
  const original = '\uFEFF# First composed dollar\r\n\r\nHere.\r\n';
  await page.goto('/');
  await page.getByLabel('Import note files').setInputFiles({
    name: 'Composed dollar.mdx',
    mimeType: 'text/plain',
    buffer: Buffer.from(original),
  });
  await page.locator('.doc-title-row').click();
  await page.keyboard.press('Control+k');
  let palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette
    .getByLabel('Search commands and notes')
    .fill('Preview document');
  await palette.getByRole('button', { name: /^Preview document/ }).click();
  const editor = page.getByRole('textbox', { name: 'Editable document' });
  const paragraph = editor.getByText('Here.', { exact: true });
  await selectDocumentText(paragraph, 5, 5);
  await paragraph.evaluate(async (element) => {
    const dom = element.closest('.ProseMirror')!;
    dom.dispatchEvent(
      new CompositionEvent('compositionstart', { bubbles: true }),
    );
    const text = element.firstChild!;
    if (text.nodeType !== Node.TEXT_NODE || text.textContent !== 'Here.')
      throw Error('Expected the original ordinary text node.');
    text.textContent = 'Here.$';
    const range = document.createRange();
    range.setStart(text, 6);
    range.collapse(true);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    dom.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertCompositionText',
        data: '$',
        isComposing: true,
      }),
    );
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    if (!element.isConnected)
      throw Error('Composition detached its owning ordinary paragraph.');
    dom.dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true, data: '$' }),
    );
  });
  await expect(editor.getByText('Here.$', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const literal = editor.getByText('Here.$', { exact: true });
  await selectDocumentText(literal, 6, 6);
  await page.keyboard.type('x$');
  await editor.getByRole('heading', { name: 'First composed dollar' }).click();
  await expect(editor.locator('.katex')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.locator('.doc-title-row').click();
  await page.keyboard.press('Control+k');
  palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette
    .getByLabel('Search commands and notes')
    .fill('Export current source');
  const download = page.waitForEvent('download');
  await palette.getByRole('button', { name: /^Export current source/ }).click();
  expect(readFileSync((await (await download).path())!).toString('utf8')).toBe(
    original.replace('Here.', 'Here.$x$'),
  );
});

test('undoing a dollar composition inside existing mathematics keeps preceding ordinary typing', async ({
  page,
}) => {
  const original = '\uFEFF# Composition history\r\n\r\n$x$\r\n';
  await page.goto('/');
  await page.getByLabel('Import note files').setInputFiles({
    name: 'Composition history.mdx',
    mimeType: 'text/plain',
    buffer: Buffer.from(original),
  });
  const command = async (name: string) => {
    await page.locator('.doc-title-row').click();
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: 'Command palette' });
    await palette.getByLabel('Search commands and notes').fill(name);
    await palette
      .getByRole('button', { name: new RegExp('^' + name) })
      .first()
      .click();
  };
  await command('Preview document');
  const editor = page.getByRole('textbox', { name: 'Editable document' });
  await editor.locator('.rendered-math-render .katex-html').click();
  const math = editor.locator('.rendered-math-source');
  await selectDocumentText(math, 2, 2);
  await page.keyboard.insertText('a');
  await expect(math).toHaveText('$xa$');
  await selectDocumentText(math, 3, 3);
  await math.evaluate(async (element) => {
    const dom = element.closest('.ProseMirror')!;
    dom.dispatchEvent(
      new CompositionEvent('compositionstart', { bubbles: true }),
    );
    const text = element.firstChild!;
    if (text.nodeType !== Node.TEXT_NODE || text.textContent !== '$xa$')
      throw Error('Expected the just-edited owning equation.');
    text.textContent = '$xa$$';
    const range = document.createRange();
    range.setStart(text, 4);
    range.collapse(true);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    dom.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertCompositionText',
        data: '$',
        isComposing: true,
      }),
    );
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    if (!element.isConnected)
      throw Error('Composition detached its owning math source.');
    dom.dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true, data: '$' }),
    );
  });
  await expect(editor.getByText('$xa$$', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await editor.focus();
  await page.keyboard.press('Control+z');
  const download = page.waitForEvent('download');
  await command('Export current source');
  expect(readFileSync((await (await download).path())!).toString('utf8')).toBe(
    original.replace('$x$', '$xa$'),
  );
  await expect(page.getByRole('alert')).toHaveCount(0);
});
