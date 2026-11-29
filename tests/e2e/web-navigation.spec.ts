import { expect, test, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

// DOM visibility alone does not detect an overlay covering the document text.
async function expectReadableText(target: Locator) {
  await expect(target).toBeVisible();
  await expect
    .poll(() =>
      target.evaluate((element) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        let characters = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? '';
          for (let offset = 0; offset < text.length; offset++) {
            if (!text.charAt(offset).trim()) continue;
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            const box = range.getBoundingClientRect();
            const x = box.left + box.width / 2;
            const y = box.top + box.height / 2;
            const hit = document.elementFromPoint(x, y);
            if (
              box.width <= 0 ||
              box.height <= 0 ||
              x < 0 ||
              y < 0 ||
              x >= innerWidth ||
              y >= innerHeight ||
              !hit ||
              !element.contains(hit)
            )
              return false;
            characters++;
          }
        }
        return characters > 0;
      }),
    )
    .toBe(true);
}

test.describe.configure({ timeout: 60_000 });

async function launch(page: Page) {
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Document title', exact: true }),
  ).toHaveText('Welcome');
}

async function navigation(page: Page) {
  await expect(
    page.getByRole('button', { name: /^(Open|Close) navigation$/ }),
  ).toBeVisible();
  const button = page.getByRole('button', {
    name: 'Open navigation',
    exact: true,
  });
  if (await button.isVisible()) await button.click();
  await expect(
    page.getByRole('complementary', { name: 'Workspace navigation' }),
  ).toBeVisible();
}

async function documentTools(page: Page) {
  await navigation(page);
  await page.locator('.pn-documents-rule').hover();
}

async function createFolder(page: Page, name: string) {
  await documentTools(page);
  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  const input = page.getByRole('textbox', {
    name: 'New folder name',
    exact: true,
  });
  await input.fill(name);
  await input.press('Enter');
  await expect(
    page.locator('.left-folder-title[title="' + name + '"]'),
  ).toBeVisible();
}

async function createNote(page: Page, title: string) {
  await documentTools(page);
  await page.getByRole('button', { name: 'New document', exact: true }).click();
  await expect(
    page.getByRole('textbox', { name: 'MDX source', exact: true }),
  ).toBeFocused();
  await renameNote(page, title);
  await expect(
    page.getByRole('textbox', { name: 'MDX source', exact: true }),
  ).toBeVisible();
}

