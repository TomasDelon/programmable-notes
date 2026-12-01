import { useMemo } from 'react';
import { Download, X } from 'lucide-react';

export function ProductDocumentDetails({
  logicalPath,
  source,
  saveLabel,
  onCloseDocument,
  disabled,
  onMoveDocument,
  onExportSource,
  exportDisabled = false,
  moveDisabled = false,
}: {
  logicalPath: string;
  source: string;
  saveLabel: string;
  onCloseDocument(): void;
  disabled: boolean;
  onMoveDocument?(): void;
  onExportSource?(): void;
  exportDisabled?: boolean;
  moveDisabled?: boolean;
}) {
  const words = useMemo(() => {
    const trimmed = source.trim();
    return trimmed ? trimmed.split(/\s+/).length : 0;
  }, [source]);

  return (
    <section
      className="web-inspector-detail-section"
      aria-label="Document details"
    >
      <h3>Document</h3>
      <p className="web-detail-path">{logicalPath}</p>
      <dl className="web-details">
        <div>
          <dt>Words</dt>
          <dd>{words.toLocaleString()}</dd>
        </div>
        <div>
          <dt>Storage</dt>
          <dd>{saveLabel}</dd>
        </div>
      </dl>
      <div className="web-action-list">
        {onMoveDocument && (
          <button
            type="button"
            disabled={disabled || moveDisabled}
            onClick={onMoveDocument}
          >
            Move or rename document
          </button>
        )}
        {onExportSource && (
          <button
            type="button"
            disabled={disabled || exportDisabled}
            onClick={onExportSource}
          >
            <Download size={16} aria-hidden="true" /> Export source
          </button>
        )}
        <button type="button" disabled={disabled} onClick={onCloseDocument}>
          <X size={16} aria-hidden="true" /> Close document
        </button>
      </div>
    </section>
  );
}
