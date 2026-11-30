import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Application, ReflectionKind } from 'typedoc';
import { renderApiCard, runtimeSurface } from '../lib/api-card.mjs';
import { cardBudget, parseMarkdown } from '../lib/agent-docs.mjs';

const directory = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const app = await Application.bootstrapWithPlugins({ options: resolve(directory, 'typedoc.json') });
const project = await app.convert();
assert(project);
const tasks = JSON.parse(readFileSync(resolve(directory, 'api-card-tasks.json'), 'utf8'));

test('the card covers the runtime surface, links every task, and fits the budget', () => {
  const names = runtimeSurface(project).map(item => item.name);
  for (const name of ['DiBag.createBuilder', 'builder.withServices', 'builder.withCollectionContribution', 'container.close', 'DiBagCloseCancelledError']) assert(names.includes(name), name);
  const markdown = renderApiCard(project, tasks);
  assert.match(markdown, /\| Replace services for a test \| \[`container\.createIndependentContainer\(replacedServiceKeys, replacementProviders\)`\]/);
  assert.doesNotMatch(markdown, /\| Replace services for a test \| \[`container\.createIndependentContainer\(options\?\)`\]/);
  const { headings } = parseMarkdown(markdown);
  const ids = new Set(headings.map(heading => heading.id));
  for (const [, id] of markdown.matchAll(/\]\(#([^)]+)\)/g)) assert(ids.has(id), `task link #${id}`);
  assert(markdown.replace(/\n$/, '').split('\n').length <= cardBudget);
  assert.match(markdown, /Code: \[`DI_BAG_CLOSE_TIMEOUT`\]\(errors\.md#di-bag-close-timeout\), \[`DI_BAG_CLOSE_ABORTED`\]/);
});

test('provider-source API card contains only final task calls', () => {
  const card = renderApiCard(project, tasks);
  for (const name of ['DiBag.createProvider', 'DiBag.createProviderFromFunction', 'DiBag.createProviderFromClass', 'DiBag.createProviderFromPlugin', 'DiBag.createToken']) {
    assert.match(card, new RegExp(name.replace('.', '\\.')));
  }
  for (const name of ['DiBag.fromFactory', 'DiBag.fromSyncFactory', 'DiBag.fromAsyncFactory', 'DiBag.fromFunction', 'DiBag.fromClass', 'DiBag.fromPlugin', 'DiBag.token']) {
    assert.doesNotMatch(card, new RegExp(name.replace('.', '\\.')));
  }
  for (const title of [
    'DiBag.createProvider(factory, options)',
    'DiBag.createProviderFromFunction(options)',
    'DiBag.createProviderFromClass(options)',
    'DiBag.createProviderFromPlugin(options)',
    'DiBag.createToken(symbol)',
  ]) assert.ok(card.includes(`### \`${title}\``), `missing call title: ${title}`);
});

test('provider facade bags are classified in the DiBag facade group with examples', () => {
  const entries = runtimeSurface(project).filter(item => item.group === 'DiBag facade' && item.name.startsWith('DiBag.providerWith'));
  assert.deepEqual(entries.map(item => item.name), [
    'DiBag.providerWithDisposal',
    'DiBag.providerWithLifetime',
    'DiBag.providerWithRegistrationMetadata',
    'DiBag.providerWithAcquisitionMetadata',
    'DiBag.providerWithTransformedService',
  ]);
  assert(entries.every(item => item.examples.length > 0));
});

test('the lifetime card includes its default while unrelated calls keep one sentence', () => {
  const facade = project.children.find(child => child.name === 'index').children.find(child => child.name === 'DiBagApi');
  const start = facade.children.find(child => child.name === 'createBuilder');
  const original = start.comment.summary;
  try {
    start.comment.summary = [...original, { kind: 'text', text: ' Synthetic second sentence.' }];
    const card = renderApiCard(project, tasks);
    assert.match(card, /Return a provider with singleton, scoped, or transient caching\. Providers are scoped per container by default; mark shared clients singleton when none of their dependencies are scoped\./);
    assert.match(card, /Begin an empty immutable graph; `buildContainer` creates its owning container, `buildModule` seals a reusable module\./);
    assert.doesNotMatch(card, /Synthetic second sentence\./);
  } finally {
    start.comment.summary = original;
  }
});

test('the card refuses a runtime call without an @example', () => {
  const container = project.children.find(child => child.name === 'index').children.find(child => child.name === 'DiBagContainer');
  const close = container.children.find(child => child.name === 'close');
  const comments = close.signatures.map(signature => signature.comment);
  const saved = comments.map(comment => comment?.blockTags);
  try {
    for (const comment of comments) if (comment) comment.blockTags = comment.blockTags.filter(tag => tag.tag !== '@example');
    assert.throws(() => renderApiCard(project, tasks), /container\.close: add an @example/);
  } finally { comments.forEach((comment, index) => { if (comment) comment.blockTags = saved[index]; }); }
});

test('the task table maps each task to exactly one known call', () => {
  assert.throws(() => renderApiCard(project, [{ task: 'Resolve', call: 'container.get' }]), /"Resolve" names unknown call container\.get/);
  assert.throws(() => renderApiCard(project, [{ task: 'Replace for a test', call: ['container.createIndependentContainer', 'builder.withReplacedService'] }]), /needs a task and exactly one call/);
});

test('requirement renaming has one task and a documented runtime call', () => {
  assert.equal(tasks.filter(task => task.call === 'module.withRenamedRequirement').length, 1);
  const installIndex = tasks.findIndex(task => task.call === 'builder.withInstalledModules');
  assert.deepEqual(tasks[installIndex + 1], { task: 'Rename a module requirement', call: 'module.withRenamedRequirement' });
  const moduleEntries = runtimeSurface(project).filter(item => item.group === 'Module');
  assert.deepEqual(moduleEntries.map(item => item.name), ['module.moduleLabel', 'module.withRenamedExport', 'module.withRenamedRequirement']);
  moduleEntries.forEach(item => assert(item.examples.length > 0, item.name));
  assert.deepEqual(moduleEntries[2].codes, [
    'DI_BAG_INVALID_ARGUMENT', 'DI_BAG_UNKNOWN_SERVICE_KEY', 'DI_BAG_DUPLICATE_SERVICE_KEY',
  ]);
  assert.match(renderApiCard(project, tasks), /\| Rename a module requirement \| \[`module\.withRenamedRequirement\(options\)`\]\(#module-withrenamedrequirement\) \|/);
});

test('every public Module method is classified for the API card', () => {
  const included = new Set(['withRenamedExport', 'withRenamedRequirement']);
  const excluded = new Set();
  const accessors = new Set(['moduleLabel']);
  const module = project.children.find(child => child.name === 'index').children.find(child => child.name === 'DiBagModule');
  const reflected = module.children.filter(child => child.kind === ReflectionKind.Method).map(child => child.name);
  const reflectedAccessors = module.children.filter(child => child.kind === ReflectionKind.Accessor).map(child => child.name);
  const checkClassification = (names, accessorNames = reflectedAccessors) => {
    assert.deepEqual([...included].filter(name => excluded.has(name)), [], 'included and excluded Module methods must be disjoint');
    assert.deepEqual([...names].sort(), [...included, ...excluded].sort(), 'every reflected public Module method must be classified');
    assert.deepEqual([...accessorNames].sort(), [...accessors].sort(), 'every reflected public Module accessor must be listed');
    assert.deepEqual(runtimeSurface(project).filter(item => item.group === 'Module').map(item => item.name),
      [...[...accessors].map(name => `module.${name}`), ...[...included].map(name => `module.${name}`)]);
  };
  checkClassification(reflected);
  assert.throws(() => checkClassification([...reflected, 'withFutureMethod']), /every reflected public Module method must be classified/);
  assert.throws(() => checkClassification(reflected, [...reflectedAccessors, 'futureLabel']), /every reflected public Module accessor must be listed/);
});

test('the card lists module views, the module label, and the factory context', () => {
  const names = runtimeSurface(project).map(item => item.name);
  for (const name of ['module.withRenamedRequirement', 'module.withRenamedExport', 'module.moduleLabel', 'factoryContext.abortSignal', 'factoryContext.pushDisposer']) {
    assert(names.includes(name), name);
  }
  const card = renderApiCard(project, tasks);
  assert.ok(card.includes('### `module.moduleLabel` {#module-modulelabel}'), 'accessor title has no parentheses');
  assert.ok(card.includes('### `factoryContext.abortSignal` {#factorycontext-abortsignal}'), 'property title has no parentheses');
  assert.ok(card.includes('### `factoryContext.pushDisposer(disposer)` {#factorycontext-pushdisposer}'));
  assert.ok(card.includes('## Factory context {#factory-context}'));
  assert.ok(card.indexOf('## Module {#module}') < card.indexOf('## Container {#container}'));
  assert.ok(card.indexOf('## Container {#container}') < card.indexOf('## Factory context {#factory-context}'));
});

test('the task table covers inspection, renames, aliases, adapters, and factory-owned resources', () => {
  const card = renderApiCard(project, tasks);
  for (const [task, call] of [
    ['Inspect one service without resolving it', 'container.serviceSnapshot(serviceKey)'],
    ['Inspect every binding and module installation', 'container.graphSnapshot()'],
    ['Rename a module export', 'module.withRenamedExport(options)'],
    ['Read the label a module was sealed with', 'module.moduleLabel'],
    ['Replace a provider in a builder', 'builder.withReplacedService(serviceKey, provider)'],
    ['Give a service a second name', 'builder.withServiceAlias(options)'],
    ['Register the service of a typed token', 'builder.withTokenService(token, provider)'],
    ['Adapt a class to positional dependencies', 'DiBag.createProviderFromClass(options)'],
    ['Adapt a positional function', 'DiBag.createProviderFromFunction(options)'],
    ['Own a resource acquired inside a factory', 'factoryContext.pushDisposer(disposer)'],
    ['Stop factory work when the container closes', 'factoryContext.abortSignal'],
  ]) assert.ok(card.includes(`| ${task} | [\`${call}\`]`), task);
});
