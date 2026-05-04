const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TEXT_EXTENSIONS = new Set(['.md', '.markdown', '.txt']);
const MAX_FILE_BYTES = 1024 * 1024;

function parseFrontmatter(raw) {
  if (!raw.startsWith('---\n')) return { frontmatter: {}, content: raw };
  const end = raw.indexOf('\n---', 4);
  if (end === -1) return { frontmatter: {}, content: raw };

  const yaml = raw.slice(4, end).trim();
  const contentStart = raw.indexOf('\n', end + 4);
  const content = contentStart === -1 ? '' : raw.slice(contentStart + 1);
  const frontmatter = {};

  for (const line of yaml.split('\n')) {
    const match = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    const value = match[2].trim().replace(/^['"]|['"]$/g, '');
    frontmatter[match[1]] = value;
  }

  return { frontmatter, content };
}

function estimateTokens(text) {
  if (!text) return 0;
  const cjk = (text.match(/[\u2e80-\u9fff\uff00-\uffef]/g) || []).length;
  const ascii = text.length - cjk;
  return Math.round(cjk * 1.5 + ascii / 4);
}

function safeResolve(root, target) {
  const resolved = path.resolve(root, target);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Path is outside allowed root');
  }
  return resolved;
}

function createMemoryService(options = {}) {
  const homeDir = options.homeDir || process.env.HOME || process.cwd();
  const cwd = options.cwd || process.cwd();
  const codexDir = path.join(homeDir, '.codex');
  const roots = [
    {
      source: 'codex',
      label: 'Codex',
      root: codexDir,
      include: ['AGENTS.md', 'skills', 'vendor_imports/skills', 'plugins', '.tmp/plugins'],
    },
    {
      source: 'project',
      label: 'Project',
      root: cwd,
      include: ['AGENTS.md'],
    },
  ];

  function discoverFiles() {
    const entries = [];
    for (const rootConfig of roots) {
      if (!fs.existsSync(rootConfig.root)) continue;
      for (const include of rootConfig.include) {
        let start;
        try {
          start = safeResolve(rootConfig.root, include);
        } catch {
          continue;
        }
        collectFiles(start, rootConfig, entries);
      }
    }
    return dedupeByPath(entries).sort((a, b) => {
      if (a.source !== b.source) return a.source.localeCompare(b.source);
      return a.relativePath.localeCompare(b.relativePath);
    });
  }

  function getAllData() {
    const files = discoverFiles().map(readMemoryFile).filter(Boolean);
    const tokenBudget = buildTokenBudget(files);
    const duplicates = findDuplicates(files);
    return {
      files,
      tree: buildTree(files),
      tokenBudget,
      duplicates,
      summary: {
        totalFiles: files.length,
        totalSize: files.reduce((sum, file) => sum + file.size, 0),
        sources: countBy(files, 'source'),
        types: countBy(files, 'type'),
      },
      meta: {
        codexDir,
        projectDir: cwd,
        fingerprint: fingerprint(files),
        generatedAt: new Date().toISOString(),
      },
    };
  }

  function getFingerprint() {
    const files = discoverFiles().map((entry) => {
      const stat = safeStat(entry.absolutePath);
      return stat ? { id: entry.id, modified: stat.mtime.toISOString(), size: stat.size } : null;
    }).filter(Boolean);
    return fingerprint(files);
  }

  function getFile(id) {
    const entry = discoverFiles().find((file) => file.id === id);
    if (!entry) {
      const err = new Error('File not found');
      err.status = 404;
      throw err;
    }
    return readMemoryFile(entry);
  }

  function saveFile(id, content) {
    if (typeof content !== 'string') {
      const err = new Error('Content must be a string');
      err.status = 400;
      throw err;
    }
    const entry = discoverFiles().find((file) => file.id === id);
    if (!entry) {
      const err = new Error('File not found');
      err.status = 404;
      throw err;
    }

    fs.copyFileSync(entry.absolutePath, `${entry.absolutePath}.bak`);
    fs.writeFileSync(entry.absolutePath, content, 'utf8');
    return { ok: true, id, saved: entry.absolutePath, tokens: estimateTokens(content) };
  }

  function exportData() {
    const data = getAllData();
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      files: data.files.map((file) => ({
        id: file.id,
        name: file.name,
        relativePath: file.relativePath,
        source: file.source,
        type: file.type,
        raw: file.raw,
        tokens: file.tokens,
        size: file.size,
        modified: file.modified,
      })),
      summary: data.summary,
      tokenBudget: data.tokenBudget,
      meta: data.meta,
    };
  }

  return { discoverFiles, exportData, getAllData, getFile, getFingerprint, saveFile };
}

function collectFiles(start, rootConfig, entries) {
  if (!fs.existsSync(start)) return;
  const stat = safeStat(start);
  if (!stat) return;
  if (stat.isFile()) {
    addFile(start, rootConfig, entries);
    return;
  }
  if (!stat.isDirectory()) return;

  const stack = [start];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const name of fs.readdirSync(dir)) {
      if (name === 'node_modules' || name === '.git') continue;
      const absolutePath = path.join(dir, name);
      const childStat = safeStat(absolutePath);
      if (!childStat) continue;
      if (childStat.isDirectory()) {
        stack.push(absolutePath);
      } else {
        addFile(absolutePath, rootConfig, entries);
      }
    }
  }
}

function addFile(absolutePath, rootConfig, entries) {
  const stat = safeStat(absolutePath);
  if (!stat) return;
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return;
  if (!TEXT_EXTENSIONS.has(path.extname(absolutePath).toLowerCase())) return;

  const relativePath = path.relative(rootConfig.root, absolutePath);
  entries.push({
    id: fileId(rootConfig.source, relativePath),
    absolutePath,
    source: rootConfig.source,
    sourceLabel: rootConfig.label,
    relativePath,
  });
}

