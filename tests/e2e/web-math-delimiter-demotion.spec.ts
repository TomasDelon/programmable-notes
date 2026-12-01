import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { openMath, selectDocumentText } from './helpers/math-text';

async function command(page: Page, name: string) {
  await page.locator('.doc-title-row').click();
  await page.keyboard.press('Control+k');
  const dialog = page.getByRole('dialog', { name: 'Command palette' });
  await dialog.getByLabel('Search commands and notes').fill(name);
  await dialog
    .getByRole('button', { name: new RegExp('^' + name) })
    .first()
    .click();
}
async function exported(page: Page) {
  const download = page.waitForEvent('download');
  await command(page, 'Export current source');
  return readFileSync((await (await download).path())!).toString('utf8');
}
async function open(page: Page, source: string, extension: string) {
  await page.goto('/');
  await page.getByLabel('Import note files').setInputFiles({
    name: 'Delimiter.' + extension,
    mimeType: 'text/plain',
    buffer: Buffer.from(source),
  });
  await command(page, 'Preview document');
  return page.getByRole('textbox', { name: 'Editable document' });
}

for (const extension of ['md', 'mdx']) {
  for (const kind of ['closing', 'opening', 'display'] as const) {
    test(`${extension} re-escapes a broken ${kind} formula and repairs it with exact history`, async ({
      page,
    }) => {
      const raw =
        kind === 'display'
          ? '$$x$$'
          : kind === 'opening'
            ? String.raw`$\frac{a}{b}$`
            : '$x^2$';
      const prefix = '\uFEFF# Delimiters\r\n\r\n';
      const suffix = '\r\n\r\nKeep \\$price and `$code$` untouched.\n';
      const original = prefix + raw + suffix;
      const editor = await open(page, original, extension);
      const math = await openMath(page, raw);
      const removing = kind === 'opening' ? 0 : raw.length;
      await selectDocumentText(math, removing, removing);
      await page.keyboard.press(kind === 'opening' ? 'Delete' : 'Backspace');
      const visible = kind === 'opening' ? raw.slice(1) : raw.slice(0, -1);
      const literal = editor.locator('p').filter({ hasText: visible });
      await expect(literal).toHaveText(visible);
      await expect(
        editor.locator('.rendered-math-host,.rendered-math-invalid,.katex'),
      ).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
      const demoted = await exported(page);
      expect(demoted.startsWith(prefix)).toBe(true);
      expect(demoted.endsWith(suffix)).toBe(true);
      if (kind === 'closing') expect(demoted).toBe(prefix + '\\$x^2' + suffix);
      if (kind === 'display')
        expect(demoted).toBe(prefix + '\\$\\$x\\$' + suffix);
      if (kind === 'opening')
        expect(
          demoted.slice(prefix.length, -suffix.length).endsWith('\\$'),
        ).toBe(true);
      await editor.focus();
      await page.keyboard.press('Control+z');
      expect(await exported(page)).toBe(original);
      await editor.focus();
      await page.keyboard.press('Control+Shift+z');
      expect(await exported(page)).toBe(demoted);
      const offset = kind === 'opening' ? 0 : visible.length;
      await selectDocumentText(literal, offset, offset);
      await page.keyboard.insertText('$');
      await editor.getByRole('heading', { name: 'Delimiters' }).click();
      await expect(editor.locator('.katex')).toHaveCount(1);
      await expect(page.getByRole('alert')).toHaveCount(0);
      expect(await exported(page)).toBe(original);
    });
  }
  for (const replacement of ['', ' ']) {
    test(`${extension} keeps ${replacement ? 'whitespace-only' : 'empty'} dollars literal and reforms math with ordinary inner typing`, async ({
      page,
    }) => {
      const prefix = '\uFEFF# Refill\r\n\r\n';
      const suffix = '\r\n\r\nTail.\r\n';
      const original = prefix + '$x$' + suffix;
      const editor = await open(page, original, extension);
      const math = await openMath(page, '$x$');
      await selectDocumentText(math, 1, 2);
      if (replacement) await page.keyboard.insertText(replacement);
      else await page.keyboard.press('Backspace');
      const literal = editor
        .locator('p')
        .filter({ hasText: '$' + replacement + '$' });
      await expect(literal).toHaveText('$' + replacement + '$');
      await expect(
        editor.locator('.rendered-math-host,.rendered-math-invalid,.katex'),
      ).toHaveCount(0);
      await expect(page.getByRole('alert')).toHaveCount(0);
      expect(await exported(page)).toBe(
        prefix + '\\$' + replacement + '\\$' + suffix,
      );
      await selectDocumentText(literal, 1, 1 + replacement.length);
      await page.keyboard.insertText('y');
      await editor.getByRole('heading', { name: 'Refill' }).click();
      await expect(editor.locator('.katex')).toHaveCount(1);
      await expect(page.getByRole('alert')).toHaveCount(0);
      expect(await exported(page)).toBe(prefix + '$y$' + suffix);
    });
  }
}

