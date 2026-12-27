import { Types } from 'mongoose';
import Organization, { IOrganization } from '../models/Organization.model';
import EmployerIntegrationConnection, {
  IEmployerIntegrationConnection,
  EmployerIntegrationType,
  EmployerIntegrationProvider,
  IEmployerIntegrationConnectionConfig,
} from '../models/EmployerIntegrationConnection.model';
import EmployerIntegrationEntityMapping from '../models/EmployerIntegrationEntityMapping.model';
import EmployerIntegrationDelivery from '../models/EmployerIntegrationDelivery.model';
import { encryptSecret, generateWebhookSigningSecret } from '../utils/integrationSecretEncryption';
import { assertSafeOutboundUrl } from '../utils/ssrfSafeUrl';
import { getATSProvider } from '../integrations/EmployerATSProvider';
import { getCalendarProvider } from '../integrations/CalendarProvider';
import { OrganizationType, OrganizationStatus } from '../constants/organization';
import { OrganizationMemberRole } from '../constants/organizationMember';
import { OrganizationPermission, hasOrganizationPermission } from '../constants/organizationPermissions';
import { ApiError } from '../utils/ApiError';
import { OrganizationProvisioningAudit } from '../models/OrganizationProvisioningAudit.model';

const CONNECTION_VERSION = 'employer-integration-v1';
const TYPES: EmployerIntegrationType[] = ['webhook', 'ats', 'calendar'];
const PROVIDERS: EmployerIntegrationProvider[] = [
  'generic',
  'greenhouse',
  'lever',
  'workday',
  'google_calendar',
  'microsoft_calendar',
  'custom',
];
const MAX_EVENT_TYPES = 20;

export interface IntegrationConnectionInput {
  type: EmployerIntegrationType;
  provider: EmployerIntegrationProvider;
  name: string;
  config?: { baseUrl?: string; externalAccountId?: string; calendarId?: string; enabledEventTypes?: string[] };
  /** Only meaningful for a `webhook`/`generic` (or `ats`/`custom`) connection — a NEW signing secret is generated server-side; the caller may never set the secret value itself. */
  regenerateSecret?: boolean;
}

/**
 * Organization-scoped, provider-neutral integration connection CRUD (31D)
 * — company organizations only, exact tenant scoping on every query. A
 * webhook signing secret is returned in PLAINTEXT to the caller ONLY on
 * the exact call that generates/regenerates it — never persisted in
 * plaintext, never included in any other response.
 */
export class EmployerIntegrationConnectionService {
  /** POST .../integrations — requires ORGANIZATION_UPDATE. */
  async createConnection(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    membershipId: string,
    input: IntegrationConnectionInput
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);

    const normalized = await this.validateInput(input);

    // QA-BL-420 (approved policy): disabling a connection is an organization-level block for that provider. A new
    // connection for a provider that already has a disabled connection in this organization is refused until the
    // disabled one is re-enabled through the validated, audited enable action (or removed).
    // A DISCONNECTED connection (QA-BL-442) is retired and never blocks.
    await this.assertProviderNotDisabled(organization, input.provider);

    const generatesSecret = this.isWebhookCapable(input.type, input.provider) && Boolean(normalized.config.baseUrl);

    let plaintextSecret: string | undefined;
    let secretConfigEncrypted: string | undefined;
    if (generatesSecret) {
      plaintextSecret = generateWebhookSigningSecret();
      secretConfigEncrypted = encryptSecret(plaintextSecret);
    }

    const doc = await EmployerIntegrationConnection.create({
      organizationId: organization._id,
      type: input.type,
      provider: input.provider,
      name: normalized.name,
      status: 'active',
      config: normalized.config,
      secretConfigEncrypted,
      connectionVersion: CONNECTION_VERSION,
      createdByMembershipId: membershipId,
    });

