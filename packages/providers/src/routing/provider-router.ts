import type { ProviderBudgetCoordinator, RequestPriority } from '../budget-coordinator';
import {
  ConfidentialityBlockedError,
  GeminiRateLimitError,
  ModelOutputSchemaError,
  NoQualifiedProviderError,
  ProviderRateLimitError,
  ProvidersExhaustedError,
} from '../errors';
import { classifyProviderFailure, type ProviderFailureCategory } from '../failure-classification';
import type { ILLMProvider, ProviderModelConfig } from '../interfaces';
import type { ProviderQuotaLimiter } from '../quota-limiter';
import type { LlmTaskClass, ProviderAttemptRecord } from '../routing-contracts';
import { CircuitBreaker } from './circuit-breaker';
import { isConfidentialRouteEligible, type ConfidentialityMetadata } from './confidentiality';
import type { QualificationRegistry } from './qualification-registry';

/** Approximate characters per token, used only for capability checks and quota estimates. */
const CHARS_PER_TOKEN = 3.5;
const DEFAULT_COMPLETION_TOKENS = 1024;
const AUTH_BREAKER_COOLDOWN_MS = 10 * 60_000;
const QUOTA_BREAKER_COOLDOWN_MS = 60 * 60_000;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 30_000;

/** One model endpoint. Instances are shared across investigations (limiters and breakers are process state). */
export interface RouterEndpoint {
  providerId: string;
  modelId: string;
  adapter: ILLMProvider;
  /** Tasks this endpoint is configured for. Qualification still has to permit each one. */
  tasks: LlmTaskClass[];
  /** Quota group limiter. Models that share an account quota share one limiter. */
  limiter: ProviderQuotaLimiter;
  breaker: CircuitBreaker;
  confidentiality?: ConfidentialityMetadata;
  /** Maximum prompt size the model accepts, in tokens. Larger prompts are routed elsewhere. */
  contextWindowTokens?: number;
  /** False when credentials are missing. Such endpoints never receive a request. */
  isConfigured: () => boolean;
}

export const endpointId = (e: Pick<RouterEndpoint, 'providerId' | 'modelId'>) =>
  `${e.providerId}:${e.modelId}`;

export interface ProviderRouterOptions {
  coordinator: ProviderBudgetCoordinator;
  /** Endpoints in order of preference. Order within a task is the failover order. */
  endpoints: RouterEndpoint[];
  registry: QualificationRegistry;
  /**
   * Current behavior fingerprint for a task and prompt version. QUALIFIED records are valid only
   * while it matches. Without it, QUALIFIED records are not honoured (fail closed).
   */
  contractFingerprint?: (task: LlmTaskClass, promptVersion: string) => string | undefined;
  /** Global switch. Confidential routing stays off until validated end to end. */
  confidentialRoutingEnabled?: boolean;
  /** Physical attempts one call may make across retry, repair and failover. Default 4. */
  maxAttemptsPerCall?: number;
}

export interface RoutingTelemetry {
  attemptsByEndpoint: Record<string, number>;
  outcomesByEndpoint: Record<string, Record<string, number>>;
  failovers: number;
  repairAttempts: number;
  exhaustedCalls: number;
  blockedCalls: number;
  breakerStates: Record<string, string>;
}

/** The surface the pipeline needs from a coordinated provider. */
export interface PrioritizedProvider extends ILLMProvider {
  setPriority(priority: RequestPriority): void;
  getPriority(): RequestPriority;
  setSignal(signal?: AbortSignal): void;
  getCoordinator(): ProviderBudgetCoordinator;
}

export function isPrioritizedProvider(value: unknown): value is PrioritizedProvider {
  const v = value as Partial<PrioritizedProvider> | null;
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof v.setPriority === 'function' &&
    typeof v.setSignal === 'function' &&
    typeof v.getCoordinator === 'function'
  );
}

/**
 * Fail-closed qualification probe for any provider. Only a provider that exposes qualification
 * (the router, backed by the qualification registry) can answer yes. A direct provider (for
 * example the coordinator-wrapped Gemini adapter) has no registry, so the answer is always no:
 * a prompt outside the incumbent baseline can never execute through it.
 */
