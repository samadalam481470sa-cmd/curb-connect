import { z } from 'zod';

/**
 * Environment contract for the API. Every variable is validated at startup; the process refuses to
 * boot with a list of what is wrong (names and reasons only, never values, so secrets cannot leak
 * into logs). Copy apps/api/.env.example to apps/api/.env.local for local development.
 */

const emptyToUndefined = (value: unknown) =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

const optionalString = z.preprocess(emptyToUndefined, z.string().optional());
const optionalUrl = z.preprocess(emptyToUndefined, z.url().optional());
const booleanFlag = z
  .enum(['true', 'false', '1', '0'])
  .transform((value) => value === 'true' || value === '1');
const postgresUrl = z.url({ protocol: /^postgres(ql)?$/, error: 'must be a postgres:// URL' });

/** Free OpenAI-compatible router used when only OPEN_MODEL_API_KEY is set. */
export const HUGGING_FACE_ROUTER_URL = 'https://router.huggingface.co/v1';

export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),

    // HTTP server
    API_HOST: z.string().min(1).default('127.0.0.1'),
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
    /** Public origin of the web app; the only origin allowed to make unsafe (state-changing) calls. */
    APP_ORIGIN: z.url().default('http://localhost:3000'),
    /** Public origin of this API (OIDC redirect URIs, signed storage URLs, OpenAPI servers). */
    API_ORIGIN: z.url().default('http://localhost:4000'),
    /** Set to true only behind a reverse proxy that overwrites X-Forwarded-* headers. */
    TRUST_PROXY: booleanFlag.default(false),

    // Database (PostgreSQL 17 + PostGIS)
    DATABASE_URL: postgresUrl,
    /** Used only by tests and db:reset:test; its database name must end in "_test". */
    TEST_DATABASE_URL: z.preprocess(emptyToUndefined, postgresUrl.optional()),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
    /**
     * Runtime connection as the restricted role (fieldline_app: NOSUPERUSER NOBYPASSRLS), so Row-Level
     * Security applies to every request. DATABASE_URL (the owner) is used only for migrations and
     * the narrow, documented platform path (src/db/runtime.ts). Required by main.ts and worker.ts.
     */
    APP_DATABASE_URL: z.preprocess(emptyToUndefined, postgresUrl.optional()),
    /** fieldline_app on the *_test database; integration tests use it as APP_DATABASE_URL. */
    TEST_APP_DATABASE_URL: z.preprocess(emptyToUndefined, postgresUrl.optional()),

    // Sessions
    SESSION_SECRET: z
      .string()
      .min(32, 'must be at least 32 characters')
      .refine((value) => !/[<>]/.test(value), {
        error: 'still contains the .env.example placeholder; generate a random secret',
      }),
    SESSION_IDLE_TIMEOUT_MINUTES: z.coerce.number().int().positive().default(120),
    SESSION_ABSOLUTE_TIMEOUT_HOURS: z.coerce
      .number()
      .int()
      .positive()
      .default(24 * 7),
    /** Requests per minute per client IP on /v1/auth/* (login, callback, logout). */
    AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(30),
    /**
     * Baseline requests per minute for every route that does not set its own limit, keyed by
     * session (or client IP when signed out). Caps automated enumeration (FBI FLASH, ARTEX).
     */
    API_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
    /** Failed lookups (401/403/404) per actor per minute before the actor is blocked. */
    ABUSE_FAILURE_THRESHOLD: z.coerce.number().int().positive().default(40),
    /** Distinct records read per actor per minute before a security alert is logged. */
    ABUSE_READ_ALERT_THRESHOLD: z.coerce.number().int().positive().default(300),
    /** How long an actor stays blocked after tripping the failure threshold. */
    ABUSE_BLOCK_MINUTES: z.coerce.number().int().positive().default(10),
    /** Serve /v1/docs and /v1/openapi.json. Defaults to off in production to hide the API map. */
    EXPOSE_API_DOCS: z.preprocess(emptyToUndefined, booleanFlag.optional()),
    /**
     * Extra origins (comma-separated) that returnTo may point at after sign-in. APP_ORIGIN and
     * same-site relative paths are always allowed; anything else falls back to "/".
     */
    AUTH_RETURN_TO_ORIGINS: optionalString,
    /** Comma-separated internal user ids allowed into /v1/admin (platform support staff). */
    PLATFORM_ADMIN_USER_IDS: optionalString,

    // OIDC: Microsoft Entra ID (enabled when all three are set). MICROSOFT_TENANT_ID is a directory
    // id for one organization only, or "common" for any work, school or personal Microsoft account
    // (the app registration's supported account types must match).
    MICROSOFT_TENANT_ID: optionalString,
    MICROSOFT_CLIENT_ID: optionalString,
    MICROSOFT_CLIENT_SECRET: optionalString,

    // OIDC: Google (enabled when both are set)
    GOOGLE_CLIENT_ID: optionalString,
    GOOGLE_CLIENT_SECRET: optionalString,

    // OIDC: local stand-in provider from infra/dev-idp (development and test only)
    DEV_IDP_ISSUER: z.url().default('http://localhost:4100'),
    DEV_IDP_CLIENT_ID: optionalString,
    DEV_IDP_CLIENT_SECRET: optionalString,

    // Object storage
    STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
    /** Root for LocalEncryptedStorage, relative to apps/api unless absolute. */
    STORAGE_LOCAL_DIR: z.string().min(1).default('.data/objects'),
    /** Base64-encoded 32-byte AES-256-GCM key for LocalEncryptedStorage. */
    STORAGE_ENCRYPTION_KEY: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .refine((value) => Buffer.from(value, 'base64').length === 32, {
          error: 'must be a base64-encoded 32-byte key',
        })
        .optional(),
    ),
    STORAGE_MAX_UPLOAD_BYTES: z.coerce
      .number()
      .int()
      .positive()
      .default(25 * 1024 * 1024),
    S3_BUCKET: optionalString,
    S3_REGION: optionalString,
    S3_ENDPOINT: optionalUrl,
    S3_ACCESS_KEY_ID: optionalString,
    S3_SECRET_ACCESS_KEY: optionalString,
    S3_FORCE_PATH_STYLE: booleanFlag.default(false),
    /** Lifetime of signed upload/download URLs. Short on purpose (PLT-018 R, BE-075 S). */
    STORAGE_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(10).max(3600).default(300),
    ENTERPRISE_MEDIA_CLAMD_HOST: optionalString,
    ENTERPRISE_MEDIA_CLAMD_PORT: z.coerce.number().int().min(1).max(65535).default(3310),

    // Vision worker (services/vision)
    VISION_URL: z.url().default('http://localhost:4200'),
    VISION_SERVICE_TOKEN: z.preprocess(emptyToUndefined, z.string().min(32).optional()),

    // Roof damage photo analysis (vision LLM). Unset key = analysis reports unavailable, never fakes results.
    ANTHROPIC_API_KEY: optionalString,
    ROOF_DAMAGE_MODEL: optionalString,
    // Open-model AI (any OpenAI-compatible API) used when ANTHROPIC_API_KEY is not set, e.g.
    // https://router.huggingface.co/v1, https://openrouter.ai/api/v1 or http://localhost:11434/v1.
    // A key alone is enough: with OPEN_MODEL_API_KEY set and no base URL, the free Hugging Face
    // router is used (a free Hugging Face account gives the key).
    OPEN_MODEL_BASE_URL: optionalString,
    OPEN_MODEL_API_KEY: optionalString,
    OPEN_MODEL_NAME: optionalString,
    // Always-on home AI server (Ollama / llama.cpp / MLX on the owner's Mac, reached through a
    // tunnel). OpenAI-compatible. Tried first by the assistant; the open model above is the backup.
    HOME_AI_BASE_URL: optionalString,
    HOME_AI_API_KEY: optionalString,
    HOME_AI_MODEL: optionalString,
    QWEN_CHAT_BASE_URL: z.preprocess(emptyToUndefined, z.url({ protocol: /^https?$/ }).optional()),
    QWEN_CHAT_API_KEY: optionalString,
    QWEN_CHAT_MODEL: optionalString,

    // House Studio prices. BLS_API_KEY (free registration) raises the official index API limits;
    // without it the keyless public endpoint is used. SERPAPI_API_KEY turns on live store listings.
    BLS_API_KEY: optionalString,
    SERPAPI_API_KEY: optionalString,

    // Imagery providers (visualization-only keys; analysis rights are enforced in code)
    GOOGLE_MAP_TILES_API_KEY: optionalString,
    // Official SAM.gov opportunity API: server-only key, never sent to browsers or logged.
    SAM_GOV_API_KEY: optionalString,
    GOOGLE_PLACES_API_KEY: optionalString,
    /** Server-side key for Google Solar structured building insights (never sent to the browser). */
    GOOGLE_SOLAR_API_KEY: optionalString,

    // Mail (unset = mail is recorded but not sent; the notifications module reports that honestly)
    SMTP_URL: optionalString,
    MAIL_FROM: optionalString,
    /** Postal address printed in every email footer (CAN-SPAM). A PO box is acceptable. */
    MAIL_POSTAL_ADDRESS: optionalString,
    /** Dev mail adapter: messages are written here as JSON files instead of being sent. */
    MAIL_OUTBOX_DIR: z.string().min(1).default('.data/mail-outbox'),

    // Connected mailboxes (apps/mailer). All three unset = the feature is shown as unavailable.
    /** Server-to-server address of the mail server. */
    MAILER_URL: optionalUrl,
    /** Address browsers use to reach the mail server for Google / Microsoft sign-in (default MAILER_URL). */
    MAILER_PUBLIC_ORIGIN: optionalUrl,
    /** Same value as apps/mailer MAILER_SHARED_SECRET. */
    MAILER_SHARED_SECRET: z.preprocess(
      emptyToUndefined,
      z
        .string()
        .min(32, 'must be at least 32 characters')
        .refine((value) => !/[<>]/.test(value), {
          error:
            'still contains the .env.example placeholder; run npm run keys -w @fieldline/mailer',
        })
        .optional(),
    ),

    // Job worker (graphile-worker; src/worker.ts)
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(2),

    // Web Push (unset = push delivery reports not-connected; devices can still register).
    // Self-generated VAPID key pair (base64url). Subject is a mailto: or https: contact.
    WEB_PUSH_VAPID_PUBLIC_KEY: optionalString,
    WEB_PUSH_VAPID_PRIVATE_KEY: optionalString,
    WEB_PUSH_SUBJECT: optionalString,

    // Payments (unset = payment capture unavailable)
    STRIPE_SECRET_KEY: optionalString,
    STRIPE_WEBHOOK_SECRET: optionalString,
    /** Stripe Price for the monthly plan, and the plan code it maps to in the plans table. */
    STRIPE_PRICE_ID: optionalString,
    STRIPE_PLAN_CODE: optionalString,

    // Telemetry (unset = tracing API is a no-op)
    OTEL_EXPORTER_OTLP_ENDPOINT: optionalUrl,
    OTEL_SERVICE_NAME: z.string().min(1).default('api'),

    // Error alerts (Phase F item 31). Unset = errors are logged (structured) and counted, but
    // nothing is sent anywhere. Set to an HTTPS endpoint you control (your own alert receiver)
    // to receive a small JSON POST for server errors and failed readiness checks. The URL may
    // carry a secret path segment, so it is never logged or returned by any endpoint.
    ALERT_WEBHOOK_URL: optionalUrl,
  })
  .superRefine((env, ctx) => {
    const microsoft = [
      env.MICROSOFT_TENANT_ID,
      env.MICROSOFT_CLIENT_ID,
      env.MICROSOFT_CLIENT_SECRET,
    ];
    if (microsoft.some(Boolean) && !microsoft.every(Boolean)) {
      ctx.addIssue({
        code: 'custom',
        path: ['MICROSOFT_CLIENT_ID'],
        message:
          'MICROSOFT_TENANT_ID, MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET must be set together',
      });
    }
    if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET)) {
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_CLIENT_ID'],
        message: 'GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be set together',
      });
    }
    if (env.NODE_ENV === 'production' && env.DEV_IDP_CLIENT_ID) {
      ctx.addIssue({
        code: 'custom',
        path: ['DEV_IDP_CLIENT_ID'],
        message: 'the stand-in dev identity provider must not be configured in production',
      });
    }
    if (env.STORAGE_DRIVER === 's3') {
      for (const key of ['S3_BUCKET', 'S3_REGION'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: 'custom', path: [key], message: 'required when STORAGE_DRIVER=s3' });
        }
      }
    }
  });