test('AltGraph backslash stays with document input rather than opening navigation', async ({
  page,
}) => {
  await launch(page);
  const original = '# AltGraph\n\nBody.\n';
  await page.getByLabel('Import note files').setInputFiles({
    name: 'AltGraph.mdx',
    mimeType: 'text/plain',
    buffer: Buffer.from(original),
  });
  await page
    .getByRole('button', { name: 'Show document modes', exact: true })
    .click();
  await page.getByRole('button', { name: 'Preview', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Editable document' });
  await editor.focus();
  await expect(
    page.getByRole('button', { name: 'Open navigation', exact: true }),
  ).toHaveAttribute('aria-expanded', 'false');
  const owner = await editor.elementHandle();
  const event = await editor.evaluate((dom) => {
    const key = new KeyboardEvent('keydown', {
      key: '\\',
      ctrlKey: true,
      altKey: true,
      modifierAltGraph: true,
      bubbles: true,
      cancelable: true,
    });
    dom.dispatchEvent(key);
    return {
      altGraph: key.getModifierState('AltGraph'),
      prevented: key.defaultPrevented,
    };
  });
  expect(event.altGraph).toBe(true);
  expect(event.prevented).toBe(false);
  await expect(
    page.getByRole('button', { name: 'Open navigation', exact: true }),
  ).toHaveAttribute('aria-expanded', 'false');
  await expect(editor).toBeFocused();
  expect(await owner!.evaluate((node) => node === document.activeElement)).toBe(
    true,
  );
  // The ordinary logical shortcut still opens and closes the same panel.
  await page.keyboard.press('Control+Backslash');
  await expect(
    page.getByRole('button', { name: 'Close navigation', exact: true }),
  ).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Control+Backslash');
  await expect(
    page.getByRole('button', { name: 'Open navigation', exact: true }),
  ).toHaveAttribute('aria-expanded', 'false');
  const download = page.waitForEvent('download');
  await page.keyboard.press('Control+k');
  await page
    .getByRole('textbox', { name: 'Search commands and notes' })
    .fill('Export current source');
  await page.getByRole('button', { name: /^Export current source/ }).click();
  expect(readFileSync((await (await download).path())!)).toEqual(
    Buffer.from(original),
  );
});

test('opening and creating web notes leaves readable document text at 800 pixels', async ({
  page,
}) => {
  await page.setViewportSize({ width: 800, height: 600 });
  await launch(page);
  await documentTools(page);
  await page.getByRole('button', { name: 'New document', exact: true }).click();
  const title = page.getByRole('heading', {
    name: 'Document title',
    exact: true,
  });
  await expectReadableText(title);
  const source = page.getByRole('textbox', { name: 'MDX source', exact: true });
  await expect(source).toBeFocused();
  await page.keyboard.type('# Readable web note');
  const line = source
    .locator('.cm-line')
    .filter({ hasText: '# Readable web note' });
  await expectReadableText(line);
  await line.click();
  await page.keyboard.press('Home');
  await page.keyboard.insertText('Edited ');
  await expect(source).toHaveText('Edited # Readable web note');
  await page.keyboard.press('Control+z');
  await expect(source).toHaveText('# Readable web note');
  await saved(page);
  await navigation(page);
  await page
    .locator('.left-folder-list')
    .getByRole('button', { name: 'Open Welcome', exact: true })
    .click();
  await expect(title).toHaveText('Welcome');
  await expectReadableText(title);
  await chooseMode(page, 'Preview');
  await expectReadableText(
    page
      .locator('.rendered-editor .ProseMirror')
      .getByText('Your notes, with room to think.', { exact: true }),
  );
});

test('new document accepts keyboard input when click animation work is deferred', async ({
  page,
}) => {
  await launch(page);
  await documentTools(page);
  // Hold only frames queued by the click, leaving browser actionability and
  // subsequent editor measurement frames running normally.
  await page.evaluate(() => {
    const held: FrameRequestCallback[] = [];
    (
      window as Window & { releaseCreationFrames?: () => void }
    ).releaseCreationFrames = () => {
      for (const callback of held) callback(performance.now());
    };
    document.addEventListener(
      'click',
      () => {
        const schedule = window.requestAnimationFrame;
        window.requestAnimationFrame = (callback) => {
          held.push(callback);
          return -held.length;
        };
        document.addEventListener(
          'click',
          () => {
            window.requestAnimationFrame = schedule;
          },
          { once: true },
        );
      },
      { capture: true, once: true },
    );
  });
  await page.getByRole('button', { name: 'New document', exact: true }).click();
  const source = page.getByRole('textbox', { name: 'MDX source', exact: true });
  await expect(source).toBeFocused();
  await page.keyboard.type('Immediate new document input');
  await expect(source).toHaveText('Immediate new document input');
  // DOM text can precede input admission. Keep creation frames held while the
  // existing public Storage state confirms the positive navigation prerequisite.
  await expect(
    page
      .locator('.web-inspector-detail-section .web-details dt')
      .filter({ hasText: /^Storage$/ })
      .locator('..')
      .locator('dd'),
  ).toHaveText('Saved in this browser');
  await page.keyboard.press('Control+k');
  const search = page.getByRole('textbox', {
    name: 'Search commands and notes',
  });
  await expect(search).toBeFocused();
  await page.evaluate(() => {
    (
      window as Window & { releaseCreationFrames?: () => void }
    ).releaseCreationFrames?.();
  });
  await expect(search).toBeFocused();
});

test('new document from the command palette owns focus after the palette closes', async ({
  page,
}) => {
  await launch(page);
  await documentTools(page);
  await page.getByRole('button', { name: 'New document', exact: true }).focus();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByLabel('Search commands and notes').fill('New document');
  await palette.getByRole('button', { name: /^New document/ }).click();
  const source = page.getByRole('textbox', { name: 'MDX source', exact: true });
  await expect(source).toBeFocused();
  await page.keyboard.type('Created from palette');
  await expect(source).toHaveText('Created from palette');
});

async function renameNote(page: Page, title: string) {
  await page.locator('.doc-title-row').click();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByLabel('Search commands and notes').fill('Rename document');
  await palette.getByRole('button', { name: /^Rename document/ }).click();
  const rename = page.getByRole('dialog', {
    name: 'Rename document',
    exact: true,
  });
  await rename
    .getByRole('textbox', { name: 'Document title', exact: true })
    .fill(title);
  await rename.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Document title', exact: true }),
  ).toHaveText(title);
}

async function saved(page: Page) {
  await expect(page.locator('.web-shell')).toHaveAttribute(
    'data-save-status',
    'saved',
  );
}

async function documentActions(page: Page) {
  const openPanel = page.getByRole('button', { name: 'Open right panel' });
  if (await openPanel.isVisible()) await openPanel.click();
  await page
    .getByRole('button', { name: 'Document actions', exact: true })
    .click();
  return page.getByRole('dialog', { name: 'Document actions', exact: true });
}

async function settings(page: Page) {
  await navigation(page);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  return page.getByRole('dialog', { name: 'Settings', exact: true });
}

async function chooseMode(page: Page, mode: 'Source' | 'Preview') {
  const button = page.getByRole('button', { name: mode, exact: true });
  if (
    !(await page.locator('.mode-island').getAttribute('class'))?.includes(
      'is-open',
    )
  ) {
    await page
      .getByRole('button', { name: 'Show document modes', exact: true })
      .click();
  }
  await button.click();
}

test('document metadata title is passive text and explicit rename preserves source after reopening', async ({
  page,
}) => {
  await page.goto('/');
  const title = page.getByRole('heading', {
    name: 'Document title',
    exact: true,
  });
  await expect(title).toHaveText('Welcome');
  await expect(title).not.toHaveAttribute('tabindex', /.*/);
  await expect(title).not.toHaveAttribute('contenteditable', 'true');
  await expect(
    page.locator('.doc-title-row input, .doc-title-row textarea'),
  ).toHaveCount(0);
  const original =
    '\uFEFF# Content heading\r\n\r\nKeep \u03b1 and **Markdown** exact.\r\n';
  await page.getByLabel('Import note files').setInputFiles({
    name: 'Passive title.mdx',
    mimeType: 'text/plain',
    buffer: Buffer.from(original),
  });
  await expect(title).toHaveText('Passive title');
  await page.locator('.doc-title-row').click();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await palette.getByLabel('Search commands and notes').fill('Rename document');
  await palette.getByRole('button', { name: /^Rename document/ }).click();
  const rename = page.getByRole('dialog', {
    name: 'Rename document',
    exact: true,
  });
  await rename
    .getByRole('textbox', { name: 'Document title', exact: true })
    .fill('Renamed with spaces');
  await rename.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(title).toHaveText('Renamed with spaces');
  await saved(page);
  await page.reload();
  await expect(title).toHaveText('Renamed with spaces');
  await page.locator('.doc-title-row').click();
  await page.keyboard.press('Control+k');
  await palette
    .getByLabel('Search commands and notes')
    .fill('Export current source');
  const download = page.waitForEvent('download');
  await palette.getByRole('button', { name: /^Export current source/ }).click();
  expect(readFileSync((await (await download).path())!)).toEqual(
    Buffer.from(original),
  );
});

test('creates folders and notes, renames, moves, and searches real source content', async ({
  page,
}) => {
  await launch(page);
  await navigation(page);
  await documentTools(page);
  await page.getByRole('button', { name: 'New folder', exact: true }).click();
  const folderName = page.getByRole('textbox', {
    name: 'New folder name',
    exact: true,
  });
  await folderName.fill('constructor');
  await folderName.press('Enter');
  await expect(
    page.locator('.folder-inline-create').getByRole('alert'),
  ).toBeVisible();
  await expect(folderName).toHaveValue('constructor');
  await expect(
    page.locator('.left-folder-title[title="constructor"]'),
  ).toHaveCount(0);
  await folderName.fill('Projects');
  await folderName.press('Enter');
  await expect(
    page.locator('.left-folder-title[title="Projects"]'),
  ).toBeVisible();
  await expect(
    page.locator('.folder-inline-create').getByRole('alert'),
  ).toHaveCount(0);
  await createFolder(page, 'Mathematics');
  await createNote(page, 'Linear maps');
  await page
    .getByRole('textbox', { name: 'MDX source' })
    .fill('## Linear maps\n\nThe searchable token is orbit-8472.\n');
  await saved(page);

  const actions = await documentActions(page);
  await actions.getByRole('button', { name: 'Rename', exact: true }).click();
  const rename = page.getByRole('dialog', {
    name: 'Rename document',
    exact: true,
  });
  await rename
    .getByRole('textbox', { name: 'Document title', exact: true })
    .fill('Linear transformations');
  await rename.getByRole('button', { name: 'Rename', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Document title' }),
  ).toHaveText('Linear transformations');

  await (
    await documentActions(page)
  )
    .getByRole('button', { name: 'Move to folder', exact: true })
    .click();
  const move = page.getByRole('dialog', { name: 'Move document', exact: true });
  await move.getByLabel('Destination folder').selectOption('Projects');
  await move.getByRole('button', { name: 'Move', exact: true }).click();
  await navigation(page);
  const projects = page.locator('.folder-tree-group').filter({
    has: page.locator('.left-folder-title[title="Projects"]'),
  });
  await expect(
    projects.getByRole('button', {
      name: 'Open Linear transformations',
      exact: true,
    }),
  ).toBeVisible();

  await page
    .getByRole('searchbox', { name: 'Search notes and content' })
    .fill('orbit-8472');
  await expect(
    page.locator('.left-folder-list').getByRole('button', {
      name: 'Open Linear transformations',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page
      .locator('.left-folder-list')
      .getByRole('button', { name: 'Open Welcome', exact: true }),
  ).toHaveCount(0);
  await saved(page);
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Document title' }),
  ).toHaveText('Linear transformations');
  await expect(page.getByRole('textbox', { name: 'MDX source' })).toContainText(
    'orbit-8472',
  );
});

test('Recent preserves insertion order, removes shortcuts only, and survives reload', async ({
  page,
}) => {
  await launch(page);
  await createNote(page, 'Alpha');
  await createNote(page, 'Beta');
  await createNote(page, 'Gamma');
  await navigation(page);
  const recent = page
    .getByRole('region', { name: 'Recent documents' })
    .locator('.recent-open');
  await expect(recent).toHaveText(['Welcome', 'Alpha', 'Beta', 'Gamma']);

  await navigation(page);
  await page
    .locator('.left-folder-list')
    .getByRole('button', { name: 'Open Alpha', exact: true })
    .click();
  await navigation(page);
  await expect(recent).toHaveText(['Welcome', 'Alpha', 'Beta', 'Gamma']);
  await page
    .locator('.recent-row')
    .filter({
      has: page.getByRole('button', { name: 'Open Alpha', exact: true }),
    })
    .hover();
  await page
    .getByRole('button', {
      name: 'Remove Alpha from recent documents',
      exact: true,
    })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Document title' }),
  ).toHaveText('Alpha');
  await expect(recent).toHaveText(['Welcome', 'Beta', 'Gamma']);

  await navigation(page);
  await page
    .locator('.left-folder-list')
    .getByRole('button', { name: 'Open Alpha', exact: true })
    .click();
  await navigation(page);
  await expect(recent).toHaveText(['Welcome', 'Beta', 'Gamma', 'Alpha']);
  await saved(page);
  await page.reload();
  await navigation(page);
  await expect(recent).toHaveText(['Welcome', 'Beta', 'Gamma', 'Alpha']);
  await navigation(page);
  await page
    .locator('.left-folder-list')
    .getByRole('button', { name: 'Open Beta', exact: true })
    .click();
  await navigation(page);
  await expect(recent).toHaveText(['Welcome', 'Beta', 'Gamma', 'Alpha']);
});

test('Trash restores exact source after an explicit rename with spaces', async ({
  page,
}) => {
  await launch(page);
  await createNote(page, 'Recoverable');
  const editor = page.getByRole('textbox', { name: 'MDX source' });
  const body =
    '## Retain this\n\nA removed note is recoverable, including α and β.\n';
  await editor.fill(body);
  const title = page.getByRole('heading', { name: 'Document title' });
  await renameNote(page, 'Recoverable note with spaces');
  await saved(page);
  await page.reload();
  await expect(title).toHaveText('Recoverable note with spaces');
  await expect(editor).toContainText('A removed note is recoverable');

  await (
    await documentActions(page)
  )
    .getByRole('button', { name: 'Move to Trash', exact: true })
    .click();
  const remove = page.getByRole('dialog', {
    name: 'Move to Trash',
    exact: true,
  });
  await remove
    .getByRole('button', { name: 'Move to Trash', exact: true })
    .click();
  await expect(title).not.toHaveText('Recoverable note with spaces');
  const dialog = await settings(page);
  await dialog.getByRole('button', { name: 'Trash', exact: true }).click();
  const row = dialog
    .locator('.web-list-row')
    .filter({ hasText: 'Recoverable note with spaces' });
  await row.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(row).toHaveCount(0);
  await dialog
    .getByRole('button', { name: 'Close Settings', exact: true })
    .click();
  await navigation(page);
  await page
    .locator('.left-folder-list')
    .getByRole('button', {
      name: 'Open Recoverable note with spaces',
      exact: true,
    })
    .click();
  await expect(editor).toHaveText(body, { useInnerText: true });
  await saved(page);
});

test('mobile navigation closes after creation, mode controls work, and the page does not overflow', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await launch(page);
  await createNote(page, 'Mobile note');
  await expect(
    page.getByRole('button', { name: 'Open navigation', exact: true }),
  ).toBeVisible();
  await expect(page.locator('#notes-navigation')).toHaveAttribute(
    'aria-hidden',
    'true',
  );
  await page
    .getByRole('textbox', { name: 'MDX source' })
    .fill('A note for a narrow screen.\n\n' + 'longword'.repeat(40));
  await chooseMode(page, 'Preview');
  const rendered = page.locator('.rendered-editor .ProseMirror');
  await expect(
    rendered.getByText('A note for a narrow screen.', { exact: true }),
  ).toBeVisible({ timeout: 25_000 });
  expect(
    await page.evaluate(
      () =>
        Math.max(
          document.documentElement.scrollWidth,
          document.body.scrollWidth,
        ) - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await navigation(page);
  await page
    .locator('.left-folder-list')
    .getByRole('button', { name: 'Open Welcome', exact: true })
    .click();
  await expect(page.locator('#notes-navigation')).toHaveAttribute(
    'aria-hidden',
    'true',
  );
  await expect(
    page.getByRole('heading', { name: 'Document title', exact: true }),
  ).toHaveText('Welcome');
  await chooseMode(page, 'Source');
  await expect(page.getByRole('textbox', { name: 'MDX source' })).toBeVisible();
});

test('command palette focuses search, supports keyboard selection, and traps dialog focus', async ({
  page,
}) => {
  await launch(page);
  await page.keyboard.press('Control+e');
  const editor = page.getByRole('textbox', { name: 'MDX source' });
  await editor.focus();
  await page.keyboard.press('Control+k');
  const palette = page.getByRole('dialog', {
    name: 'Command palette',
    exact: true,
  });
  const search = palette.getByRole('textbox', {
    name: 'Search commands and notes',
  });
  await expect(search).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(
    palette.getByRole('button', { name: 'Close Command palette', exact: true }),
  ).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(palette.locator('.cmd-result').last()).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    palette.getByRole('button', { name: 'Close Command palette', exact: true }),
  ).toBeFocused();
  await search.focus();
  await search.fill('React playground');
  // Welcome mentions this note in its body; the exact title must rank first.
  await expect(palette.locator('.cmd-result').first()).toContainText(
    'React playground',
  );
  await search.press('Enter');
  await expect(palette).toHaveCount(0);
  await expect(
    page.getByRole('heading', { name: 'Document title' }),
  ).toHaveText('React playground');

  await editor.focus();
  await page.keyboard.press('Control+k');
  await expect(palette).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await expect(editor).toBeFocused();
});

test('panels never shift the canvas and Source/Preview metrics match across viewport thresholds', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await launch(page);
  const canvas = page.locator('.document-wrap');
  const before = await canvas.boundingBox();
  expect(before).not.toBeNull();
  await navigation(page);
  await page
    .getByRole('button', { name: 'Open right panel', exact: true })
    .click();
  const after = await canvas.boundingBox();
  expect(after!.x).toBeCloseTo(before!.x, 1);
  expect(after!.width).toBeCloseTo(before!.width, 1);
  await expect(
    page
      .locator('#notes-details')
      .getByRole('region', { name: 'Outgoing links' }),
  ).toBeVisible();
  await expect(
    page.locator('#notes-details').getByRole('region', { name: 'Backlinks' }),
  ).toContainText('No other notes link here yet.');
  await page
    .getByRole('button', { name: 'Close navigation', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Close right panel', exact: true })
    .click();
  const rendered = page.locator('.rendered-editor .ProseMirror');
  await expect(
    rendered.getByText('Your notes, with room to think.', { exact: true }),
  ).toBeVisible({ timeout: 25_000 });
  await page.keyboard.press('Control+e');
  const editor = page.getByRole('textbox', { name: 'MDX source' });
  const metrics = (element: Element) => {
    const style = getComputedStyle(element);
    return {
      font: style.fontFamily,
      size: style.fontSize,
      weight: style.fontWeight,
      lineHeight: style.lineHeight,
      color: style.color,
      tracking: style.letterSpacing,
    };
  };
  for (const width of [1440, 760, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(editor).toHaveCSS(
      'font-size',
      width <= 720 ? '15.5px' : '16px',
    );
    const sourceMetrics = await editor.evaluate(metrics);
    // Compare both visible surfaces at the same responsive breakpoint.
    await page.keyboard.press('Control+e');
    await expect(
      rendered.getByText('Your notes, with room to think.', { exact: true }),
    ).toBeVisible();
    await expect
      .poll(async () => rendered.evaluate(metrics))
      .toEqual(sourceMetrics);
    await page.keyboard.press('Control+e');
  }
});
