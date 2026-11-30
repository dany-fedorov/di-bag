import type { AcquisitionTiming, AcquisitionTimingSnapshot, AcquisitionTimingTotals, ModuleInstallationSnapshot } from './inspection';

type CompletedTiming = AcquisitionTiming & { readonly acquisitionDurationWithDependenciesMs: number };
type TimingRelationships = { hasRetiredEdges: boolean };

class TimingTotals {
  private active = 0;
  private startedAt = 0;
  private busyDurationMs = 0;
  private exclusiveDurationMs = 0;

  start(now: number): void {
    if (this.active++ === 0) this.startedAt = now;
  }

  finish(now: number, exclusiveDurationMs: number): void {
    if (--this.active === 0) this.busyDurationMs += now - this.startedAt;
    this.exclusiveDurationMs += exclusiveDurationMs;
  }

  snapshot(now: number): AcquisitionTimingTotals {
    return Object.freeze({
      busyDurationMs: this.busyDurationMs + (this.active ? now - this.startedAt : 0),
      totalAcquisitionDurationExcludingDependenciesMs: this.exclusiveDurationMs,
    });
  }
}

/** Records only timings and timing links, independently of service values and Promise identity. */
export class AcquisitionTimingRecord {
  private dependencies: Map<AcquisitionTimingRecord, number> | undefined;
  private consumers: Set<AcquisitionTimingRecord> | undefined;
  private pendingDependencies: Set<AcquisitionTimingRecord> | undefined;
  private latestDependencyEnd = 0;
  private finishedAt: number | undefined;
  private completedAt: number | undefined;
  private timing: AcquisitionTiming | undefined;
  private onComplete: ((timing: CompletedTiming) => void) | undefined;

  constructor(
    private readonly startedAt: number,
    private readonly containerTotals: TimingTotals,
    private readonly moduleTotals: TimingTotals | undefined,
    private readonly relationships: TimingRelationships,
  ) {
    containerTotals.start(startedAt);
    moduleTotals?.start(startedAt);
  }

  readDependency(dependency: AcquisitionTimingRecord | undefined, source: 'new' | 'cached'): void {
    if (!dependency || this.finishedAt !== undefined || dependency.finishedAt !== undefined) return;
    const dependencies = this.dependencies ??= new Map();
    if (dependencies.has(dependency)) return;
    dependencies.set(dependency, source === 'new' ? dependency.startedAt : performance.now());
    (dependency.consumers ??= new Set()).add(this);
    (this.pendingDependencies ??= new Set()).add(dependency);
  }

  snapshot(): AcquisitionTiming | undefined { return this.timing; }

  finish(now: number, outcome: 'ready' | 'failed', onComplete?: (timing: CompletedTiming) => void): void {
    this.finishedAt = now;
    const duration = now - this.startedAt;
    const exclusiveDuration = Math.max(0, duration - this.dependencyDuration(now));
    this.timing = Object.freeze({
      acquisitionDurationMs: duration,
      acquisitionDurationExcludingDependenciesMs: exclusiveDuration,
    });
    this.dependencies = undefined;
    this.containerTotals.finish(now, exclusiveDuration);
    this.moduleTotals?.finish(now, exclusiveDuration);
    this.onComplete = onComplete;
    // Runtime retirement drops incoming edges to a failed acquisition. Timing
    // keeps its pending dependency work, so later legal reads can form a cycle.
    if (outcome === 'failed' && this.pendingDependencies?.size && this.consumers?.size) {
      this.relationships.hasRetiredEdges = true;
    }
    this.complete();
  }

  private dependencyDuration(now: number): number {
    if (!this.dependencies) return 0;
    let duration = 0;
    let coveredUntil = this.startedAt;
    // First reads enter the map in monotonic time order.
    for (const [dependency, readAt] of this.dependencies) {
      // Every tracked read joins an in-flight acquisition. The dependency and
      // anything it reads form a continuous interval until the last settlement.
      const settledAt = dependency.completedAt
        ?? (this.relationships.hasRetiredEdges ? dependency.latestSettlement(this) : undefined);
      const end = Math.min(settledAt ?? now, now);
      duration += Math.max(0, end - Math.max(readAt, coveredUntil));
      coveredUntil = Math.max(coveredUntil, end);
    }
    return duration;
  }

