import { useState } from 'react';
import type {
  ReferenceIndexInput,
  FileReferenceIndex,
} from '../links/referenceIndex';
import {
  proposeReferencePatches,
  sameReferencePreviewInputs,
  type ReferenceMovePreview,
  type ReferenceDiagnostic,
  type ReferenceMapping,
  type ReferencePlanIssue,
} from '../links/referencePlanner';
import './reference-operation-preview.css';

const reasons: Record<ReferencePlanIssue, string> = {
  'invalid-index': 'The reference index could not be verified.',
  'invalid-current': 'The supplied file snapshots could not be verified.',
  'stale-index':
    'The supplied snapshots changed since references were indexed.',
  coverage: 'Some files or reference syntax could not be fully checked.',
  'unsupported-wikilink': 'Wikilinks cannot yet be updated by this operation.',
  'invalid-mapping': 'The requested moves could not be verified.',
  collision: 'The requested destinations conflict with existing paths.',
  'source-kind': 'A requested move changes the supported file type.',
  lexical: 'A reference cannot be rewritten without changing its syntax.',
  budget: 'The requested preview exceeds the supported analysis limits.',
  'prospective-mismatch':
    'The moves would change which files references resolve to.',
};

const diagnosticLabels: Record<ReferenceDiagnostic['code'], string> = {
  'invalid-input': 'Invalid snapshot',
  budget: 'Analysis limit reached',
  'source-omitted': 'Source unavailable',
  'parse-error': 'Source could not be parsed',
  'ambiguous-definition': 'Ambiguous reference definition',
  'unsupported-url': 'Unsupported link syntax',
  'unsupported-module': 'Unsupported module reference',
  'workspace-escape': 'Reference points outside the vault',
  'missing-target': 'Target missing from the supplied files',
  'unsupported-wikilink': 'Unsupported wikilink',
};

function Occurrence({
  source,
  from,
  to,
}: {
  source: string;
  from: number;
  to: number;
}) {
  const before = source
    .slice(Math.max(0, from - 36), from)
    .split(/[\r\n]/)
    .at(-1);
  const after = source.slice(to, to + 36).split(/[\r\n]/)[0];
  return (
    <>
      <span>
        UTF-16 range [{from}, {to})
      </span>
      <pre aria-label="Source context">
        {before}
        <mark>{source.slice(from, to)}</mark>
        {after}
      </pre>
    </>
  );
}

function ReferenceAcknowledgement({ plan }: { plan: ReferenceMovePreview }) {
  const [acknowledged, setAcknowledged] = useState<ReferenceMovePreview | null>(
    null,
  );
  const confirmed =
    acknowledged !== null &&
    plan.status === 'requires-confirmation' &&
    sameReferencePreviewInputs(acknowledged, plan);
  if (acknowledged && !confirmed) setAcknowledged(null);
  return (
    <label>
      <input
        type="checkbox"
        checked={confirmed}
        onChange={(event) =>
          setAcknowledged(event.target.checked ? plan : null)
        }
      />
      Continue with the listed unresolved references
    </label>
  );
}

/** Trusted, read-only chrome. Planning never supplies filesystem authority. */
export function ReferenceOperationPreview({
  index,
  current,
  mappings,
  context = 'standalone',
}: {
  index: FileReferenceIndex;
  current: ReferenceIndexInput;
  mappings: readonly ReferenceMapping[];
  context?: 'standalone' | 'move-dialog';
}) {
  // Revalidate against current supplied snapshots on every render. No cached
  // preview, derived witness or apply callback may stand in for disk checks.
  const plan = proposeReferencePatches(index, current, mappings);
  const sources = new Map(
    plan.status === 'blocked'
      ? []
      : plan.expectedSources.map(
          (entry) => [entry.logicalPath, entry.source] as const,
        ),
  );
  const changes =
    plan.status !== 'blocked'
      ? plan.proposals.filter((proposal) => proposal.patches.length > 0)
      : [];
  return (
    <section className="reference-operation-preview" aria-label="Move preview">
      <h2>Move preview</h2>
      <p>
        {context === 'move-dialog'
          ? 'Review these captured references for edits you may need to make after moving.'
          : 'This preview does not change files. It uses supplied snapshots; current files have not been checked.'}
      </p>
      {plan.status === 'blocked' ? (
        <>
          <p role="status">
            Preview unavailable.{' '}
            {plan.issues.map((issue) => reasons[issue.code]).join(' ')}
          </p>
          {plan.diagnostics.length > 0 && (
            <ul aria-label="References requiring review">
              {plan.diagnostics.map((issue, i) => (
                <li key={i}>
                  <code>{issue.sourcePath}</code> ·{' '}
                  {diagnosticLabels[issue.code]}
                  {issue.from !== undefined && issue.to !== undefined && (
                    <>
                      <span>
                        {' '}
                        · UTF-16 range [{issue.from}, {issue.to})
                      </span>
                      <pre>
                        {issue.excerpt}
                        {issue.excerpt?.length !== issue.to - issue.from
                          ? '…'
                          : ''}
                      </pre>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <>
          <h3>Proposed moves</h3>
          {plan.mappings.length ? (
            <ul aria-label="Proposed moves">
              {plan.mappings.map((move) => (
                <li key={move.from}>
                  <code>
                    {move.from} → {move.to}
                  </code>
                </li>
              ))}
            </ul>
          ) : (
            <p>No moves are proposed.</p>
          )}
          <h3>Reference changes</h3>
          {changes.length ? (
            <ul aria-label="Reference changes">
              {changes.map((proposal) => (
                <li key={proposal.logicalPath}>
                  <code>
                    {proposal.logicalPath}
                    {proposal.logicalPath !== proposal.resultingLogicalPath
                      ? ` → ${proposal.resultingLogicalPath}`
                      : ''}
                  </code>
                  {proposal.patches.map((patch) => (
                    <div
                      className="reference-operation-preview-change"
                      key={patch.from}
                    >
                      <Occurrence
                        source={proposal.expectedSource}
                        from={patch.from}
                        to={patch.to}
                      />
                      <span>Current reference</span>
                      <pre aria-label="Current reference">{patch.expected}</pre>
                      <span>Proposed reference</span>
                      <pre aria-label="Proposed reference">
                        {patch.replacement}
                      </pre>
                    </div>
                  ))}
                </li>
              ))}
            </ul>
          ) : (
            <p>No reference text changes are proposed.</p>
          )}
          {plan.unresolved.length > 0 && (
            <>
              <h3>Unresolved references</h3>
              <ul aria-label="Unresolved references">
                {plan.unresolved.map((edge) => (
                  <li key={edge.sourcePath + ':' + edge.from}>
                    <code>{edge.sourcePath}</code>
                    <Occurrence
                      source={sources.get(edge.sourcePath)!}
                      from={edge.from}
                      to={edge.to}
                    />
                    <p>
                      {edge.afterMove === 'resolved' ? (
                        <>
                          After the move this would resolve to{' '}
                          <code>{edge.targetAfterMove}</code>.
                        </>
                      ) : edge.afterMove === 'outside-vault' ? (
                        'After the move this would point outside the vault.'
                      ) : edge.affected ? (
                        'This relative reference would be read from a new directory. Its target is missing.'
                      ) : (
                        'The target is missing from the supplied files.'
                      )}
                    </p>
                  </li>
                ))}
              </ul>
              {context === 'standalone' &&
                plan.status === 'requires-confirmation' && (
                  <ReferenceAcknowledgement plan={plan} />
                )}
            </>
          )}
        </>
      )}
    </section>
  );
}
