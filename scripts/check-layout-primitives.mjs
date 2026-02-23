import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const layoutDir = path.join(root, 'src', 'components', 'layout');
const pagesDir = path.join(root, 'src', 'pages');
const allowedLayoutFiles = new Set([
  'AppShell.tsx',
  'ProjectShell.tsx',
  'PageHeader.tsx',
  'Grid.tsx',
  'Panel.tsx',
  'SectionHeader.tsx',
  'Stack.tsx',
  'Cluster.tsx',
  'DataList.tsx',
  'DataTable.tsx',
]);

const layoutFiles = await readdir(layoutDir);
const unexpectedLayoutFiles = layoutFiles.filter((file) => !allowedLayoutFiles.has(file));
if (unexpectedLayoutFiles.length > 0) {
  console.error('Unexpected layout primitives detected:');
  unexpectedLayoutFiles.forEach((file) => console.error(`- ${file}`));
  process.exit(1);
}

const pageFiles = (await readdir(pagesDir)).filter((file) => file.endsWith('.tsx'));
const missingPrimitiveUsage = [];

for (const pageFile of pageFiles) {
  const content = await readFile(path.join(pagesDir, pageFile), 'utf8');
  if (!/components\/layout\//.test(content)) {
    missingPrimitiveUsage.push(pageFile);
  }
}

if (missingPrimitiveUsage.length > 0) {
  console.error('Every page must use layout primitives. Missing imports in:');
  missingPrimitiveUsage.forEach((file) => console.error(`- ${file}`));
  process.exit(1);
}

console.log('Layout primitive check passed.');