for (const extension of ['md', 'mdx']) {
  test(`${extension} preserves an inner TeX dollar when repairing a demoted display formula`, async ({
    page,
  }) => {
    const prefix = '\uFEFF# Inner dollar\r\n\r\n';
    const raw = '$$\r\n' + String.raw`\text{cost \$5}` + '\r\n$$';
    const suffix = '\r\n\r\nKeep \\$foreign literal.\r\n';
    const original = prefix + raw + suffix;
    const editor = await open(page, original, extension);
    const math = await openMath(page, raw.replace(/\r\n/g, '\n'));
    const initial = (await math.textContent())!;
    await selectDocumentText(math, initial.length, initial.length);
    await page.keyboard.press('Backspace');
    await expect(
      editor.locator('.rendered-math-host,.rendered-math-invalid,.katex'),
    ).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    const literal = editor.locator('p').filter({ hasText: 'cost' });
    await expect(literal).toContainText(String.raw`\text{cost \$5}`);
    const length = (await literal.textContent())!.length;
    await selectDocumentText(literal, length, length);
    await page.keyboard.insertText('$');
    await editor.getByRole('heading', { name: 'Inner dollar' }).click();
    await expect(editor.locator('.katex')).toHaveCount(1);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await exported(page)).toBe(original);
  });

  test(`${extension} escapes every dollar when an extra typed dollar breaks a complete formula`, async ({
    page,
  }) => {
    const prefix = '\uFEFF# Extra dollar\r\n\r\n';
    const suffix = '\r\n\r\nTail.\r\n';
    const editor = await open(page, prefix + '$x$' + suffix, extension);
    const math = await openMath(page, '$x$');
    await selectDocumentText(math, 1, 1);
    await page.keyboard.insertText('$');
    await expect(editor.locator('p').filter({ hasText: '$$x$' })).toHaveText(
      '$$x$',
    );
    await expect(
      editor.locator('.rendered-math-host,.rendered-math-invalid,.katex'),
    ).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await exported(page)).toBe(prefix + '\\$\\$x\\$' + suffix);
  });
}

test('composing ordinary content inside an owned empty pair restores math without publishing provisional text', async ({
  page,
}) => {
  const prefix = '\uFEFF# Composed refill\r\n\r\n';
  const suffix = '\r\n\r\nTail.\r\n';
  const editor = await open(page, prefix + '$x$' + suffix, 'mdx');
  const math = await openMath(page, '$x$');
  await selectDocumentText(math, 1, 2);
  await page.keyboard.press('Backspace');
  const literal = editor.locator('p').filter({ hasText: '$$' });
  await expect(literal).toHaveText('$$');
  await selectDocumentText(literal, 1, 1);
  await literal.evaluate(async (paragraph) => {
    const dom = paragraph.closest('.ProseMirror')!;
    dom.dispatchEvent(
      new CompositionEvent('compositionstart', { bubbles: true }),
    );
    const text = paragraph.firstChild!;
    if (text.nodeType !== Node.TEXT_NODE || text.textContent !== '$$')
      throw Error('Expected the literal pair in one ordinary text node.');
    text.textContent = '$y$';
    const range = document.createRange();
    range.setStart(text, 2);
    range.collapse(true);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    dom.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        inputType: 'insertCompositionText',
        data: 'y',
        isComposing: true,
      }),
    );
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    if (!paragraph.isConnected)
      throw Error('Composition detached its owning paragraph.');
    dom.dispatchEvent(
      new CompositionEvent('compositionend', { bubbles: true, data: 'y' }),
    );
  });
  await editor.getByRole('heading', { name: 'Composed refill' }).click();
  await expect(editor.locator('.katex')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(await exported(page)).toBe(prefix + '$y$' + suffix);
});

