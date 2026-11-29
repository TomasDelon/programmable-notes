import type {
  ReferenceIndexInput,
  FileReferenceIndex,
} from '../links/referenceIndex';
import {
  proposeReferencePatches,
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
  unresolved: 'Some references cannot be resolved.',
  'unsupported-wikilink': 'Wikilinks cannot yet be updated by this operation.',
  'invalid-mapping': 'The requested moves could not be verified.',
  collision: 'The requested destinations conflict with existing paths.',
  'source-kind': 'A requested move changes the supported file type.',
  lexical: 'A reference cannot be rewritten without changing its syntax.',
  budget: 'The requested preview exceeds the supported analysis limits.',
  'prospective-mismatch':
    'The moves would change which files references resolve to.',
};

/** Trusted, read-only chrome. Planning never supplies filesystem authority. */
export function ReferenceOperationPreview({
  index,
  current,
  mappings,
}: {
  index: FileReferenceIndex;
  current: ReferenceIndexInput;
  mappings: readonly ReferenceMapping[];
}) {
  // Revalidate against current supplied snapshots on every render. No cached
  // preview, derived witness or apply callback may stand in for disk checks.
  const plan = proposeReferencePatches(index, current, mappings);
  const changes =
    plan.status === 'proposed'
      ? plan.proposals.filter((proposal) => proposal.patches.length > 0)
      : [];
  return (
    <section className="reference-operation-preview" aria-label="Move preview">
      <h2>Move preview</h2>
      <p>
        This preview does not change files. It uses supplied snapshots; current
        files have not been checked.
      </p>
      {plan.status === 'blocked' ? (
        <p role="status">
          Preview unavailable.{' '}
          {plan.issues.map((issue) => reasons[issue.code]).join(' ')}
        </p>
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
        </>
      )}
    </section>
  );
}
