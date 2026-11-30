import { useState } from 'react';
import type { MoveWitness } from '../documents/vaultMove';
import { ProductDialog } from '../ui/ProductDialog';

export function MoveDocumentDialog({
  expected,
  onMove,
  onClose,
}: {
  expected: MoveWitness;
  onMove(destination: string): void;
  onClose(): void;
}) {
  const [path, setPath] = useState(expected.logicalPath);
  const [acknowledged, setAcknowledged] = useState(false);
  return (
    <ProductDialog title="Move or rename document" onClose={onClose}>
      <form
        className="web-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (acknowledged && path !== expected.logicalPath && path.trim())
            onMove(path);
        }}
      >
        <p>{expected.logicalPath}</p>
        <p>
          The destination must be an unused filename inside this vault. Its
          parent folder must already exist.
        </p>
        <label>
          Destination filename
          <input
            data-autofocus
            aria-label="Destination filename"
            value={path}
            onChange={(event) => setPath(event.target.value)}
          />
        </label>
        <label className="web-move-confirmation">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          I understand that links and imports are not updated by this move and
          may stop resolving.
        </label>
        <div className="web-form-actions">
          <button
            type="submit"
            className="web-button"
            disabled={
              !acknowledged || !path.trim() || path === expected.logicalPath
            }
          >
            Move document
          </button>
        </div>
      </form>
    </ProductDialog>
  );
}