    const detail = await this.toDetail(doc);
    return plaintextSecret ? { ...detail, signingSecret: plaintextSecret } : detail;
  }

  /** GET .../integrations — requires ORGANIZATION_VIEW. */
  async listConnections(organizationId: string, actingRole: OrganizationMemberRole): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_VIEW);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);

    const connections = await EmployerIntegrationConnection.find({ organizationId: organization._id }).sort({ createdAt: -1 });
    return { connections: await Promise.all(connections.map((c) => this.toDetail(c))) };
  }

  /** GET .../integrations/:connectionId — requires ORGANIZATION_VIEW. */
  async getConnection(organizationId: string, actingRole: OrganizationMemberRole, connectionId: string): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_VIEW);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);

    const connection = await this.findConnection(organization, connectionId);
    return this.toDetail(connection);
  }

  /** PATCH .../integrations/:connectionId — requires ORGANIZATION_UPDATE. */
  async updateConnection(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    membershipId: string,
    connectionId: string,
    input: Partial<IntegrationConnectionInput>
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);

    const connection = await this.findConnection(organization, connectionId);
    this.assertNotDisconnected(connection);

    const merged: IntegrationConnectionInput = {
      type: connection.type,
      provider: connection.provider,
      name: input.name ?? connection.name,
      config: input.config ?? connection.config,
    };
    const normalized = await this.validateInput(merged);

    connection.name = normalized.name;
    connection.config = normalized.config;
    connection.updatedByMembershipId = new Types.ObjectId(membershipId);

    let plaintextSecret: string | undefined;
    if (input.regenerateSecret && this.isWebhookCapable(connection.type, connection.provider) && normalized.config.baseUrl) {
      plaintextSecret = generateWebhookSigningSecret();
      connection.secretConfigEncrypted = encryptSecret(plaintextSecret);
    }

    await connection.save();
    const detail = await this.toDetail(connection);
    return plaintextSecret ? { ...detail, signingSecret: plaintextSecret } : detail;
  }

  /** POST .../integrations/:connectionId/disable — requires ORGANIZATION_UPDATE. */
  async disableConnection(organizationId: string, actingRole: OrganizationMemberRole, connectionId: string): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);

    const connection = await this.findConnection(organization, connectionId);
    this.assertNotDisconnected(connection);
    connection.status = 'disabled';
    await connection.save();
    return this.toDetail(connection);
  }

  /**
   * POST .../integrations/:connectionId/validate — requires
   * ORGANIZATION_UPDATE. Never fakes connectivity — delegates to the exact
   * provider adapter, which honestly reports `not_configured` /
   * `provider_not_implemented` for everything not genuinely supported yet.
   */
  async validateConnection(organizationId: string, actingRole: OrganizationMemberRole, connectionId: string): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);

    const connection = await this.findConnection(organization, connectionId);

    const { available, reason } = await this.probe(connection);

    // QA-BL-099: validation reports availability; it never re-enables a disabled connection (re-enabling is an
    // explicit action). The status write is conditional in the database on the connection not being disabled, so a
    // disable that lands while the probe runs is never overwritten either.
    const validatedAt = new Date();
    const health = available ? { $set: { lastValidatedAt: validatedAt }, $unset: { lastError: 1 } } : { $set: { lastValidatedAt: validatedAt, lastError: reason?.trim().slice(0, 500) } };
    await EmployerIntegrationConnection.updateOne({ _id: connection._id, organizationId: organization._id }, health);
    await EmployerIntegrationConnection.updateOne(
      // QA-BL-442: nor reconnects a disconnected one (reconnect is its own validated, audited action).
      { _id: connection._id, organizationId: organization._id, status: { $nin: ['disabled', 'disconnected'] } },
      { $set: { status: available ? 'active' : 'error' } }
    );
    const updated = await this.findConnection(organization, connectionId);

    return { available, reason, ...(await this.toDetail(updated)) };
  }

  /**
   * POST .../integrations/:connectionId/enable — requires ORGANIZATION_UPDATE (QA-BL-099 follow-up, Phase 2D policy:
   * "Integration re-enablement must be authorized, validated and audited"). The ONLY way a disabled connection becomes
   * active again:
   *  - only a `disabled` connection can be enabled (409 INTEGRATION_NOT_DISABLED otherwise);
   *  - the exact same check as the validate endpoint runs first (SSRF-safe URL check / provider adapter) — a failed
   *    check is a 422 INTEGRATION_VALIDATION_FAILED and the connection stays disabled (the check itself is recorded on
   *    lastValidatedAt/lastError, as validate does);
   *  - the switch is a conditional update on `status: 'disabled'`, so of two concurrent enables (or an enable racing
   *    a disable that already landed and was re-applied) exactly one changes the status; the other gets 409;
   *  - every attempt that reaches the check writes an OrganizationProvisioningAudit row
   *    (`integration_connection_reenabled`) with actor, previous status and validation result: `pending` before the
   *    switch (the switch never happens without it), then `success` or `failed` with the outcome.
   */
  async enableConnection(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    membershipId: string,
    actorUserId: string | undefined,
    connectionId: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);

    const connection = await this.findConnection(organization, connectionId);
    const previousStatus = connection.status;
    if (previousStatus !== 'disabled') {
      throw new ApiError(409, 'Only a disabled integration connection can be enabled', undefined, 'INTEGRATION_NOT_DISABLED');
    }

    const probed = await this.probe(connection);
    const available = probed.available;
    const reason = probed.reason ?? (available ? 'ok' : 'validation_failed');
    const validatedAt = new Date();

    let auditId: Types.ObjectId;
    try {
      const audit = await OrganizationProvisioningAudit.create({
        action: 'integration_connection_reenabled',
        status: 'pending',
        actorUserId: actorUserId && Types.ObjectId.isValid(actorUserId) ? new Types.ObjectId(actorUserId) : undefined,
        organizationId: organization._id,
        metadata: {
          connectionId: connection._id.toString(),
          connectionType: connection.type,
          provider: connection.provider,
          actorMembershipId: membershipId,
          previousStatus,
          validation: { available, reason: reason.slice(0, 500), validatedAt },
        },
      });
      auditId = audit._id as Types.ObjectId;
    } catch (error) {
      console.error('[EmployerIntegrationConnectionService] Re-enable audit record could not be written; connection left disabled', error);
      throw new ApiError(500, 'The integration connection could not be enabled. Please try again.');
    }

    const finishAudit = async (status: 'success' | 'failed', outcome: string): Promise<void> => {
      try {
        await OrganizationProvisioningAudit.updateOne({ _id: auditId }, { $set: { status, 'metadata.outcome': outcome } });
      } catch (error) {
        console.error('[EmployerIntegrationConnectionService] Re-enable audit outcome could not be recorded', { auditId, status, outcome, error });
      }
    };

    if (!available) {
      await EmployerIntegrationConnection.updateOne(
        { _id: connection._id, organizationId: organization._id },
        { $set: { lastValidatedAt: validatedAt, lastError: reason.trim().slice(0, 500) } }
      );
      await finishAudit('failed', 'validation_failed');
      throw new ApiError(422, `Integration validation failed: ${reason}`, { available, reason }, 'INTEGRATION_VALIDATION_FAILED');
    }

    const enabled = await EmployerIntegrationConnection.findOneAndUpdate(
      { _id: connection._id, organizationId: organization._id, status: 'disabled' },
      {
        $set: { status: 'active', lastValidatedAt: validatedAt, updatedByMembershipId: new Types.ObjectId(membershipId) },
        $unset: { lastError: 1 },
      },
      { new: true }
    ).select('+secretConfigEncrypted');
    if (!enabled) {
      await finishAudit('failed', 'status_changed');
      throw new ApiError(409, 'The integration connection status was changed by another request. Refresh and try again.', undefined, 'INTEGRATION_STATUS_CHANGED');
    }

    await finishAudit('success', 'enabled');
    return { available, reason, previousStatus, ...(await this.toDetail(enabled)) };
  }

  /**
   * POST .../integrations/:connectionId/disconnect — requires ORGANIZATION_UPDATE, like enable/disable (QA-BL-442,
   * QA-6C2 approved policy: "authorized, audited integration disconnection ... securely removing obsolete
   * credentials"). Any connection that is not already disconnected can be disconnected:
   *  - the signing secret (`secretConfigEncrypted`) is UNSET and the provider configuration (endpoint URL, account and
   *    calendar ids, event filter — an endpoint URL can itself carry a token) is cleared in one conditional update, so
   *    nothing is recoverable through the API or the document afterwards;
   *  - the connection is kept as a `disconnected` record (who/when) so its deliveries and mappings keep their history;
   *    its still-pending deliveries are failed (they could never be signed again);
   *  - a disconnected connection never blocks creating a new connection for its provider (a disabled one does,
   *    QA-BL-420) and can be reconnected with fresh credentials (reconnectConnection);
   *  - audited as `integration_connection_disconnected` (`pending` before the change, then `success`/`failed`) with the
   *    actor, provider, previous status and whether a secret was removed — never the secret or the URL.
   */
  async disconnectConnection(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    membershipId: string,
    actorUserId: string | undefined,
    connectionId: string
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);

    const connection = await this.findConnection(organization, connectionId);
    const previousStatus = connection.status;
    if (previousStatus === 'disconnected') {
      throw new ApiError(409, 'This integration connection is already disconnected', undefined, 'INTEGRATION_ALREADY_DISCONNECTED');
    }
    const hadSigningSecret = Boolean(connection.secretConfigEncrypted);
    const config = (connection.config ?? {}) as IEmployerIntegrationConnectionConfig;
    const clearedConfigFields = (['baseUrl', 'calendarId', 'enabledEventTypes', 'externalAccountId'] as const).filter((key) => {
      const value = config[key];
      return value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0);
    });

    const { finish } = await this.beginConnectionAudit('integration_connection_disconnected', organization, connection, membershipId, actorUserId, {
      previousStatus,
      hadSigningSecret,
      clearedConfigFields,
    });

    const now = new Date();
    const disconnected = await EmployerIntegrationConnection.findOneAndUpdate(
      { _id: connection._id, organizationId: organization._id, status: previousStatus },
      {
        $set: {
          status: 'disconnected',
          config: {},
          disconnectedAt: now,
          disconnectedByMembershipId: new Types.ObjectId(membershipId),
          updatedByMembershipId: new Types.ObjectId(membershipId),
        },
        $unset: { secretConfigEncrypted: 1, lastError: 1, lastValidatedAt: 1 },
      },
      { new: true }
    ).select('+secretConfigEncrypted');
    if (!disconnected) {
      await finish('failed', 'status_changed');
      throw new ApiError(409, 'The integration connection status was changed by another request. Refresh and try again.', undefined, 'INTEGRATION_STATUS_CHANGED');
    }

    const failedDeliveries = await EmployerIntegrationDelivery.updateMany(
      { connectionId: connection._id, organizationId: organization._id, status: 'pending' },
      { $set: { status: 'failed', errorMessage: 'Connection was disconnected.' } }
    );
    await finish('success', 'disconnected', { failedPendingDeliveries: failedDeliveries.modifiedCount ?? 0 });
    return { previousStatus, ...(await this.toDetail(disconnected)) };
  }

  /**
   * POST .../integrations/:connectionId/reconnect — requires ORGANIZATION_UPDATE (QA-BL-442). Re-configures a
   * DISCONNECTED connection with fresh configuration and, for webhook-capable connections with an endpoint, a NEW
   * signing secret (returned once in this response, like create). The same check as validate/enable runs first on the
   * new configuration (422 INTEGRATION_VALIDATION_FAILED, the connection stays disconnected); the QA-BL-420 rule
   * applies as for create (409 INTEGRATION_PROVIDER_DISABLED while another connection for the provider is disabled);
   * the switch is conditional on `status: 'disconnected'` (409 INTEGRATION_STATUS_CHANGED); audited as
   * `integration_connection_reconnected`. Creating a brand-new connection for the provider is equally possible.
   */
  async reconnectConnection(
    organizationId: string,
    actingRole: OrganizationMemberRole,
    membershipId: string,
    actorUserId: string | undefined,
    connectionId: string,
    input: { name?: string; config?: IntegrationConnectionInput['config'] }
  ): Promise<Record<string, unknown>> {
    this.assertHasPermission(actingRole, OrganizationPermission.ORGANIZATION_UPDATE);
    const organization = await this.getOrganizationById(organizationId);
    this.assertIsCompany(organization);
    this.assertOrganizationMutable(organization);

    const connection = await this.findConnection(organization, connectionId);
    if (connection.status !== 'disconnected') {
      throw new ApiError(409, 'Only a disconnected integration connection can be reconnected', undefined, 'INTEGRATION_NOT_DISCONNECTED');
    }
    await this.assertProviderNotDisabled(organization, connection.provider);

    const normalized = await this.validateInput({
      type: connection.type,
      provider: connection.provider,
      name: input.name ?? connection.name,
      config: input.config ?? {},
    });

    // Probe the NEW configuration without persisting it.
    connection.config = normalized.config;
    const probed = await this.probe(connection);
    const available = probed.available;
    const reason = probed.reason ?? (available ? 'ok' : 'validation_failed');
    const validatedAt = new Date();

    const { finish } = await this.beginConnectionAudit('integration_connection_reconnected', organization, connection, membershipId, actorUserId, {
      previousStatus: 'disconnected',
      validation: { available, reason: reason.slice(0, 500), validatedAt },
    });
    if (!available) {
      await finish('failed', 'validation_failed');
      throw new ApiError(422, `Integration validation failed: ${reason}`, { available, reason }, 'INTEGRATION_VALIDATION_FAILED');
    }

    let plaintextSecret: string | undefined;
    let secretConfigEncrypted: string | undefined;
    if (this.isWebhookCapable(connection.type, connection.provider) && normalized.config.baseUrl) {
      plaintextSecret = generateWebhookSigningSecret();
      secretConfigEncrypted = encryptSecret(plaintextSecret);
    }

    const reconnected = await EmployerIntegrationConnection.findOneAndUpdate(
      { _id: connection._id, organizationId: organization._id, status: 'disconnected' },
      {
        $set: {
          status: 'active',
          name: normalized.name,
          config: normalized.config,
          lastValidatedAt: validatedAt,
          updatedByMembershipId: new Types.ObjectId(membershipId),
          ...(secretConfigEncrypted ? { secretConfigEncrypted } : {}),
        },
        $unset: { lastError: 1, disconnectedAt: 1, disconnectedByMembershipId: 1 },
      },
      { new: true }
    ).select('+secretConfigEncrypted');
    if (!reconnected) {
      await finish('failed', 'status_changed');
      throw new ApiError(409, 'The integration connection status was changed by another request. Refresh and try again.', undefined, 'INTEGRATION_STATUS_CHANGED');
    }

    await finish('success', 'reconnected', { issuedSigningSecret: Boolean(plaintextSecret) });
    const detail = { available, reason, previousStatus: 'disconnected', ...(await this.toDetail(reconnected)) };
    return plaintextSecret ? { ...detail, signingSecret: plaintextSecret } : detail;
  }

  /** QA-BL-420: a new or reconnected connection is refused while this organization has a DISABLED one for the provider. */
  private async assertProviderNotDisabled(organization: IOrganization, provider: EmployerIntegrationProvider): Promise<void> {
    const disabledForProvider = await EmployerIntegrationConnection.findOne({
      organizationId: organization._id,
      provider,
      status: 'disabled',
    })
      .select('_id name')
      .lean();
    if (disabledForProvider) {
      throw new ApiError(
        409,
        `A disabled ${provider} integration connection ("${disabledForProvider.name}") already exists in this organization. Re-enable that connection instead of creating a new one.`,
        { disabledConnectionId: disabledForProvider._id.toString() },
        'INTEGRATION_PROVIDER_DISABLED'
      );
    }
  }

  private assertNotDisconnected(connection: IEmployerIntegrationConnection): void {
    if (connection.status === 'disconnected') {
      throw new ApiError(409, 'This integration connection is disconnected. Reconnect it with fresh credentials first.', undefined, 'INTEGRATION_DISCONNECTED');
    }
  }

  /**
   * Writes the `pending` audit row BEFORE the change (the change never happens without it) and returns a finisher
   * that records `success`/`failed` with the outcome. Metadata is bounded and never holds a secret or a URL.
   */
  private async beginConnectionAudit(
    action: 'integration_connection_disconnected' | 'integration_connection_reconnected',
    organization: IOrganization,
    connection: IEmployerIntegrationConnection,
    membershipId: string,
    actorUserId: string | undefined,
    extra: Record<string, unknown>
  ): Promise<{ auditId: Types.ObjectId; finish: (status: 'success' | 'failed', outcome: string, more?: Record<string, unknown>) => Promise<void> }> {
    let auditId: Types.ObjectId;
    try {
      const audit = await OrganizationProvisioningAudit.create({
        action,
        status: 'pending',
        actorUserId: actorUserId && Types.ObjectId.isValid(actorUserId) ? new Types.ObjectId(actorUserId) : undefined,
        organizationId: organization._id,
        metadata: {
          connectionId: connection._id.toString(),
          connectionType: connection.type,
          provider: connection.provider,
          connectionName: connection.name,
          actorMembershipId: membershipId,
          ...extra,
        },
      });
      auditId = audit._id as Types.ObjectId;
    } catch (error) {
      console.error('[EmployerIntegrationConnectionService] Integration audit record could not be written; connection left unchanged', { action });
      throw new ApiError(500, 'The integration connection could not be changed. Please try again.');
    }
    const finish = async (status: 'success' | 'failed', outcome: string, more: Record<string, unknown> = {}): Promise<void> => {
      const set: Record<string, unknown> = { status, 'metadata.outcome': outcome };
      for (const [key, value] of Object.entries(more)) set[`metadata.${key}`] = value;
      try {
        await OrganizationProvisioningAudit.updateOne({ _id: auditId }, { $set: set });
      } catch (error) {
        console.error('[EmployerIntegrationConnectionService] Integration audit outcome could not be recorded', { auditId, action, status, outcome });
      }
    };
    return { auditId, finish };
  }

  /** The validate endpoint's availability check — never fakes connectivity; SSRF-safe for employer-supplied URLs. */
  private async probe(connection: IEmployerIntegrationConnection): Promise<{ available: boolean; reason?: string }> {
    let available = false;
    let reason: string | undefined;
    if (connection.type === 'webhook' && connection.provider === 'generic') {
      if (!connection.config.baseUrl) {
        reason = 'not_configured';
      } else {
        try {
          await assertSafeOutboundUrl(connection.config.baseUrl);
          available = true;
          reason = 'ok';
        } catch (error) {
          reason = error instanceof ApiError ? error.message : 'Invalid endpoint URL';
        }
      }
    } else if (connection.type === 'ats') {
      const result = await getATSProvider(connection.provider).validateConnection(connection);
      available = result.available;
      reason = result.reason;
    } else if (connection.type === 'calendar') {
      const result = await getCalendarProvider(connection.provider).validateConnection(connection);
      available = result.synced;
      reason = result.reason;
    }
    return { available, reason };
  }

  private isWebhookCapable(type: EmployerIntegrationType, provider: EmployerIntegrationProvider): boolean {
    return (type === 'webhook' && provider === 'generic') || (type === 'ats' && provider === 'custom');
  }

  private async validateInput(input: IntegrationConnectionInput): Promise<{ name: string; config: IEmployerIntegrationConnectionConfig }> {
    if (!TYPES.includes(input.type)) {
      throw new ApiError(400, 'Invalid integration type');
    }
    if (!PROVIDERS.includes(input.provider)) {
      throw new ApiError(400, 'Invalid integration provider');
    }
    const name = input.name?.trim();
    if (!name) {
      throw new ApiError(400, 'name is required');
    }

    const config: IEmployerIntegrationConnectionConfig = {};
    if (this.isWebhookCapable(input.type, input.provider)) {
      const baseUrl = input.config?.baseUrl?.trim();
      if (baseUrl) {
        await assertSafeOutboundUrl(baseUrl);
        config.baseUrl = baseUrl.slice(0, 2048);
      }
      const enabledEventTypes = Array.isArray(input.config?.enabledEventTypes)
        ? Array.from(new Set(input.config!.enabledEventTypes!.filter((v) => typeof v === 'string'))).slice(0, MAX_EVENT_TYPES)
        : undefined;
      if (enabledEventTypes && enabledEventTypes.length > 0) {
        config.enabledEventTypes = enabledEventTypes;
      }
    } else {
      if (input.config?.baseUrl) {
        config.baseUrl = input.config.baseUrl.trim().slice(0, 2048);
      }
      if (input.config?.externalAccountId) {
        config.externalAccountId = input.config.externalAccountId.trim().slice(0, 200);
      }
      if (input.config?.calendarId) {
        config.calendarId = input.config.calendarId.trim().slice(0, 200);
      }
    }

    return { name: name.slice(0, 200), config };
  }

  private async findConnection(organization: IOrganization, connectionId: string): Promise<IEmployerIntegrationConnection> {
    const connection = await EmployerIntegrationConnection.findOne({ _id: connectionId, organizationId: organization._id }).select(
      '+secretConfigEncrypted'
    );
    if (!connection) {
      throw new ApiError(404, 'Integration connection not found');
    }
    return connection;
  }

  private async getOrganizationById(organizationId: string): Promise<IOrganization> {
    const organization = await Organization.findById(organizationId);
    if (!organization) {
      throw new ApiError(404, 'Organization not found');
    }
    return organization;
  }

  private assertHasPermission(role: OrganizationMemberRole, permission: OrganizationPermission): void {
    if (!hasOrganizationPermission(role, permission)) {
      throw new ApiError(403, 'You do not have permission to perform this action');
    }
  }

  private assertIsCompany(organization: IOrganization): void {
    if (organization.type !== OrganizationType.COMPANY) {
      throw new ApiError(400, 'This organization is not a company');
    }
  }

  private assertOrganizationMutable(organization: IOrganization): void {
    if (organization.status === OrganizationStatus.ARCHIVED) {
      throw new ApiError(400, 'This organization is archived and read-only');
    }
  }

  /** NEVER includes `secretConfigEncrypted` or any plaintext secret. */
  private async toDetail(connection: IEmployerIntegrationConnection): Promise<Record<string, unknown>> {
    const mappingCount = connection.type === 'ats' ? await EmployerIntegrationEntityMapping.countDocuments({ connectionId: connection._id }) : undefined;
    return {
      id: connection._id.toString(),
      type: connection.type,
      provider: connection.provider,
      name: connection.name,
      status: connection.status,
      config: {
        baseUrl: connection.config.baseUrl,
        externalAccountId: connection.config.externalAccountId,
        calendarId: connection.config.calendarId,
        enabledEventTypes: connection.config.enabledEventTypes,
      },
      hasSigningSecret: Boolean(connection.secretConfigEncrypted),
      connectionVersion: connection.connectionVersion,
      lastValidatedAt: connection.lastValidatedAt,
      lastError: connection.lastError,
      disconnectedAt: connection.disconnectedAt,
      mappingCount,
      createdAt: connection.createdAt,
      updatedAt: connection.updatedAt,
    };
  }
}

export const employerIntegrationConnectionService = new EmployerIntegrationConnectionService();
export default employerIntegrationConnectionService;