function safeStat(absolutePath) {
  try {
    return fs.statSync(absolutePath);
  } catch {
    return null;
  }
}

function readMemoryFile(entry) {
  const stat = fs.statSync(entry.absolutePath);
  const raw = fs.readFileSync(entry.absolutePath, 'utf8');
  const parsed = parseFrontmatter(raw);
  const type = parsed.frontmatter.type || guessType(entry);
  return {
    ...entry,
    name: displayName(entry),
    fileName: path.basename(entry.absolutePath),
    size: stat.size,
    modified: stat.mtime.toISOString(),
    raw,
    content: parsed.content,
    frontmatter: parsed.frontmatter,
    type,
    title: parsed.frontmatter.name || firstHeading(parsed.content) || displayName(entry),
    description: parsed.frontmatter.description || firstParagraph(parsed.content),
    tokens: estimateTokens(raw),
  };
}

function displayName(entry) {
  if (entry.source === 'project' && entry.relativePath === 'AGENTS.md') return 'Project AGENTS.md';
  if (entry.source === 'codex' && entry.relativePath === 'AGENTS.md') return 'Global AGENTS.md';
  const parts = entry.relativePath.split(path.sep);
  if (parts.at(-1) === 'SKILL.md' && parts.length > 1) return `${parts.at(-2)} / SKILL.md`;
  return parts.join('/');
}

function guessType(entry) {
  if (entry.relativePath === 'AGENTS.md') return entry.source === 'project' ? 'project' : 'global';
  if (entry.relativePath.includes(`${path.sep}skills${path.sep}`) || entry.relativePath.startsWith('skills')) return 'skill';
  if (entry.relativePath.includes('vendor_imports')) return 'reference';
  if (entry.relativePath.includes('plugins')) return 'plugin';
  return 'note';
}

function firstHeading(content) {
  const line = content.split('\n').find((item) => item.startsWith('# '));
  return line ? line.replace(/^#\s+/, '').trim() : '';
}

function firstParagraph(content) {
  return content
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line && !line.startsWith('#') && !line.startsWith('---')) || '';
}

function buildTokenBudget(files) {
  return {
    total: files.reduce((sum, file) => sum + file.tokens, 0),
    byType: sumBy(files, 'type', 'tokens'),
    bySource: sumBy(files, 'source', 'tokens'),
    heaviest: [...files]
      .sort((a, b) => b.tokens - a.tokens)
      .slice(0, 8)
      .map((file) => ({ id: file.id, name: file.name, tokens: file.tokens, type: file.type })),
  };
}

function buildTree(files) {
  const groups = [];
  for (const source of ['project', 'codex']) {
    const sourceFiles = files.filter((file) => file.source === source);
    if (sourceFiles.length === 0) continue;
    groups.push({
      id: source,
      label: source === 'project' ? '当前项目' : 'Codex 全局',
      children: groupByTopFolder(sourceFiles),
    });
  }
  return groups;
}

function groupByTopFolder(files) {
  const folders = new Map();
  const leaves = [];
  for (const file of files) {
    const parts = file.relativePath.split(path.sep);
    if (parts.length === 1) {
      leaves.push(fileSummary(file));
      continue;
    }
    const folder = parts[0];
    if (!folders.has(folder)) folders.set(folder, []);
    folders.get(folder).push(fileSummary(file));
  }
  return [
    ...leaves,
    ...[...folders.entries()].map(([label, children]) => ({ id: label, label, children })),
  ];
}

function fileSummary(file) {
  return {
    id: file.id,
    label: file.name,
    type: file.type,
    tokens: file.tokens,
    description: file.description,
  };
}

function findDuplicates(files) {
  const duplicates = [];
  for (let i = 0; i < files.length; i += 1) {
    for (let j = i + 1; j < files.length; j += 1) {
      const similarity = wordSimilarity(files[i].title, files[j].title);
      if (similarity > 0.65) {
        duplicates.push({
          type: 'title-similar',
          files: [files[i].name, files[j].name],
          similarity,
        });
      }
    }
  }
  return duplicates.slice(0, 20);
}

function wordSimilarity(a, b) {
  const setA = wordSet(a);
  const setB = wordSet(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  const intersection = [...setA].filter((word) => setB.has(word));
  const union = new Set([...setA, ...setB]);
  return intersection.length / union.size;
}

function wordSet(value) {
  return new Set(String(value).toLowerCase().replace(/[_./-]/g, ' ').split(/\s+/).filter(Boolean));
}

function countBy(files, key) {
  const result = {};
  for (const file of files) result[file[key]] = (result[file[key]] || 0) + 1;
  return result;
}

function sumBy(files, key, valueKey) {
  const result = {};
  for (const file of files) result[file[key]] = (result[file[key]] || 0) + file[valueKey];
  return result;
}

function fingerprint(files) {
  const hash = crypto.createHash('sha1');
  for (const file of [...files].sort((a, b) => a.id.localeCompare(b.id))) {
    hash.update(`${file.id}:${file.modified}:${file.size};`);
  }
  return hash.digest('hex');
}

function fileId(source, relativePath) {
  return crypto.createHash('sha1').update(`${source}:${relativePath}`).digest('hex').slice(0, 16);
}

function dedupeByPath(entries) {
  const seen = new Set();
  return entries.filter((entry) => {
    if (seen.has(entry.absolutePath)) return false;
    seen.add(entry.absolutePath);
    return true;
  });
}

module.exports = {
  createMemoryService,
  estimateTokens,
  parseFrontmatter,
  safeResolve,
};
