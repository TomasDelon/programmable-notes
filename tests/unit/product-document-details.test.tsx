import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ProductDocumentDetails } from '../../src/product/ProductDocumentDetails';

it('shows current source details and closes only the active enabled document', () => {
  const firstClose = vi.fn();
  const secondClose = vi.fn();
  const first = {
    logicalPath: 'Drafts/Notes.mdx',
    source: '  one\n\n two\tthree  ',
    saveLabel: 'Saving…',
    onCloseDocument: firstClose,
    disabled: false,
  };
  const ui = render(<ProductDocumentDetails {...first} />);
  const details = within(
    screen.getByRole('region', { name: 'Document details' }),
  );
  expect(details.getByText('Drafts/Notes.mdx')).toBeVisible();
  expect(details.getByText('Words').nextElementSibling).toHaveTextContent(
    /^3$/,
  );
  expect(details.getByText('Saving…')).toBeVisible();
  const second = {
    logicalPath: 'Other/Notes.md',
    source: '  \n',
    saveLabel: 'Saved',
    onCloseDocument: secondClose,
    disabled: true,
  };
  ui.rerender(<ProductDocumentDetails {...second} />);
  expect(details.queryByText(first.logicalPath)).toBeNull();
  expect(details.getByText(second.logicalPath)).toBeVisible();
  expect(details.getByText('Words').nextElementSibling).toHaveTextContent(
    /^0$/,
  );
  expect(details.getByText('Saved')).toBeVisible();
  const close = details.getByRole('button', { name: 'Close document' });
  expect(close).toBeDisabled();
  fireEvent.click(close);
  expect(secondClose).not.toHaveBeenCalled();
  ui.rerender(<ProductDocumentDetails {...second} disabled={false} />);
  fireEvent.click(close);
  expect(secondClose).toHaveBeenCalledTimes(1);
  expect(firstClose).not.toHaveBeenCalled();
});
