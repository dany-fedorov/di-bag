import { afterEach, expect, spyOn, test } from 'bun:test';
import { DiBag, type LifecycleEvent } from '../src';

let restoreClock: (() => void) | undefined;
afterEach(() => restoreClock?.());

function clock() {
  let now = 0;
  const spy = spyOn(performance, 'now').mockImplementation(() => now);
  restoreClock = () => spy.mockRestore();
  return (time: number) => { now = time; };
}

function timingEvents() {
  const events: LifecycleEvent[] = [];
  const timed = DiBag.withConfiguration({ trackAcquisitionTiming: true, lifecycleObservers: [{
    onLifecycleEvent: event => events.push(event),
    onObserverFailure: failure => { throw failure.error; },
  }] });
  return { timed, events };
}

const flush = () => new Promise<void>(resolve => queueMicrotask(resolve));

function measured(duration: number, exclusive: number, withDependencies?: number) {
  return {
    acquisitionDurationMs: duration,
    acquisitionDurationExcludingDependenciesMs: exclusive,
    ...(withDependencies === undefined ? {} : { acquisitionDurationWithDependenciesMs: withDependencies }),
  };
}

function totals(busy: number, exclusive: number) {
  return { busyDurationMs: busy, totalAcquisitionDurationExcludingDependenciesMs: exclusive };
}

test('timing is opt-in and measures synchronous nesting without charging ready reuse', async () => {
  const at = clock();
  const disabled = DiBag.createBuilder().withServices({ value: () => 1 }).buildContainer();
  expect(disabled.resolve('value')).toBe(1);
  expect(disabled.serviceSnapshot('value').acquisitions[0]?.timing).toBeUndefined();
  expect(disabled.acquisitionTimingSnapshot()).toBeUndefined();
  await disabled.close();

  const timed = DiBag.withConfiguration({ trackAcquisitionTiming: true }).withConfiguration({});
  const bag = timed.createBuilder().withServices({
    dependency: () => { at(8); return 1; },
    cold: (deps: { dependency: number }) => { at(3); const value = deps.dependency; at(12); return value; },
    warm: (deps: { dependency: number }) => { at(17); return deps.dependency; },
  }).buildContainer();
  try {
    expect(bag.acquisitionTimingSnapshot()?.container).toEqual(totals(0, 0));
    expect(bag.resolve('cold')).toBe(1);
    expect(bag.serviceSnapshot('cold').acquisitions[0]?.timing).toEqual(measured(12, 7, 12));
    expect(bag.serviceSnapshot('dependency').acquisitions[0]?.timing).toEqual(measured(5, 5, 5));
    expect(bag.resolve('warm')).toBe(1);
    expect(bag.serviceSnapshot('warm').acquisitions[0]?.timing).toEqual(measured(5, 5, 5));
    expect(bag.acquisitionTimingSnapshot()?.container).toEqual(totals(17, 17));
  } finally { await bag.close(); }
});

test('ready reports before detached transitive acquisition settles and preserves promise identity', async () => {
  const at = clock();
  const { timed, events } = timingEvents();
  const leaf = Promise.withResolvers<number>();
  const beginMiddle = Promise.withResolvers<void>();
  const bag = timed.createBuilder().withServices({
    leaf: timed.createProvider(() => leaf.promise, { factoryReturnKind: 'native-promise' }),
    middle: async (deps: { leaf: Promise<number> }) => { await beginMiddle.promise; void deps.leaf; return 1; },
    root: (deps: { middle: Promise<number> }) => { at(2); void deps.middle; at(5); return 2; },
  }).buildContainer();
  try {
    expect(bag.resolve('root')).toBe(2);
    const root = bag.serviceSnapshot('root');
    expect(root.acquisitions[0]?.timing).toEqual(measured(5, 2));
    await flush();
    expect(events.some(event => event.kind === 'acquisition-ready' && event.bindingLabel === 'root')).toBe(true);
    expect(events.some(event => event.kind === 'acquisition-timing-completed' && event.bindingLabel === 'root')).toBe(false);
    at(10);
    beginMiddle.resolve();
    await bag.resolve('middle');
    expect(bag.resolve('leaf')).toBe(leaf.promise);
    at(40);
    leaf.resolve(3);
    await leaf.promise;
    await flush();
    expect(root.acquisitions[0]?.timing).toEqual(measured(5, 2));
    expect(bag.serviceSnapshot('root').acquisitions[0]?.timing).toEqual(measured(5, 2, 40));
    expect(events.find(event => event.kind === 'acquisition-timing-completed' && event.bindingLabel === 'root'))
      .toMatchObject({ acquisitionId: root.acquisitions[0]?.acquisitionId, bindingId: root.bindingId, outcome: 'ready', timing: measured(5, 2, 40) });
  } finally {
    beginMiddle.resolve();
    leaf.resolve(3);
    await bag.close();
  }
});

