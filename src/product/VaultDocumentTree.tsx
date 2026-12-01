import { ChevronRight, Code2, FileText, Folder } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { isMdxSource } from '../sourceTypes';
import { DocumentNavigationRow } from '../workspace/DocumentNavigationRow';
import type { ProductNavigationEntry } from './productApplication';

export interface VaultDocumentTreeProps {
  entries: readonly ProductNavigationEntry[];
  selectedSessionId: string | null;
  query: string;
  onOpen(key: string): void;
  vaultScope: string | null;
}

type FileEntry = Extract<ProductNavigationEntry, { kind: 'file' }>;
interface FolderContents {
  folders: Map<string, FolderContents>;
  files: FileEntry[];
}

function folderContents(): FolderContents {
  return { folders: new Map(), files: [] };
}

function projectFolders(
  entries: readonly ProductNavigationEntry[],
  needle: string,
) {
  const root = folderContents();
  for (const entry of entries) {
    if (needle && !entry.logicalPath.toLocaleLowerCase().includes(needle))
      continue;
    const segments = entry.logicalPath.split('/');
    const parents =
      entry.kind === 'directory' ? segments : segments.slice(0, -1);
    let current = root;
    for (const name of parents) {
      let child = current.folders.get(name);
      if (!child) {
        child = folderContents();
        current.folders.set(name, child);
      }
      current = child;
    }
    if (entry.kind === 'file') current.files.push(entry);
  }
  return root;
}

function VaultFolderList({
  entries,
  selectedSessionId,
  query,
  onOpen,
}: Omit<VaultDocumentTreeProps, 'vaultScope'>) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const needle = query.trim().toLocaleLowerCase();
  const root = useMemo(
    () => projectFolders(entries, needle),
    [entries, needle],
  );
  const toggle = (path: string) =>
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  function rows(
    folder: FolderContents,
    parent: string,
    depth: number,
  ): ReactNode {
    return (
      <>
        {Array.from(folder.folders, ([name, child]) => {
          const path = parent ? parent + '/' + name : name;
          const open = !!needle || !collapsed.has(path);
          return (
            <div key={'directory:' + path} className="folder-tree-group">
              <div
                className="folder-tree-row"
                style={{ paddingLeft: depth * 16 }}
              >
                <button
                  type="button"
                  className="left-folder-title"
                  title={path}
                  aria-label={'Folder ' + path}
                  aria-expanded={open}
                  disabled={!!needle}
                  onClick={() => toggle(path)}
                >
                  <ChevronRight
                    className="folder-disclosure-icon"
                    size={14}
                    aria-hidden="true"
                  />
                  <Folder
                    className="folder-static-icon"
                    size={14}
                    strokeWidth={1.6}
                    aria-hidden="true"
                  />
                  <span>{name}</span>
                </button>
              </div>
              {open && rows(child, path, depth + 1)}
            </div>
          );
        })}
        {folder.files.map((entry) => (
          <DocumentNavigationRow
            key={'file:' + entry.logicalPath}
            title={entry.logicalPath.slice(
              entry.logicalPath.lastIndexOf('/') + 1,
            )}
            pathLabel={entry.logicalPath}
            selected={
              selectedSessionId !== null &&
              entry.loadedSessionId === selectedSessionId
            }
            icon={isMdxSource(entry.logicalPath) ? FileText : Code2}
            depth={depth}
            onOpen={() => onOpen(entry.loadedSessionId ?? entry.logicalPath)}
          />
        ))}
      </>
    );
  }
  return (
    <nav aria-label="Vault documents" className="left-folder-list">
      {rows(root, '', 0)}
      {needle && !root.folders.size && !root.files.length && (
        <p className="left-panel-empty">No matching documents.</p>
      )}
    </nav>
  );
}

export function VaultDocumentTree({
  vaultScope,
  ...props
}: VaultDocumentTreeProps) {
  return <VaultFolderList key={vaultScope} {...props} />;
}
