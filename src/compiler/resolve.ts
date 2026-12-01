export function moduleCandidates(specifier: string, importer: string) {
  if (!specifier.startsWith('./') && !specifier.startsWith('../'))
    throw new Error(`Import not permitted: ${specifier}`);
  const segments = importer.split('/').slice(0, -1);
  for (const part of specifier.split('/')) {
    if (part === '..') {
      if (!segments.length) throw new Error('Import escapes workspace');
      segments.pop();
    } else if (part !== '.') segments.push(part);
  }
  const path = segments.join('/');
  return [
    path,
    `${path}.tsx`,
    `${path}.ts`,
    `${path}.jsx`,
    `${path}.js`,
    `${path}.mdx`,
  ];
}

export function resolveFile(
  specifier: string,
  importer: string,
  files: Record<string, string>,
) {
  const candidates = moduleCandidates(specifier, importer);
  const found = candidates.find((path) => Object.hasOwn(files, path));
  if (!found) throw new Error(`Missing workspace module: ${candidates[0]}`);
  return found;
}