for (const extension of ['md', 'mdx']) {
  test(`${extension} keeps adjacent formula context intact when a local pair cannot promote in the full document`, async ({
    page,
  }) => {
    const prefix = '\uFEFF# Adjacent formulas\r\n\r\n';
    const suffix = '\r\n\r\nTail.\r\n';
    const editor = await open(page, prefix + 'pre $a$TAIL' + suffix, extension);
    await openMath(page, '$a$');
    const paragraph = editor.locator('p').filter({ hasText: /TAIL/ });
    await paragraph.evaluate((element) => {
      const candidates = Array.from(element.childNodes).filter(
        (node) =>
          node.nodeType === Node.TEXT_NODE && node.textContent === 'TAIL',
      );
      if (candidates.length !== 1)
        throw Error(
          'Expected the exact trailing prose text in the equation paragraph.',
        );
      (element.closest('.ProseMirror') as HTMLElement).focus();
      const range = document.createRange();
      range.setStart(candidates[0]!, 0);
      range.collapse(true);
      const selection = window.getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
    });
    await page.keyboard.insertText('$x$');
    await editor.getByRole('heading', { name: 'Adjacent formulas' }).click();
    await expect(editor.locator('.katex')).toHaveCount(1);
    await expect(editor).toContainText('$x$');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await exported(page)).toBe(prefix + 'pre $a$\\$x\\$TAIL' + suffix);
  });
}

for (const extension of ['md', 'mdx']) {
  test(`${extension} escapes the edited imported unfinished display before later completion`, async ({
    page,
  }) => {
    const prefix = '\uFEFF# Imported draft\r\n\r\n';
    const suffix = '\r\n\r\nTail.\r\n';
    const original = prefix + '$$x' + suffix;
    const editor = await open(page, original, extension);
    expect(await exported(page)).toBe(original);
    let literal = editor.locator('p').filter({ hasText: '$$x' });
    await selectDocumentText(literal, 3, 3);
    await page.keyboard.insertText('$');
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(
      editor.locator('.rendered-math-host,.rendered-math-invalid,.katex'),
    ).toHaveCount(0);
    expect(await exported(page)).toBe(prefix + '\\$\\$x\\$' + suffix);
    literal = editor.locator('p').filter({ hasText: '$$x$' });
    await selectDocumentText(literal, 4, 4);
    await page.keyboard.insertText('$');
    await editor.getByRole('heading', { name: 'Imported draft' }).click();
    await expect(editor.locator('.katex')).toHaveCount(1);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await exported(page)).toBe(prefix + '$$x$$' + suffix);
  });

  test(`${extension} preserves repeated physical blank lines through display demotion and repair`, async ({
    page,
  }) => {
    const prefix = '\uFEFF# Blank lines\r\n\r\n';
    const raw = '$$\r\nlineA\r\n\r\n\r\nlineB\r\n$$';
    const suffix = '\r\n\r\nTail.\r\n';
    const original = prefix + raw + suffix;
    const editor = await open(page, original, extension);
    const math = await openMath(page, raw.replace(/\r\n/g, '\n'));
    const length = (await math.textContent())!.length;
    await selectDocumentText(math, length, length);
    await page.keyboard.press('Backspace');
    await expect(page.getByRole('alert')).toHaveCount(0);
    const literal = editor.locator('p').filter({ hasText: 'lineB' });
    const end = (await literal.textContent())!.length;
    await selectDocumentText(literal, end, end);
    await page.keyboard.insertText('$');
    await editor.getByRole('heading', { name: 'Blank lines' }).click();
    await expect(editor.locator('.katex')).toHaveCount(1);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await exported(page)).toBe(original);
  });
}