test('overlap is counted once and a pending cached dependency is timed from the first read', async () => {
  const at = clock();
  const timed = DiBag.withConfiguration({ trackAcquisitionTiming: true });
  const left = Promise.withResolvers<number>();
  const right = Promise.withResolvers<number>();
  const bag = timed.createBuilder().withServices({
    left: () => left.promise,
    right: () => right.promise,
    root: async (deps: { left: Promise<number>; right: Promise<number> }) => {
      at(8);
      const first = deps.left;
      at(10);
      const second = deps.right;
      const both = await Promise.all([first, second, deps.left]);
      at(55);
      return both[0] + both[1];
    },
  }).buildContainer();
  try {
    at(2);
    expect(bag.resolve('left')).toBe(left.promise);
    at(5);
    const result = bag.resolve('root');
    at(25);
    left.resolve(2);
    await left.promise;
    expect(bag.acquisitionTimingSnapshot()?.container).toEqual(totals(23, 23));
    at(50);
    right.resolve(3);
    expect(await result).toBe(5);
    expect(bag.serviceSnapshot('root').acquisitions[0]?.timing).toEqual(measured(50, 8, 50));
    expect(bag.acquisitionTimingSnapshot()?.container).toEqual(totals(53, 71));
  } finally {
    left.resolve(2);
    right.resolve(3);
    await bag.close();
  }
});

test('a shared singleton counts only for its owner and nested installations keep distinct totals', async () => {
  const at = clock();
  const advance = (milliseconds: number) => at(performance.now() + milliseconds);
  const { timed, events } = timingEvents();
  const inner = DiBag.createBuilder().withServices({
    singleton: DiBag.providerWithLifetime({ provider: () => { advance(5); return 1; }, lifetime: 'singleton:one-per-container-tree' }),
  }).buildModule({ exportedServiceKeys: ['singleton'], moduleLabel: 'inner' });
  const outer = DiBag.createBuilder().withInstalledModules([inner]).withServices({
    service: (deps: { singleton: number }) => { advance(2); const value = deps.singleton; advance(3); return value; },
  }).buildModule({ exportedServiceKeys: ['service'], moduleLabel: 'outer' });
  const parent = timed.createBuilder().withInstalledModules([
    outer.withRenamedExport({ currentExportKey: 'service', newExportKey: 'left' }),
    outer.withRenamedExport({ currentExportKey: 'service', newExportKey: 'right' }),
  ]).buildContainer();
  const child = parent.createChildContainer();
  try {
    expect(child.resolve('left')).toBe(1);
    expect(child.resolve('right')).toBe(1);
    expect(child.resolve('left')).toBe(1);
    const parentTiming = parent.acquisitionTimingSnapshot()!;
    const childTiming = child.acquisitionTimingSnapshot()!;
    expect(parentTiming.container).toEqual(totals(10, 10));
    expect(childTiming.container).toEqual(totals(20, 10));
    expect(parentTiming.modules.map(({ moduleLabel, ...timing }) => [moduleLabel, timing.busyDurationMs])).toEqual([
      ['outer', 0], ['inner', 5], ['outer', 0], ['inner', 5],
    ]);
    expect(childTiming.modules.map(({ moduleLabel, ...timing }) => [moduleLabel, timing.busyDurationMs])).toEqual([
      ['outer', 10], ['inner', 0], ['outer', 10], ['inner', 0],
    ]);
    expect(new Set(childTiming.modules.map(module => module.moduleInstallationId)).size).toBe(4);
    await flush();
    const completed = events.filter(event => event.kind === 'acquisition-timing-completed');
    expect(completed.map(event => event.containerId)).toEqual([
      parentTiming.containerId, childTiming.containerId, parentTiming.containerId, childTiming.containerId,
    ]);
    expect(new Set(completed.map(event => event.moduleInstallationId)).size).toBe(4);
  } finally { await parent.close(); }
});

test('failure and retry each contribute telemetry and cumulative totals', async () => {
  const at = clock();
  const { timed, events } = timingEvents();
  const rejection = new Error('failed first attempt');
  const first = Promise.withResolvers<number>();
  let attempts = 0;
  const bag = timed.createBuilder().withServices({
    value: () => ++attempts === 1 ? first.promise : Promise.resolve(1),
  }).buildContainer();
  try {
    const result = bag.resolve('value');
    const failedId = bag.serviceSnapshot('value').acquisitions[0]?.acquisitionId;
    at(7);
    first.reject(rejection);
    await expect(result).rejects.toBe(rejection);
    expect(bag.serviceSnapshot('value').acquisitions).toEqual([]);
    at(15);
    const retry = bag.resolve('value');
    at(20);
    expect(await retry).toBe(1);
    await flush();
    const completed = events.filter(event => event.kind === 'acquisition-timing-completed');
    expect(completed.map(({ outcome, timing }) => [
      outcome, timing.acquisitionDurationMs, timing.acquisitionDurationExcludingDependenciesMs,
      timing.acquisitionDurationWithDependenciesMs,
    ])).toEqual([
      ['failed', 7, 7, 7], ['ready', 5, 5, 5],
    ]);
    expect(completed[0]?.acquisitionId).toBe(failedId);
    expect(completed[1]?.acquisitionId).not.toBe(failedId);
    expect(bag.acquisitionTimingSnapshot()?.container).toEqual(totals(12, 12));
  } finally { await bag.close(); }
});

