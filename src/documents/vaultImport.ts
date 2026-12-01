export type ImportedVaultSource = {
  readonly relativePath: string;
  readonly status:
    'imported' | 'occupied' | 'refused' | 'uncertain' | 'unattempted';
};
export type VaultImportOutcome =
  | { readonly status: 'cancelled' }
  | { readonly status: 'refused'; readonly reason: string }
  | {
      readonly status: 'finished';
      readonly files: readonly ImportedVaultSource[];
    }
  | { readonly status: 'unconfirmed' };