export type Env = z.infer<typeof EnvSchema>;

export interface OidcClientSettings {
  issuer: string;
  clientId: string;
  clientSecret: string | undefined;
}

export interface AppConfig {
  env: Env['NODE_ENV'];
  isProduction: boolean;
  logLevel: Env['LOG_LEVEL'];
  server: { host: string; port: number; trustProxy: boolean };
  appOrigin: string;
  apiOrigin: string;
  database: {
    /** Owner connection: migrations, seeds, and the platform path in src/db/runtime.ts only. */
    url: string;
    testUrl: string | undefined;
    /** Restricted runtime role (RLS enforced). */
    appUrl: string | undefined;
    testAppUrl: string | undefined;
    poolMax: number;
  };
  session: { secret: string; idleTimeoutMinutes: number; absoluteTimeoutHours: number };
  auth: { rateLimitPerMinute: number; returnToOrigins: string[]; platformAdminUserIds: string[] };
  abuse: {
    apiRateLimitPerMinute: number;
    failureThreshold: number;
    readAlertThreshold: number;
    blockMinutes: number;
  };
  exposeApiDocs: boolean;
  oidc: {
    /** null when not configured: the sign-in option is shown as unavailable, never faked. */
    microsoft: (OidcClientSettings & { tenantId: string }) | null;
    google: OidcClientSettings | null;
    devIdp: OidcClientSettings | null;
  };
  storage: {
    driver: Env['STORAGE_DRIVER'];
    localDir: string;
    encryptionKey: string | undefined;
    maxUploadBytes: number;
    signedUrlTtlSeconds: number;
    s3: {
      bucket: string | undefined;
      region: string | undefined;
      endpoint: string | undefined;
      accessKeyId: string | undefined;
      secretAccessKey: string | undefined;
      forcePathStyle: boolean;
    };
  };
  jobsitePhotoScanner: { host: string; port: number } | null;
  vision: { url: string; serviceToken: string | undefined };
  roofDamage: { anthropicApiKey: string | undefined; model: string };
  /**
   * OpenAI-compatible open model (Qwen by default). Null when neither OPEN_MODEL_BASE_URL nor
   * OPEN_MODEL_API_KEY is set; a key alone uses the Hugging Face router.
   */
  openModel: { baseUrl: string; apiKey: string | undefined; model: string } | null;
  /** The always-on home AI server. Null when HOME_AI_BASE_URL is not set. */
  homeAi: { baseUrl: string; apiKey: string | undefined; model: string } | null;
  qwenChat: { baseUrl: string; apiKey: string | undefined; model: string } | null;
  market: {
    blsApiKey: string | undefined;
    serpApiKey: string | undefined;
    googlePlacesApiKey: string | undefined;
  };
  imagery: {
    googleMapTilesApiKey: string | undefined;
    googleSolarApiKey: string | undefined;
  };
  externalBids: { samGovKey: string | undefined };
  /** Bid outreach: Google Places (New) key for the daily Texas company search. */
  outreach: { placesKey: string | undefined };
  mail: {
    smtpUrl: string | undefined;
    from: string | undefined;
    outboxDir: string;
    postalAddress: string | undefined;
  };
  /** null when MAILER_URL / MAILER_SHARED_SECRET are not set. */
  mailer: { url: string; publicOrigin: string; sharedSecret: string } | null;
  worker: { concurrency: number };
  payments: {
    stripeSecretKey: string | undefined;
    stripeWebhookSecret: string | undefined;
    stripePriceId: string | undefined;
    planCode: string;
  };
  telemetry: { otlpEndpoint: string | undefined; serviceName: string };
  /** Error-alert webhook (item 31). Null when ALERT_WEBHOOK_URL is not set: log-only mode. */
  alerts: { webhookUrl: string | null };
  /** Web Push (VAPID). All three unset = push delivery is not connected. */
  push: {
    vapidPublicKey: string | undefined;
    vapidPrivateKey: string | undefined;
    subject: string | undefined;
  };
}