export function providerHasQualifiedRoute(
  provider: unknown,
  task: LlmTaskClass,
  promptVersion: string,
): boolean {
  const probe = (provider as { hasQualifiedRoute?: unknown } | null)?.hasQualifiedRoute;
  if (typeof probe !== 'function') return false;
  try {
    return (
      (probe as (t: LlmTaskClass, p: string) => unknown).call(provider, task, promptVersion) ===
      true
    );
  } catch {
    return false;
  }
}

function schemaPaths(error: unknown): string[] {
  const issues = (error as { issues?: Array<{ path?: Array<string | number> }> } | undefined)
    ?.issues;
  if (!Array.isArray(issues)) return ['$'];
  const paths = issues.map((i) => (i.path && i.path.length > 0 ? i.path.join('.') : '$'));
  return paths.length > 0 ? paths : ['$'];
}

function retryHintMs(err: unknown): number | undefined {
  if (err instanceof ProviderRateLimitError) return err.retryAfterMs;
  if (err instanceof GeminiRateLimitError) return err.retryDelayMs;
  return undefined;
}

/**
 * Task-aware provider router. It owns retry, repair and failover. Every physical attempt goes
 * through `coordinator.dispatchOnce`, which is the only place attempts are admitted and counted,
 * so retries cannot multiply across layers. Inner adapters make one HTTP request per call.
 *
 * Eligibility is decided before any request: the endpoint must be configured, configured for the
 * task, exactly qualified for the task and prompt version, large enough for the prompt, and, for
 * confidential content, verified for it. Confidential requests never fall back to other routes.
 */
export class ProviderRouter implements PrioritizedProvider {
  readonly name = 'router';
  private readonly coordinator: ProviderBudgetCoordinator;
  private readonly endpoints: RouterEndpoint[];
  private readonly registry: QualificationRegistry;
  private readonly confidentialEnabled: boolean;
  private readonly maxAttempts: number;
  private readonly contractFingerprint?: ProviderRouterOptions['contractFingerprint'];
  private priority: RequestPriority = 'NORMAL';
  private signal?: AbortSignal;
  private lastSuccess?: { providerId: string; modelId: string };
  private attempts: ProviderAttemptRecord[] = [];
  private telemetry: RoutingTelemetry = {
    attemptsByEndpoint: {},
    outcomesByEndpoint: {},
    failovers: 0,
    repairAttempts: 0,
    exhaustedCalls: 0,
    blockedCalls: 0,
    breakerStates: {},
  };

  constructor(options: ProviderRouterOptions) {
    this.coordinator = options.coordinator;
    this.endpoints = options.endpoints;
    this.registry = options.registry;
    this.confidentialEnabled = options.confidentialRoutingEnabled ?? false;
    this.maxAttempts = Math.max(1, options.maxAttemptsPerCall ?? 4);
    this.contractFingerprint = options.contractFingerprint;
  }

  setPriority(priority: RequestPriority): void {
    this.priority = priority;
  }
  getPriority(): RequestPriority {
    return this.priority;
  }
  setSignal(signal?: AbortSignal): void {
    this.signal = signal;
  }
  getCoordinator(): ProviderBudgetCoordinator {
    return this.coordinator;
  }

  getModelProvenance(): { requestedModel: string; actualModel: string } {
    const first = this.endpoints[0];
    const used = this.lastSuccess;
    return {
      requestedModel: first ? endpointId(first) : 'unconfigured',
      actualModel: used ? `${used.providerId}:${used.modelId}` : 'none',
    };
  }

  /** Per-call provenance. Free of prompts, responses and error messages. */
  getAttemptRecords(): ProviderAttemptRecord[] {
    return [...this.attempts];
  }

  getRoutingTelemetry(): RoutingTelemetry {
    const breakerStates: Record<string, string> = {};
    for (const e of this.endpoints) breakerStates[endpointId(e)] = e.breaker.getState();
    return {
      ...this.telemetry,
      attemptsByEndpoint: { ...this.telemetry.attemptsByEndpoint },
      outcomesByEndpoint: Object.fromEntries(
        Object.entries(this.telemetry.outcomesByEndpoint).map(([k, v]) => [k, { ...v }]),
      ),
      breakerStates,
    };
  }

  /**
   * Whether at least one configured endpoint is qualified for this exact task and prompt version
   * (same qualification and fingerprint rules as `resolveChain`). Side-effect free: no request,
   * no telemetry. Used by optional model steps to decide before attempting a call.
   */
  hasQualifiedRoute(task: LlmTaskClass, promptVersion: string): boolean {
    return this.endpoints.some(
      (e) =>
        e.isConfigured() &&
        e.tasks.includes(task) &&
        this.registry.isQualified(
          e.providerId,
          e.modelId,
          task,
          promptVersion,
          this.contractFingerprint?.(task, promptVersion),
        ),
    );
  }

