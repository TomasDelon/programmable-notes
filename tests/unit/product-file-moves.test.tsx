import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MoveDocumentDialog } from '../../src/product/MoveDocumentDialog';
import { PendingFileMoves } from '../../src/product/PendingFileMoves';
import type { ProductApplication } from '../../src/product/productApplication';
import { indexFileReferences } from '../../src/links/referenceIndex';

it('requires explicit acknowledgement of unresolved references before moving', () => {
  const move = vi.fn();
  render(
    <MoveDocumentDialog
      expected={{
        sessionId: 'a',
        editorRevision: 7,
        source: '# A',
        logicalPath: 'A.md',
        diskRevision: 'disk',
      }}
      onClose={vi.fn()}
      onMove={move}
    />,
  );
  fireEvent.change(
    screen.getByRole('textbox', { name: 'Destination filename' }),
    { target: { value: 'Folder/New.md' } },
  );
  const button = screen.getByRole('button', { name: 'Move document' });
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(move).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('checkbox'));
  fireEvent.click(button);
  expect(move).toHaveBeenCalledWith('Folder/New.md');
});

it('reviews the current destination and retires a late review when the path changes', async () => {
  const current = {
    scope: 'vault',
    generation: 1,
    catalog: ['A.md', 'Index.md'],
    sources: [
      { logicalPath: 'A.md', source: '# A' },
      { logicalPath: 'Index.md', source: '[A](A.md)' },
    ],
  };
  const review = { current, index: indexFileReferences(current) };
  let finish!: (value: typeof review) => void;
  const onReview = vi
    .fn<(signal: AbortSignal) => Promise<typeof review>>()
    .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    .mockResolvedValue(review);
  const onMove = vi.fn();
  render(
    <MoveDocumentDialog
      expected={{
        sessionId: 'a',
        editorRevision: 7,
        source: '# A',
        logicalPath: 'A.md',
        diskRevision: 'disk',
      }}
      onClose={vi.fn()}
      onMove={onMove}
      onReview={onReview}
    />,
  );
  const filename = screen.getByRole('textbox', {
    name: 'Destination filename',
  });
  fireEvent.change(filename, { target: { value: 'old/target.md' } });
  fireEvent.click(
    screen.getByRole('button', { name: 'Review links and imports' }),
  );
  expect(onReview).toHaveBeenCalledTimes(1);
  fireEvent.change(filename, { target: { value: 'new/target.md' } });
  expect(onReview.mock.calls[0]?.[0].aborted).toBe(true);
  finish(review);
  fireEvent.click(
    screen.getByRole('button', { name: 'Review links and imports' }),
  );
  const reference = await screen.findByLabelText('Proposed reference');
  expect(reference).toHaveTextContent('./new/target.md');
  expect(screen.queryByText('A.md → old/target.md')).toBeNull();
  expect(onMove).not.toHaveBeenCalled();
});

it('never acknowledges ambiguous placement and retries only the exact reviewed receipt after failure', async () => {
  const entry = {
    operationId: '1'.repeat(32),
    sourcePath: 'A.md',
    destinationPath: 'B.md',
    status: 'uncertain' as const,
    source: 'matches' as const,
    destination: 'matches' as const,
  };
  const inspectPendingMove = vi
    .fn()
    .mockResolvedValue({ ...entry, observationId: '2'.repeat(32) });
  const acknowledgePendingMove = vi
    .fn()
    .mockRejectedValue(Error('lost acknowledgement'));
  const application = {
    inspectPendingMove,
    acknowledgePendingMove,
  } as unknown as ProductApplication;
  render(
    <PendingFileMoves
      application={application}
      inventory={{ generation: 3, status: 'ready', entries: [entry] }}
      closing={false}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Inspect A.md → B.md' }));
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Acknowledge inspected locations' }),
    ).toBeDisabled(),
  );
  expect(acknowledgePendingMove).not.toHaveBeenCalled();
  inspectPendingMove.mockResolvedValue({
    ...entry,
    destination: 'absent',
    observationId: '3'.repeat(32),
  });
  fireEvent.click(screen.getByRole('button', { name: 'Inspect A.md → B.md' }));
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Acknowledge inspected locations' }),
    ).toBeEnabled(),
  );
  fireEvent.click(
    screen.getByRole('button', { name: 'Acknowledge inspected locations' }),
  );
  const retry = await screen.findByRole('button', {
    name: 'Retry acknowledgement',
  });
  expect(acknowledgePendingMove).toHaveBeenCalledWith(
    3,
    expect.objectContaining({ observationId: '3'.repeat(32) }),
  );
  const exact = acknowledgePendingMove.mock.calls[0]?.[1];
  expect(exact).toBeDefined();
  acknowledgePendingMove.mockResolvedValue(undefined);
  fireEvent.click(retry);
  await waitFor(() => expect(acknowledgePendingMove).toHaveBeenCalledTimes(2));
  expect(acknowledgePendingMove.mock.calls[1]?.[1]).toBe(exact);
  expect(inspectPendingMove).toHaveBeenCalledTimes(2);
});
