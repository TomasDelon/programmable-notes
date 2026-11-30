import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { MoveDocumentDialog } from '../../src/product/MoveDocumentDialog';
import { PendingFileMoves } from '../../src/product/PendingFileMoves';
import type { ProductApplication } from '../../src/product/productApplication';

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
