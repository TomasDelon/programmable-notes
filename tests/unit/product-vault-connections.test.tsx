import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { VaultConnections } from '../../src/product/VaultConnections';
import { VaultContentCoverage } from '../../src/product/VaultContentCoverage';
import type { VaultContentState } from '../../src/application/vaultContent';

const partial: VaultContentState = {
  phase: 'paused',
  checked: 3,
  total: 8,
  limited: 1,
  unavailable: 1,
  truncated: false,
  search: [],
  backlinks: [],
};
it('shows partial backlink coverage and lets the owner continue the same scan', () => {
  const more = vi.fn();
  render(
    <>
      <VaultConnections
        outgoing={[]}
        outgoingLimited={false}
        content={partial}
        onOutgoing={vi.fn()}
        onIncoming={vi.fn()}
      />
      <VaultContentCoverage
        content={partial}
        onContinue={more}
        onRefresh={vi.fn()}
      />
    </>,
  );
  expect(screen.queryByText(/no backlinks/i)).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('Checked 3 of 8');
  expect(screen.getByRole('status')).toHaveTextContent('1 unreadable');
  fireEvent.click(screen.getByRole('button', { name: 'Continue scan' }));
  expect(more).toHaveBeenCalledOnce();
});