test('derived facades can disable tracking and lazy reads after readiness get separate timing', async () => {
  const at = clock();
  const { timed, events } = timingEvents();
  const disabled = timed.withConfiguration({ trackAcquisitionTiming: false }).createBuilder().withServices({ value: () => 1 }).buildContainer();
  expect(disabled.resolve('value')).toBe(1);
  expect(disabled.acquisitionTimingSnapshot()).toBeUndefined();
  await disabled.close();
  await flush();
  expect(events.some(event => event.kind === 'acquisition-timing-completed')).toBe(false);

  const leafKey = Symbol('leaf');
  const leaf = timed.createToken(leafKey).forService<number>();
  const bag = timed.createBuilder().withTokenService(leaf, () => { at(15); return 1; }).withServices({
    lazy: timed.createProviderFromFunction({ dependencies: [timed.lazy(leaf)], factoryFunction: read => { at(3); return read; } }),
  }).buildContainer();
  try {
    const read = bag.resolve('lazy');
    at(10);
    expect(read()).toBe(1);
    expect(bag.serviceSnapshot('lazy').acquisitions[0]?.timing).toEqual(measured(3, 3, 3));
    expect(bag.serviceSnapshot(leaf).acquisitions[0]?.timing).toEqual(measured(5, 5, 5));
    expect(bag.acquisitionTimingSnapshot()?.container).toEqual(totals(8, 8));
  } finally { await bag.close(); }
});

test('cold dependency timing fully accounts for the child interval', async () => {
  let now = 0;
  const spy = spyOn(performance, 'now').mockImplementation(() => now++);
  restoreClock = () => spy.mockRestore();
  const bag = DiBag.withConfiguration({ trackAcquisitionTiming: true }).createBuilder().withServices({
    child: () => 1,
    parent: ({ child }: { child: number }) => child,
  }).buildContainer();
  try {
    expect(bag.resolve('parent')).toBe(1);
    const snapshot = bag.acquisitionTimingSnapshot()!.container;
    expect(snapshot.totalAcquisitionDurationExcludingDependenciesMs).toBe(snapshot.busyDurationMs);
  } finally { await bag.close(); }
});

test('timing completes after a failed edge retires even when later reads connect its dependencies back to the consumer', async () => {
  const at = clock();
  const { timed, events } = timingEvents();
  const finishRoot = Promise.withResolvers<void>();
  const readRoot = Promise.withResolvers<void>();
  const finishTail = Promise.withResolvers<number>();
  const bag = timed.createBuilder().withServices({
    root: async (deps: { failed: Promise<number>; tail: Promise<number> }) => {
      at(1);
      void deps.failed;
      await finishRoot.promise;
      void deps.tail;
      return 1;
    },
    failed: async (deps: { detached: Promise<number> }): Promise<number> => {
      at(3);
      void deps.detached;
      at(5);
      throw new Error('failed');
    },
    detached: async (deps: { root: Promise<number> }) => {
      await readRoot.promise;
      void deps.root;
      return 2;
    },
    tail: () => finishTail.promise,
  }).buildContainer();
  try {
    const root = bag.resolve('root');
    await flush();
    expect(bag.serviceSnapshot('failed').acquisitions).toEqual([]);
    at(10);
    readRoot.resolve();
    expect(await bag.resolve('detached')).toBe(2);
    at(20);
    finishRoot.resolve();
    expect(await root).toBe(1);
    expect(bag.serviceSnapshot('root').acquisitions[0]?.timing).toEqual(measured(20, 11));
    at(35);
    finishTail.resolve(3);
    await finishTail.promise;
    await flush();
    expect(bag.serviceSnapshot('root').acquisitions[0]?.timing).toEqual(measured(20, 11, 35));
    const completed = events.filter(event => event.kind === 'acquisition-timing-completed');
    expect(completed.find(event => event.bindingLabel === 'failed')).toMatchObject({ outcome: 'failed', timing: measured(4, 2, 34) });
    expect(completed.find(event => event.bindingLabel === 'detached')).toMatchObject({ outcome: 'ready', timing: measured(7, 7, 32) });
  } finally {
    readRoot.resolve();
    finishRoot.resolve();
    finishTail.resolve(3);
    await bag.close();
  }
});