  /** Endpoints eligible for a task. Exposed so callers and tests can inspect routing decisions. */
  resolveChain(
    task: LlmTaskClass,
    promptVersion: string,
    confidentiality: 'PUBLIC_CONTENT' | 'CONFIDENTIAL' = 'PUBLIC_CONTENT',
    promptChars = 0,
  ): RouterEndpoint[] {
    let chain = this.endpoints.filter((e) => e.isConfigured() && e.tasks.includes(task));
    if (confidentiality === 'CONFIDENTIAL') {
      chain = chain.filter((e) =>
        isConfidentialRouteEligible(e.confidentiality, this.confidentialEnabled),
      );
      if (chain.length === 0) {
        this.telemetry.blockedCalls++;
        throw new ConfidentialityBlockedError();
      }
    }
    chain = chain.filter((e) =>
      this.registry.isQualified(
        e.providerId,
        e.modelId,
        task,
        promptVersion,
        this.contractFingerprint?.(task, promptVersion),
      ),
    );
    chain = chain.filter(
      (e) =>
        e.contextWindowTokens === undefined ||
        promptChars / CHARS_PER_TOKEN + DEFAULT_COMPLETION_TOKENS <= e.contextWindowTokens,
    );
    if (chain.length === 0) {
      this.telemetry.blockedCalls++;
      throw new NoQualifiedProviderError();
    }
    return chain;
  }

  async generateText(prompt: string, config?: ProviderModelConfig): Promise<string> {
    return this.route<string>('text', prompt, '', config);
  }

  async generateStructured<T>(
    prompt: string,
    schemaDescription: string,
    config?: ProviderModelConfig,
  ): Promise<T> {
    return this.route<T>('structured', prompt, schemaDescription, config);
  }

  private record(
    endpoint: RouterEndpoint,
    task: LlmTaskClass,
    promptVersion: string,
    attemptIndex: number,
    startedAt: number,
    outcome: 'SUCCESS' | ProviderFailureCategory,
  ): void {
    const id = endpointId(endpoint);
    this.telemetry.attemptsByEndpoint[id] = (this.telemetry.attemptsByEndpoint[id] ?? 0) + 1;
    const outcomes = (this.telemetry.outcomesByEndpoint[id] ??= {});
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    if (this.attempts.length >= 500) this.attempts.shift();
    this.attempts.push({
      provenance: {
        providerId: endpoint.providerId,
        modelId: endpoint.modelId,
        promptVersion,
        task,
        priority: this.priority,
      },
      attemptIndex,
      durationMs: Date.now() - startedAt,
      outcome,
    });
  }