export class ConfigError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid API configuration:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`);
    this.name = 'ConfigError';
  }
}

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/** Public PKCE client registered by infra/dev-idp when DEV_IDP_CLIENT_ID is not set there either. */
export const DEV_IDP_DEFAULT_CLIENT_ID = 'fieldline-api-dev';

/**
 * The stand-in provider is never available in production. In development it defaults to the
 * dev-idp's own default client, so `npm run dev` signs in without extra configuration; in tests it
 * is only enabled explicitly (or through the OIDC test seam).
 */
function devIdpSettings(env: Env): OidcClientSettings | null {
  if (env.NODE_ENV === 'production') return null;
  const clientId =
    env.DEV_IDP_CLIENT_ID ??
    (env.NODE_ENV === 'development' ? DEV_IDP_DEFAULT_CLIENT_ID : undefined);
  if (!clientId) return null;
  return {
    issuer: env.DEV_IDP_ISSUER.replace(/\/+$/, ''),
    clientId,
    clientSecret: env.DEV_IDP_CLIENT_SECRET,
  };
}

export function loadConfig(source: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`),
    );
  }
  const env = parsed.data;
  const microsoftConfigured =
    env.MICROSOFT_TENANT_ID && env.MICROSOFT_CLIENT_ID && env.MICROSOFT_CLIENT_SECRET;

  return {
    env: env.NODE_ENV,
    isProduction: env.NODE_ENV === 'production',
    logLevel: env.LOG_LEVEL,
    server: { host: env.API_HOST, port: env.API_PORT, trustProxy: env.TRUST_PROXY },
    appOrigin: new URL(env.APP_ORIGIN).origin,
    apiOrigin: new URL(env.API_ORIGIN).origin,
    database: {
      url: env.DATABASE_URL,
      testUrl: env.TEST_DATABASE_URL,
      appUrl: env.APP_DATABASE_URL,
      testAppUrl: env.TEST_APP_DATABASE_URL,
      poolMax: env.DATABASE_POOL_MAX,
    },
    session: {
      secret: env.SESSION_SECRET,
      idleTimeoutMinutes: env.SESSION_IDLE_TIMEOUT_MINUTES,
      absoluteTimeoutHours: env.SESSION_ABSOLUTE_TIMEOUT_HOURS,
    },
    auth: {
      rateLimitPerMinute: env.AUTH_RATE_LIMIT_PER_MINUTE,
      returnToOrigins: splitList(env.AUTH_RETURN_TO_ORIGINS).map((value) => new URL(value).origin),
      platformAdminUserIds: splitList(env.PLATFORM_ADMIN_USER_IDS),
    },
    abuse: {
      apiRateLimitPerMinute: env.API_RATE_LIMIT_PER_MINUTE,
      failureThreshold: env.ABUSE_FAILURE_THRESHOLD,
      readAlertThreshold: env.ABUSE_READ_ALERT_THRESHOLD,
      blockMinutes: env.ABUSE_BLOCK_MINUTES,
    },
    exposeApiDocs: env.EXPOSE_API_DOCS ?? env.NODE_ENV !== 'production',
    oidc: {
      microsoft: microsoftConfigured
        ? {
            tenantId: env.MICROSOFT_TENANT_ID as string,
            issuer: `https://login.microsoftonline.com/${env.MICROSOFT_TENANT_ID}/v2.0`,
            clientId: env.MICROSOFT_CLIENT_ID as string,
            clientSecret: env.MICROSOFT_CLIENT_SECRET,
          }
        : null,
      google:
        env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
          ? {
              issuer: 'https://accounts.google.com',
              clientId: env.GOOGLE_CLIENT_ID,
              clientSecret: env.GOOGLE_CLIENT_SECRET,
            }
          : null,
      devIdp: devIdpSettings(env),
    },
    storage: {
      driver: env.STORAGE_DRIVER,
      localDir: env.STORAGE_LOCAL_DIR,
      encryptionKey: env.STORAGE_ENCRYPTION_KEY,
      maxUploadBytes: env.STORAGE_MAX_UPLOAD_BYTES,
      signedUrlTtlSeconds: env.STORAGE_SIGNED_URL_TTL_SECONDS,
      s3: {
        bucket: env.S3_BUCKET,
        region: env.S3_REGION,
        endpoint: env.S3_ENDPOINT,
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        forcePathStyle: env.S3_FORCE_PATH_STYLE,
      },
    },
    jobsitePhotoScanner: env.ENTERPRISE_MEDIA_CLAMD_HOST
      ? { host: env.ENTERPRISE_MEDIA_CLAMD_HOST, port: env.ENTERPRISE_MEDIA_CLAMD_PORT }
      : null,
    vision: { url: env.VISION_URL, serviceToken: env.VISION_SERVICE_TOKEN },
    roofDamage: {
      anthropicApiKey: env.ANTHROPIC_API_KEY,
      model: env.ROOF_DAMAGE_MODEL ?? 'claude-opus-5-5',
    },
    openModel:
      env.OPEN_MODEL_BASE_URL || env.OPEN_MODEL_API_KEY
        ? {
            baseUrl: env.OPEN_MODEL_BASE_URL ?? HUGGING_FACE_ROUTER_URL,
            apiKey: env.OPEN_MODEL_API_KEY,
            model: env.OPEN_MODEL_NAME ?? 'Qwen/Qwen2.5-VL-7B-Instruct',
          }
        : null,
    homeAi: env.HOME_AI_BASE_URL
      ? {
          baseUrl: env.HOME_AI_BASE_URL,
          apiKey: env.HOME_AI_API_KEY,
          model: env.HOME_AI_MODEL ?? 'qwen2.5:14b-instruct',
        }
      : null,
    qwenChat: env.QWEN_CHAT_BASE_URL
      ? { baseUrl: env.QWEN_CHAT_BASE_URL, apiKey: env.QWEN_CHAT_API_KEY, model: env.QWEN_CHAT_MODEL ?? 'qwen2.5:7b-instruct' }
      : null,
    market: {
      blsApiKey: env.BLS_API_KEY,
      serpApiKey: env.SERPAPI_API_KEY,
      googlePlacesApiKey: env.GOOGLE_PLACES_API_KEY,
    },
    imagery: {
      googleMapTilesApiKey: env.GOOGLE_MAP_TILES_API_KEY,
      googleSolarApiKey: env.GOOGLE_SOLAR_API_KEY,
    },
    externalBids: { samGovKey: env.SAM_GOV_API_KEY },
    outreach: { placesKey: env.GOOGLE_PLACES_API_KEY },
    mail: {
      smtpUrl: env.SMTP_URL,
      from: env.MAIL_FROM,
      outboxDir: env.MAIL_OUTBOX_DIR,
      postalAddress: env.MAIL_POSTAL_ADDRESS,
    },
    mailer:
      env.MAILER_URL && env.MAILER_SHARED_SECRET
        ? {
            url: env.MAILER_URL.replace(/\/+$/, ''),
            publicOrigin: (env.MAILER_PUBLIC_ORIGIN ?? env.MAILER_URL).replace(/\/+$/, ''),
            sharedSecret: env.MAILER_SHARED_SECRET,
          }
        : null,
    worker: { concurrency: env.WORKER_CONCURRENCY },
    payments: {
      stripeSecretKey: env.STRIPE_SECRET_KEY,
      stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET,
      stripePriceId: env.STRIPE_PRICE_ID,
      planCode: env.STRIPE_PLAN_CODE ?? 'standard',
    },
    telemetry: {
      otlpEndpoint: env.OTEL_EXPORTER_OTLP_ENDPOINT,
      serviceName: env.OTEL_SERVICE_NAME,
    },
    alerts: { webhookUrl: env.ALERT_WEBHOOK_URL ?? null },
    push: {
      vapidPublicKey: env.WEB_PUSH_VAPID_PUBLIC_KEY,
      vapidPrivateKey: env.WEB_PUSH_VAPID_PRIVATE_KEY,
      subject: env.WEB_PUSH_SUBJECT,
    },
  };
}
