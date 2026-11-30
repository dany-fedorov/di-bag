import type { Container as DiBagContainer } from './di-bag';
import type { Module as DiBagModule } from './module';
import type { NeedConstraint, PublicRegistrations } from './module-types';
import type { Registrations } from './registration';

export { DiBag } from './di-bag';
export { DiBagDisposalError, DiBagCloseCancelledError, DiBagPluginValidationError, DiBagServiceReadinessError, DiBagServiceReadinessCancelledError } from './errors';
export type { DisposalFailure, CloseProgress, DiBagErrorCode, DiBagDiagnostic } from './errors';
export type { Container as DiBagContainer, Builder, DiBagApi, ConfigurationOptions } from './di-bag';
export type { Module as DiBagModule, ModuleOptions } from './module';

/** @deprecated Use {@link DiBagContainer} instead. */
export type Container<ServiceRegistrations extends Registrations, Constraints extends NeedConstraint = never> =
  DiBagContainer<ServiceRegistrations, Constraints>;

/** @deprecated Use {@link DiBagModule} instead. */
export type Module<
  ExportedServices extends object,
  RequiredServices extends object,
  Constraints extends NeedConstraint = never,
  PublicProviders extends Registrations = PublicRegistrations<ExportedServices>,
> = DiBagModule<ExportedServices, RequiredServices, Constraints, PublicProviders>;

export type { CompositionReport } from './composition-report';
export type { ModuleExportedServices, ModuleRequiredServices, ModuleConstraints, ModuleSealedConstraints, SealedConstraints, PublicProviders, ModulePublicProviders, Renamed } from './module-types';
export type { ProviderOrFactory } from './registration';
export type { Provider, ProviderFactory, ProviderGraphContract, ProviderOutput, ProviderAcquiredValue, ProviderNamedDependencies, ProviderRegistrationMetadata, ProviderAcquisitionMetadata, ProviderRequiredTokens, ProviderOptionalTokens, ProviderCollectionTokens } from './provider';
export type { FactoryReturnKind, RuntimeOptions } from './acquisition-mode';
export type { Lifetime } from './lifetime';
export type { FactoryContext, ContextualFactory, DisposerContext } from './acquisition-context';
export type { CloseOptions, EnsureServicesReadyOptions } from './startup';
export type { CreateChildContainerOptions, CreateIndependentContainerOptions, DisjointChildContainerSelection, UnsharedAliases, ScopedAliases, SharedAliasProviders } from './scope-types';
export type { CollectionItem, CollectionToken, CollectionTokenBase, Token, TokenBase, TokenKey, TokenKind, TokenService } from './tokens';
export type { CollectionTokenMember, SingleServiceTokenMember, TokenBinding, TokenMember, TokenDependencyContract, SelectionKey } from './token-types';
export type { ReboundProviders, ReboundSelection } from './types';
export type { CanonicalLifetime, ChildReplacementAdmission, CheckedChildContainerLifetimes, CheckedLifetimes, LifetimeObligation, Reach } from './lifetime-types';
export type { DiBagPolicy } from './types';
export type { CheckDependencyCompatibility, CheckDependencyCompleteness, RegistrationEntries, OverrideFactoryContext, RegistrationsFromEntries, OverrideRegistrations, Overrides, ServicesOf, SelectedRegistrations, Selection } from './types';
export type { Presence, AcquisitionMetadataPresence, AcquisitionSnapshot, RegistrationSnapshot, BindingSnapshot, ModuleInstallationSnapshot, GraphSnapshot } from './inspection';
export type { AcquisitionTiming, AcquisitionTimingSnapshot, AcquisitionTimingTotals, ModuleAcquisitionTimingTotals } from './inspection';
export type { PositionalFactoryArguments, PositionalFactoryFunction } from './composition';
export type { OptionalDependency, LazyDependency, DependencyReference } from './dependency-references';
export type { PluginOutputValidator, PluginProvider } from './plugins';
export type { CreateProviderFromPlugin, CreateProviderFromPluginOptions, PluginReturnKind } from './plugins';

export type { AliasRegistration, AliasEntries, AliasOutput } from './alias-types';

export type { Contribution, ContributionConstraint, ModuleContributions, ModuleContributionConstraints } from './contribution-types';
export type { BuilderWithCollectionContribution } from './contribution-types';
export type { BuilderBuildModule, BuilderWithInstalledModules, BuilderWithReplacedService, BuilderWithServiceAlias, BuilderWithServices, BuilderWithTokenService } from './builder-method-types';

export type { LifecycleEvent, LifecycleObserver, ObserverFailure, ObserverCallback, ObserverErrorCallback, ContainerEventFields, AcquisitionEventFields } from './observers';
