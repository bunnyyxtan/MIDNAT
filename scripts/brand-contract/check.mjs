#!/usr/bin/env node

import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { dirname, extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPOSITORY_ROOT = resolve(HERE, '..', '..');
const SOURCE_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.mts', '.ts', '.tsx']);
const TECHNICAL_JSX_ATTRIBUTES = new Set([
  'className',
  'data-testid',
  'href',
  'id',
  'key',
  'name',
  'src',
  'style',
  'target',
  'to',
  'type',
]);
const TECHNICAL_OBJECT_KEYS = new Set([
  'address',
  'chainId',
  'contractName',
  'dataTestId',
  'domain',
  'env',
  'file',
  'host',
  'href',
  'id',
  'key',
  'origin',
  'package',
  'path',
  'route',
  'slug',
  'src',
  'storageKey',
  'symbol',
  'testId',
  'url',
  'version',
]);
const TECHNICAL_CALLS = /(?:getElementById|querySelector|querySelectorAll|setItem|getItem|removeItem|fetch|import)\b|(?:logger|console)\./;

/*
  Identifiers are not the mark, so they come out before the naming rule runs.
  The dangerous way to do that is by shape alone: a rule broad enough to cover
  every storage key also covers "midnat-trading" and "midnat.terminal", which
  are the mark spelled wrong, and the check then passes on the exact text it
  exists to catch. Prose cannot be told from an identifier by looking at the
  characters, so the removals below are only the ones no sentence can imitate,
  and everything else is named outright.
*/
const TECHNICAL_TOKEN_SHAPES = {
  // Request headers: no sentence starts a word with the x- prefix.
  header: /\bx-midnat-[a-z0-9-]+\b/g,
  // Versioned engine and policy identifiers: midnat-funding/1.1.0.
  versionedId: /\bmidnat-[a-z-]+\/\d[\w.-]*/g,
  // Storage keys of two or more dotted segments: midnat.chart.prefs.v1.
  dottedKey: /\bmidnat(?:\.[a-z0-9-]+){2,}\b/g,
};

/*
  The keys and hosts that survive the shapes above because they are shaped
  exactly like prose. Each one is a real identifier this product ships, so a
  new key belongs here rather than in a wider pattern.
*/
const NAMED_TECHNICAL_TOKENS = [
  'app.midnat.xyz',
  'midnat.xyz',
  'midnat-theme',
  'midnat-intelligence-usage',
  'midnat.wallet',
];

function loadConfig(repositoryRoot) {
  const path = resolve(repositoryRoot, 'scripts', 'brand-contract', 'brand-contract.json');
  return JSON.parse(readFileSync(path, 'utf8'));
}

function preserveLinesWithSpaces(value) {
  return value.replace(/[^\n]/g, ' ');
}

export function stripAllowedBlocks(
  source,
  startMarker = 'brand-contract: allow-invalid-name:start',
  endMarker = 'brand-contract: allow-invalid-name:end',
) {
  let cursor = 0;
  let output = '';

  while (cursor < source.length) {
    const start = source.indexOf(startMarker, cursor);
    if (start === -1) {
      output += source.slice(cursor);
      break;
    }

    const end = source.indexOf(endMarker, start + startMarker.length);
    if (end === -1) {
      throw new Error(`Unclosed brand-contract allow block at offset ${start}`);
    }

    const blockEnd = end + endMarker.length;
    output += source.slice(cursor, start);
    output += preserveLinesWithSpaces(source.slice(start, blockEnd));
    cursor = blockEnd;
  }

  return output;
}

export function stripTechnicalTokens(value) {
  let text = value
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, ' ')
    .replace(/\bmailto:[^\s"'<>]+/gi, ' ');

  for (const token of NAMED_TECHNICAL_TOKENS) text = text.split(token).join(' ');

  return text
    .replace(TECHNICAL_TOKEN_SHAPES.header, ' ')
    .replace(TECHNICAL_TOKEN_SHAPES.versionedId, ' ')
    .replace(TECHNICAL_TOKEN_SHAPES.dottedKey, ' ')
    .replace(/@[A-Za-z0-9_]+/g, ' ');
}

export function findCandidateViolations(value, { chrome = false } = {}) {
  const violations = [];
  const displayText = stripTechnicalTokens(value);

  if (/\b(?:Midnat|MidNat|Midnight|midnat)\b/.test(displayText)) {
    violations.push({
      rule: 'display-name',
      message: 'The public mark must be written MIDNAT.',
    });
  }

  if (/\bMID(?:\s+|-+)NAT\b/.test(displayText)) {
    violations.push({
      rule: 'display-name',
      message: 'MIDNAT is one word with no space or hyphen.',
    });
  }

  if (/[\u2013\u2014]/.test(value)) {
    violations.push({
      rule: 'public-punctuation',
      message: 'Public copy must not use em dashes or en dashes.',
    });
  }

  if (/\bReplit\b|@replit\b|replit\.com\/public\//i.test(value)) {
    violations.push({
      rule: 'public-attribution',
      message: 'Public MIDNAT output must not contain platform attribution or assets.',
    });
  }

  if (chrome && /\b(?:audit|review)\b/i.test(value)) {
    violations.push({
      rule: 'global-chrome',
      message: 'Review and audit status belongs on the Security surface, not global chrome.',
    });
  }

  return violations;
}

function propertyName(node) {
  const name = node?.name;
  if (!name) return '';
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return '';
}

function isTechnicalStringNode(node) {
  const parent = node.parent;
  if (!parent) return false;

  if (
    ts.isImportDeclaration(parent)
    || ts.isExportDeclaration(parent)
    || ts.isExternalModuleReference(parent)
    || ts.isLiteralTypeNode(parent)
  ) {
    return true;
  }

  if (ts.isJsxAttribute(parent)) {
    return TECHNICAL_JSX_ATTRIBUTES.has(parent.name.getText());
  }

  if (ts.isPropertyAssignment(parent) && parent.initializer === node) {
    const key = propertyName(parent);
    if (TECHNICAL_OBJECT_KEYS.has(key)) return true;

    if (key === 'name' && ts.isObjectLiteralExpression(parent.parent)) {
      const container = parent.parent.parent;
      if (
        ts.isVariableDeclaration(container)
        && ts.isIdentifier(container.name)
        && container.name.text === 'DOMAIN'
      ) {
        return true;
      }
    }
  }

  if (ts.isCallExpression(parent) && parent.arguments.includes(node)) {
    return TECHNICAL_CALLS.test(parent.expression.getText());
  }

  return false;
}

function lineAt(sourceFile, position) {
  return sourceFile.getLineAndCharacterOfPosition(position).line + 1;
}

function collectSourceCandidates(path, source, config) {
  const stripped = stripAllowedBlocks(source, config.allowBlock.start, config.allowBlock.end);
  const extension = extname(path);
  const scriptKind = extension === '.tsx' || extension === '.jsx'
    ? ts.ScriptKind.TSX
    : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(path, stripped, ts.ScriptTarget.Latest, true, scriptKind);
  const candidates = [];

  function visit(node) {
    if (ts.isJsxText(node)) {
      const value = node.getText(sourceFile).replace(/\s+/g, ' ').trim();
      if (value) candidates.push({ value, line: lineAt(sourceFile, node.getStart(sourceFile)) });
    } else if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      && !isTechnicalStringNode(node)
    ) {
      candidates.push({ value: node.text, line: lineAt(sourceFile, node.getStart(sourceFile)) });
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return candidates;
}

function decodeHtml(value) {
  return value
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function collectHtmlCandidates(source, config) {
  const stripped = stripAllowedBlocks(source, config.allowBlock.start, config.allowBlock.end)
    .replace(/<!--[\s\S]*?-->/g, (comment) => preserveLinesWithSpaces(comment))
    .replace(/<script\b[\s\S]*?<\/script>/gi, (script) => preserveLinesWithSpaces(script))
    .replace(/<style\b[\s\S]*?<\/style>/gi, (style) => preserveLinesWithSpaces(style));
  const candidates = [];
  const attributes = /\b(?:alt|aria-label|content|placeholder|title)\s*=\s*(["'])([\s\S]*?)\1/gi;

  for (const match of stripped.matchAll(attributes)) {
    const position = match.index ?? 0;
    candidates.push({
      value: decodeHtml(match[2]),
      line: stripped.slice(0, position).split('\n').length,
    });
  }

  const textOnly = stripped.replace(/<[^>]*>/g, ' ');
  textOnly.split('\n').forEach((line, index) => {
    const value = decodeHtml(line).replace(/\s+/g, ' ').trim();
    if (value) candidates.push({ value, line: index + 1 });
  });

  return candidates;
}

function shouldIgnore(path, config) {
  const parts = path.split(sep);
  if (parts.some((part) => config.ignoredDirectoryNames.includes(part))) return true;
  return /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(path);
}

function listFiles(path, config) {
  if (!existsSync(path) || shouldIgnore(path, config)) return [];
  if (statSync(path).isFile()) return [path];

  return readdirSync(path, { withFileTypes: true }).flatMap((entry) =>
    listFiles(resolve(path, entry.name), config));
}

function isChromePath(repositoryRelativePath, config) {
  return config.chromePathPrefixes.some((prefix) =>
    repositoryRelativePath === prefix || repositoryRelativePath.startsWith(prefix));
}

function scanFile(path, repositoryRoot, config) {
  const extension = extname(path);
  if (extension !== '.html' && !SOURCE_EXTENSIONS.has(extension)) return [];

  const source = readFileSync(path, 'utf8');
  const repositoryRelativePath = relative(repositoryRoot, path).split(sep).join('/');
  const candidates = extension === '.html'
    ? collectHtmlCandidates(source, config)
    : collectSourceCandidates(repositoryRelativePath, source, config);
  const chrome = isChromePath(repositoryRelativePath, config);

  return candidates.flatMap((candidate) =>
    findCandidateViolations(candidate.value, { chrome }).map((violation) => ({
      ...violation,
      path: repositoryRelativePath,
      line: candidate.line,
      value: candidate.value,
    })));
}

function checkContractMirrors(repositoryRoot, config) {
  const paths = config.contractMirrors
    .map((path) => resolve(repositoryRoot, path))
    .filter((path) => existsSync(path));
  if (paths.length < 2) return [];

  const canonical = readFileSync(paths[0], 'utf8');
  return paths.slice(1).flatMap((path) =>
    readFileSync(path, 'utf8') === canonical
      ? []
      : [{
          rule: 'contract-drift',
          message: 'The repository brand contract has drifted from the canonical contract.',
          path: relative(repositoryRoot, path).split(sep).join('/'),
          line: 1,
          value: '',
        }]);
}

export function scanRepository(repositoryRoot = DEFAULT_REPOSITORY_ROOT) {
  const config = loadConfig(repositoryRoot);
  const files = [];

  for (const sourceRoot of config.sourceRoots) {
    const root = resolve(repositoryRoot, sourceRoot.path);
    if (!existsSync(root)) continue;
    for (const entry of sourceRoot.entries) {
      files.push(...listFiles(resolve(root, entry), config));
    }
  }

  const uniqueFiles = [...new Set(files)];
  const violations = [
    ...checkContractMirrors(repositoryRoot, config),
    ...uniqueFiles.flatMap((path) => scanFile(path, repositoryRoot, config)),
  ];

  return { files: uniqueFiles.length, violations };
}

function main() {
  const repositoryRoot = process.argv[2] ? resolve(process.argv[2]) : DEFAULT_REPOSITORY_ROOT;
  const result = scanRepository(repositoryRoot);

  if (result.violations.length > 0) {
    console.error(`MIDNAT brand contract failed with ${result.violations.length} violation(s):`);
    for (const violation of result.violations) {
      const sample = violation.value.replace(/\s+/g, ' ').trim().slice(0, 180);
      console.error(`${violation.path}:${violation.line} [${violation.rule}] ${violation.message}${sample ? ` Text: ${JSON.stringify(sample)}` : ''}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`MIDNAT brand contract passed across ${result.files} public source file(s).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}