  private complete(): void {
    // A detached chain can finish at once. Propagate iteratively and release
    // each subscription as soon as its timing is delivered.
    const ready: AcquisitionTimingRecord[] = [this];
    let record: AcquisitionTimingRecord | undefined;
    while ((record = ready.pop())) {
      if (record.completedAt !== undefined || record.finishedAt === undefined) continue;
      const finishedAt = record.pendingDependencies?.size
        ? record.relationships.hasRetiredEdges ? record.latestSettlement() : undefined
        : Math.max(record.finishedAt, record.latestDependencyEnd);
      if (finishedAt === undefined) continue;
      record.completedAt = finishedAt;
      const timing = Object.freeze({ ...record.timing!, acquisitionDurationWithDependenciesMs: finishedAt - record.startedAt });
      record.timing = timing;
      record.onComplete?.(timing);
      record.onComplete = undefined;
      for (const dependency of record.pendingDependencies ?? []) dependency.consumers?.delete(record);
      record.pendingDependencies = undefined;
      for (const consumer of record.consumers ?? []) {
        consumer.latestDependencyEnd = Math.max(consumer.latestDependencyEnd, finishedAt);
        consumer.pendingDependencies?.delete(record);
        if (consumer.finishedAt !== undefined) ready.push(consumer);
      }
      record.consumers = undefined;
    }
  }

  /** Inspect outstanding work when the timing graph can outlive a runtime edge. */
  private latestSettlement(excluding?: AcquisitionTimingRecord): number | undefined {
    const seen = new Set(excluding ? [excluding] : []);
    const dependencies: AcquisitionTimingRecord[] = [this];
    let latest = this.startedAt;
    let record: AcquisitionTimingRecord | undefined;
    while ((record = dependencies.pop())) {
      if (seen.has(record)) continue;
      seen.add(record);
      if (record.finishedAt === undefined) return undefined;
      latest = Math.max(latest, record.finishedAt, record.latestDependencyEnd);
      for (const dependency of record.pendingDependencies ?? []) dependencies.push(dependency);
    }
    return latest;
  }
}

/** The actual owning scope accounts for each attempt once. */
export class ScopeAcquisitionTiming {
  private readonly container = new TimingTotals();
  private readonly modules = new Map<symbol, TimingTotals>();
  private readonly relationships: TimingRelationships;

  constructor(parent?: ScopeAcquisitionTiming) {
    this.relationships = parent?.relationships ?? { hasRetiredEdges: false };
  }

  start(moduleInstallationId: symbol | undefined): AcquisitionTimingRecord {
    const now = performance.now();
    let moduleTotals: TimingTotals | undefined;
    if (moduleInstallationId !== undefined) {
      moduleTotals = this.modules.get(moduleInstallationId);
      if (!moduleTotals) this.modules.set(moduleInstallationId, moduleTotals = new TimingTotals());
    }
    return new AcquisitionTimingRecord(now, this.container, moduleTotals, this.relationships);
  }

  snapshot(containerId: symbol, installations: readonly ModuleInstallationSnapshot[]): AcquisitionTimingSnapshot {
    const now = performance.now();
    const empty = Object.freeze({ busyDurationMs: 0, totalAcquisitionDurationExcludingDependenciesMs: 0 });
    return Object.freeze({
      containerId,
      container: this.container.snapshot(now),
      modules: Object.freeze(installations.map(({ installationId, moduleLabel }) => Object.freeze({
        moduleInstallationId: installationId, moduleLabel, ...(this.modules.get(installationId)?.snapshot(now) ?? empty),
      }))),
    });
  }
}
