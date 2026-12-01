import { ArrowUpRight, Link2 } from 'lucide-react';
import type {
  VaultBacklinkHit,
  VaultContentState,
} from '../application/vaultContent';
import type { LinkResolution } from '../links/types';

export function VaultConnections({
  outgoing,
  outgoingLimited,
  content,
  onOutgoing,
  onIncoming,
}: {
  outgoing: readonly LinkResolution[];
  outgoingLimited: boolean;
  content?: VaultContentState;
  onOutgoing: (link: LinkResolution) => void;
  onIncoming: (hit: VaultBacklinkHit) => void;
}) {
  const statuses = {
    ambiguous: 'Multiple matches',
    trashed: 'In Trash',
    missing: 'Not found',
    resolved: '',
  } as const;
  const incoming = content?.backlinks ?? [];
  const complete =
    content?.phase === 'done' &&
    !content.unavailable &&
    !content.limited &&
    !content.truncated;
  return (
    <div className="web-connections">
      <section aria-label="Outgoing links">
        <h3>
          <Link2 size={14} /> Linked notes <span>{outgoing.length}</span>
        </h3>
        {outgoing.map((link) => (
          <button
            type="button"
            className="web-connection"
            key={link.span.from}
            aria-label={`${link.span.alias ?? link.span.target} ${statuses[link.status]}`.trim()}
            disabled={link.status !== 'resolved'}
            onClick={() => onOutgoing(link)}
          >
            <span>{link.span.alias ?? link.span.target}</span>
            {link.status === 'resolved' ? (
              <ArrowUpRight size={14} />
            ) : (
              <small>{statuses[link.status]}</small>
            )}
          </button>
        ))}
        {outgoingLimited && <p>Outgoing links could not be fully checked.</p>}
        {!outgoingLimited && !outgoing.length && <p>No outgoing links.</p>}
      </section>
      <section aria-label="Backlinks">
        <h3>
          Backlinks{' '}
          <span>
            {incoming.length}{' '}
            {incoming.length === 1 ? 'occurrence' : 'occurrences'}
          </span>
        </h3>
        {incoming.map((hit) => (
          <button
            type="button"
            className="web-connection"
            key={JSON.stringify([hit.path, hit.from])}
            aria-label={`Open backlink from ${hit.path} · ${hit.displayText}`}
            onClick={() => onIncoming(hit)}
          >
            <span>
              {hit.path}
              <small>{hit.displayText}</small>
            </span>
            <ArrowUpRight size={14} />
          </button>
        ))}
        {complete && !incoming.length && (
          <p>No backlinks found in this scan.</p>
        )}
      </section>
    </div>
  );
}
