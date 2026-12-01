import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ProductUpdates } from '../../src/product/ProductUpdates';
import type { ProductUpdateState } from '../../src/product/productApplication';

const available: ProductUpdateState = {
  phase: 'available',
  installedVersion: '0.1.0',
  availableVersion: '0.2.0',
  message: null,
  canInstall: true,
};
it('renders a controlled offer without exposing or retaining an installation ticket', () => {
  const check = vi.fn(),
    install = vi.fn();
  const ui = render(
    <ProductUpdates state={available} onCheck={check} onInstall={install} />,
  );
  expect(screen.getByText('Running version 0.1.0')).toBeVisible();
  expect(screen.getByText('Version 0.2.0 is available.')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));
  fireEvent.click(screen.getByRole('button', { name: 'Download and install' }));
  expect(check).toHaveBeenCalledExactlyOnceWith();
  expect(install).toHaveBeenCalledExactlyOnceWith();
  ui.rerender(
    <ProductUpdates
      state={{ ...available, phase: 'cancelled', canInstall: false }}
      onCheck={check}
      onInstall={install}
    />,
  );
  expect(
    screen.queryByRole('button', { name: 'Download and install' }),
  ).toBeNull();
  expect(screen.getByRole('status')).toHaveTextContent('Update cancelled');
});
it('allows read-only checks while installation is unavailable for pending edits', () => {
  render(
    <ProductUpdates
      state={{ ...available, canInstall: false }}
      onCheck={() => {}}
      onInstall={() => {}}
    />,
  );
  expect(
    screen.getByRole('button', { name: 'Check for updates' }),
  ).toBeEnabled();
  expect(
    screen.getByRole('button', { name: 'Download and install' }),
  ).toBeDisabled();
  expect(
    screen.getByText(
      'Save all sources and finish pending edits before installing.',
    ),
  ).toBeVisible();
});
it.each([
  'checking',
  'preparing',
  'installing',
  'installed',
  'unconfirmed',
] as const)('does not offer another attempt during %s', (phase) => {
  render(
    <ProductUpdates
      state={{ ...available, phase, canInstall: false }}
      onCheck={() => {}}
      onInstall={() => {}}
    />,
  );
  expect(
    screen.getByRole('button', { name: 'Check for updates' }),
  ).toBeDisabled();
  expect(
    screen.queryByRole('button', { name: 'Download and install' }),
  ).toBeNull();
});
it('reports an inactive channel through the existing Settings status style', () => {
  render(
    <ProductUpdates
      state={{
        ...available,
        phase: 'disabled',
        availableVersion: null,
        canInstall: false,
      }}
      onCheck={() => {}}
      onInstall={() => {}}
    />,
  );
  expect(screen.getByRole('status')).toHaveTextContent(
    'A signed update channel is unavailable.',
  );
});
