const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  createMemoryService,
  estimateTokens,
  parseFrontmatter,
  safeResolve,
} = require('../lib/memory');

function makeTempProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'codex-memory-ui-'));
}

test('parseFrontmatter separates yaml metadata from markdown content', () => {
  const parsed = parseFrontmatter('---\ntype: user\nname: Writing Style\n---\n# Notes\n');

  assert.deepEqual(parsed.frontmatter, { type: 'user', name: 'Writing Style' });
  assert.equal(parsed.content.trim(), '# Notes');
});

test('scan returns codex and project memory files with token estimates', () => {
  const root = makeTempProject();
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'project');
  fs.mkdirSync(path.join(home, '.codex', 'skills', 'demo'), { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  fs.writeFileSync(path.join(home, '.codex', 'AGENTS.md'), '# Global Codex Rules\n');
  fs.writeFileSync(path.join(home, '.codex', 'skills', 'demo', 'SKILL.md'), '---\nname: demo\n---\n# Demo\n');
  fs.writeFileSync(path.join(cwd, 'AGENTS.md'), '# Project Rules\n');

  const service = createMemoryService({ homeDir: home, cwd });
  const data = service.getAllData();

  assert.equal(data.summary.totalFiles, 3);
  assert.equal(data.summary.sources.codex, 2);
  assert.equal(data.summary.sources.project, 1);
  assert.ok(data.files.every((file) => file.tokens > 0));
  assert.ok(data.files.some((file) => file.name === 'Project AGENTS.md'));
});

test('saveFile writes a backup and rejects traversal outside scanned files', () => {
  const root = makeTempProject();
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  const target = path.join(home, '.codex', 'AGENTS.md');
  fs.writeFileSync(target, '# Old\n');

  const service = createMemoryService({ homeDir: home, cwd: root });
  const data = service.getAllData();
  const file = data.files.find((entry) => entry.absolutePath === target);

  const result = service.saveFile(file.id, '# New\n');

  assert.equal(result.ok, true);
  assert.equal(fs.readFileSync(target, 'utf8'), '# New\n');
  assert.equal(fs.readFileSync(`${target}.bak`, 'utf8'), '# Old\n');
  assert.throws(() => safeResolve(home, '../secret.md'), /outside allowed root/);
});

test('scan skips broken symlinks and disappearing entries', () => {
  const root = makeTempProject();
  const home = path.join(root, 'home');
  const skills = path.join(home, '.codex', 'skills');
  fs.mkdirSync(skills, { recursive: true });
  fs.symlinkSync(path.join(root, 'missing-skill'), path.join(skills, 'broken-skill'));

  const service = createMemoryService({ homeDir: home, cwd: root });
  const data = service.getAllData();

  assert.equal(data.summary.totalFiles, 0);
});

test('estimateTokens accounts for mixed cjk and ascii text', () => {
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('记忆'), 3);
});