  private async route<T>(
    kind: 'text' | 'structured',
    prompt: string,
    schemaDescription: string,
    config: ProviderModelConfig | undefined,
  ): Promise<T> {
    const task = config?.task;
    const promptVersion = config?.promptVersion;
    if (!task || !promptVersion) {
      throw new NoQualifiedProviderError('A task and prompt version are required for routing.');
    }
    const signal = config?.signal ?? this.signal;
    const priority = this.priority;
    const promptChars = config?.promptChars ?? prompt.length + schemaDescription.length;
    const chain = this.resolveChain(
      task,
      promptVersion,
      config?.confidentiality ?? 'PUBLIC_CONTENT',
      promptChars,
    );
    const estimatedTokens =
      Math.ceil(promptChars / CHARS_PER_TOKEN) + (config?.maxTokens ?? DEFAULT_COMPLETION_TOKENS);

    this.coordinator.beginLogicalOperation();
    let succeeded = false;
    const excluded = new Set<string>();
    const retriedSame = new Set<string>();
    const summary: Record<string, number> = {};
    let repairUsed = false;
    let repairNote = '';
    let previousEndpoint: string | undefined;

    try {
      for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
        const endpoint = chain.find((e) => !excluded.has(endpointId(e)) && e.breaker.tryAcquire());
        if (!endpoint) break;
        const id = endpointId(endpoint);
        if (previousEndpoint !== undefined && previousEndpoint !== id) this.telemetry.failovers++;
        previousEndpoint = id;
        const startedAt = Date.now();
        let probeSettled = false;

        try {
          const result = await this.coordinator.dispatchOnce<T>(
            async () => {
              const callConfig: ProviderModelConfig = {
                ...config,
                model: endpoint.modelId,
                signal,
                timeoutMs: this.coordinator.clampTimeoutMs(config?.timeoutMs, priority),
              };
              delete callConfig.outputSchema;
              const fullPrompt = repairNote ? `${prompt}\n\n${repairNote}` : prompt;
              const raw =
                kind === 'text'
                  ? await endpoint.adapter.generateText(fullPrompt, callConfig)
                  : await endpoint.adapter.generateStructured<unknown>(
                      fullPrompt,
                      schemaDescription,
                      callConfig,
                    );
              if (kind === 'structured' && config?.outputSchema) {
                const parsed = config.outputSchema.safeParse(raw);
                if (!parsed.success) throw new ModelOutputSchemaError(schemaPaths(parsed.error));
                return parsed.data as T;
              }
              return raw as T;
            },
            priority,
            { signal, limiter: endpoint.limiter, estimatedTokens, attempt },
          );
          endpoint.breaker.recordSuccess();
          probeSettled = true;
          this.record(endpoint, task, promptVersion, attempt, startedAt, 'SUCCESS');
          this.lastSuccess = { providerId: endpoint.providerId, modelId: endpoint.modelId };
          succeeded = true;
          return result;
        } catch (err) {
          const category = classifyProviderFailure(err);
          summary[category] = (summary[category] ?? 0) + 1;

          // Decisions that apply to every endpoint end the call. Nothing was learned about this one.
          if (
            category === 'CANCELLED' ||
            category === 'BUDGET_EXHAUSTED' ||
            category === 'BUDGET_RESERVED' ||
            category === 'DEADLINE_EXHAUSTED' ||
            category === 'DEADLINE_RESERVED'
          ) {
            if (!probeSettled) endpoint.breaker.releaseProbe();
            throw err;
          }

          this.record(endpoint, task, promptVersion, attempt, startedAt, category);
          switch (category) {
            case 'RATE_WINDOW_WAIT':
              // Local capacity wait for this endpoint's window: try another endpoint.
              endpoint.breaker.releaseProbe();
              excluded.add(id);
              break;
            case 'QUOTA_EXHAUSTED':
              endpoint.breaker.trip(QUOTA_BREAKER_COOLDOWN_MS);
              excluded.add(id);
              break;
            case 'AUTHENTICATION':
              endpoint.breaker.trip(AUTH_BREAKER_COOLDOWN_MS);
              excluded.add(id);
              break;
            case 'RATE_LIMITED': {
              const hint = retryHintMs(err) ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS;
              endpoint.limiter.setCooldown(Date.now() + hint);
              endpoint.breaker.recordFailure(hint);
              excluded.add(id);
              break;
            }
            case 'INVALID_MODEL_OUTPUT':
              // A bad answer is not an outage. One counted repair attempt, then another endpoint.
              endpoint.breaker.releaseProbe();
              if (!repairUsed && kind === 'structured') {
                repairUsed = true;
                this.telemetry.repairAttempts++;
                const paths = err instanceof ModelOutputSchemaError ? err.issuePaths : ['$'];
                repairNote = `Your previous reply did not match the required JSON shape (problem fields: ${paths
                  .slice(0, 8)
                  .map((p) => p.replace(/[^\w.$[\]-]/g, ''))
                  .join(', ')}). Reply again with only the corrected JSON object.`;
              } else {
                excluded.add(id);
              }
              break;
            default:
              endpoint.breaker.recordFailure();
              if (
                !retriedSame.has(id) &&
                chain.every((e) => excluded.has(endpointId(e)) || e === endpoint)
              ) {
                // Only endpoint left: allow one retry of it.
                retriedSame.add(id);
              } else {
                excluded.add(id);
              }
          }
        }
      }

      this.telemetry.exhaustedCalls++;
      throw new ProvidersExhaustedError(summary);
    } finally {
      this.coordinator.endLogicalOperation(succeeded);
    }
  }
}

export function createEndpoint(
  params: Omit<RouterEndpoint, 'breaker'> & { breaker?: CircuitBreaker },
): RouterEndpoint {
  return { ...params, breaker: params.breaker ?? new CircuitBreaker() };
}
