import {
  type ApiErrorOptions,
  AuthenticationError,
  assertCapability,
  assertServerRuntime,
  BadRequestError,
  type Capabilities,
  ConfigError,
  type FetchLike,
  GatewayServerError,
  type HttpClientConfig,
  type HttpResponse,
  type IdempotencyStore,
  InvalidArgumentError,
  MemoryIdempotencyStore,
  OutcomeUnknownError,
  type RawWebhookRequest,
  Redactor,
  type RequestEvent,
  type RequestSpec,
  type ResponseEvent,
  request,
  runIdempotent,
} from "@bawabajs/core";
import { FAWRY_CAPABILITIES, type FawryCapability, GATEWAY } from "./constants.js";
import { cancelSignature, chargeSignature, refundSignature, statusSignature } from "./signature.js";
import { constructNotification, type FawryNotification, type FawryNotificationReport, inspectNotification } from "./webhooks.js";

export const FAWRY_HOSTS: Readonly<Record<FawryMode, string>> = Object.freeze({
  staging: "https://atfawry.fawrystaging.com",
  production: "https://www.atfawry.com",
});

export type FawryMode = "staging" | "production";

export interface FawryConfig {
  readonly merchantCode: string;
  readonly secureKey: string;
  readonly mode: FawryMode;
  readonly language?: string;
  readonly baseUrl?: string;
  readonly allowBeta?: boolean;
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly onRequest?: (event: RequestEvent) => void;
  readonly onResponse?: (event: ResponseEvent) => void;
  readonly idempotencyStore?: IdempotencyStore;
}

export interface FawryCallOptions {
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
}

export interface FawryReadOptions {
  readonly signal?: AbortSignal;
}

export interface FawryChargeItem {
  readonly itemId: string;
  readonly description?: string;
  readonly price: number;
  readonly quantity: number;
  readonly [field: string]: unknown;
}

export interface FawryChargeParams {
  readonly merchantRefNum: string;
  readonly paymentMethod: string;
  readonly amount: number;
  readonly customerProfileId?: string | null;
  readonly customerName?: string;
  readonly customerMobile?: string;
  readonly customerEmail?: string;
  readonly currencyCode?: string;
  readonly description?: string;
  readonly chargeItems?: readonly FawryChargeItem[];
  readonly language?: string;
  readonly [field: string]: unknown;
}

export interface FawryRefundParams {
  readonly referenceNumber: string;
  readonly refundAmount: number;
  readonly reason?: string | null;
  readonly [field: string]: unknown;
}

export interface FawryCancelParams {
  readonly orderRefNo: string;
  readonly lang?: string;
  readonly [field: string]: unknown;
}

export type FawryResponse = Readonly<Record<string, unknown>>;

const SUCCESS_CODE = "200";
const AUTHENTICATION_CODES: ReadonlySet<string> = new Set(["9901", "9919"]);
const CHARGE_PATH = "/ECommerceWeb/Fawry/payments/charge";
const STATUS_PATH = "/ECommerceWeb/Fawry/payments/status/v2";
const REFUND_PATH = "/ECommerceWeb/Fawry/payments/refund";
const CANCEL_PATH = "/ECommerceWeb/api/orders/cancel-unpaid-order";
const CARD_KEY_PARTS = ["cardnumber", "cardno", "cvv", "cvc"];
const NUMERIC_CODE = /^\d{1,6}$/;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function assertConfig(config: FawryConfig): void {
  if (!isRecord(config)) {
    throw new ConfigError("The Fawry configuration must be an object", { gateway: GATEWAY });
  }

  if (!nonEmptyString(config.merchantCode) || !nonEmptyString(config.secureKey)) {
    throw new ConfigError("Fawry needs a merchantCode and a secureKey", { gateway: GATEWAY });
  }

  if (!Object.hasOwn(FAWRY_HOSTS, config.mode)) {
    throw new ConfigError('The Fawry mode must be "staging" or "production"', { gateway: GATEWAY });
  }

  if (config.language !== undefined && !nonEmptyString(config.language)) {
    throw new ConfigError("The Fawry language must be a non-empty string", { gateway: GATEWAY });
  }
}

function normalizeName(name: string): string {
  return name.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
}

// "pan" counts only as a whole word (PAN, cardPan, card_pan), so names such as "company" pass.
function isCardKey(name: string): boolean {
  const normalized = normalizeName(name);
  const words = name
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/);

  return words.includes("pan") || CARD_KEY_PARTS.some((part) => normalized.includes(part));
}

// Every depth is checked: card data inside chargeItems or any nested object is refused too.
function assertNoCardData(value: unknown, seen: Set<object>): void {
  if (typeof value !== "object" || value === null || seen.has(value)) {
    return;
  }

  seen.add(value);

  for (const [name, item] of Object.entries(value)) {
    if (isCardKey(name)) {
      throw new InvalidArgumentError(`Bawaba never sends raw card data: remove "${name}"`, { gateway: GATEWAY });
    }

    assertNoCardData(item, seen);
  }
}

// No method accepts raw card data, and the client sets merchantCode and signature itself, whatever their spelling.
function assertParams(params: unknown, required: readonly string[], reserved: readonly string[]): asserts params is Readonly<Record<string, unknown>> {
  if (!isRecord(params)) {
    throw new InvalidArgumentError("The Fawry parameters must be an object", { gateway: GATEWAY });
  }

  assertNoCardData(params, new Set());

  const reservedNames = new Set(reserved.map(normalizeName));

  for (const name of Object.keys(params)) {
    if (reservedNames.has(normalizeName(name))) {
      throw new InvalidArgumentError(`"${name}" is set by the client from its configuration`, { gateway: GATEWAY });
    }
  }

  for (const name of required) {
    if (!nonEmptyString(params[name])) {
      throw new InvalidArgumentError(`"${name}" must be a non-empty string`, { gateway: GATEWAY });
    }
  }
}

function statusCodeOf(data: unknown): string | undefined {
  const code = isRecord(data) ? data.statusCode : undefined;

  return typeof code === "string" || typeof code === "number" ? String(code) : undefined;
}

// Fawry reports failures inside HTTP 200 responses. Nothing here may throw a never-sent error: the request has
// reached Fawry, so a failure keeps the idempotency claim (TECHNICAL_SPECIFICATIONS §3.3).
function checkResponse(response: HttpResponse, spec: RequestSpec): FawryResponse {
  const code = statusCodeOf(response.data);

  if (code === SUCCESS_CODE) {
    return response.data as FawryResponse;
  }

  const options: ApiErrorOptions = {
    gateway: GATEWAY,
    status: response.status,
    headers: response.headers,
    requestId: response.requestId,
    raw: response.data,
  };

  if (code === undefined) {
    if (spec.kind === "mutation") {
      const cause = new GatewayServerError(`${GATEWAY} returned a response without a statusCode`, options);

      throw new OutcomeUnknownError(`The outcome of ${spec.operation} is unknown`, {
        gateway: GATEWAY,
        operation: spec.operation,
        merchantReference: spec.merchantReference,
        cause,
      });
    }

    throw new GatewayServerError(`${GATEWAY} returned a response without a statusCode`, options);
  }

  // The body's text stays in raw: only a short numeric code goes into the message (TECHNICAL_SPECIFICATIONS §3.9).
  const shown = NUMERIC_CODE.test(code) ? `statusCode ${code}` : "an unexpected statusCode";
  const message = `${GATEWAY} returned ${shown} for ${spec.operation}`;

  throw AUTHENTICATION_CODES.has(code) ? new AuthenticationError(message, options) : new BadRequestError(message, options);
}

export class Fawry {
  static {
    Object.defineProperty(Fawry.prototype, Symbol.for("nodejs.util.inspect.custom"), { value: (): string => "Fawry [client]" });
  }

  readonly capabilities: Capabilities<FawryCapability> = FAWRY_CAPABILITIES;

  readonly charges: { readonly create: (params: FawryChargeParams, options?: FawryCallOptions) => Promise<FawryResponse> };
  readonly payments: { readonly status: (merchantRefNumber: string, options?: FawryReadOptions) => Promise<FawryResponse> };
  readonly refunds: { readonly create: (params: FawryRefundParams, options?: FawryCallOptions) => Promise<FawryResponse> };
  readonly orders: { readonly cancelUnpaid: (params: FawryCancelParams, options?: FawryCallOptions) => Promise<FawryResponse> };
  readonly webhooks: {
    readonly constructNotification: (input: RawWebhookRequest) => Promise<FawryNotification>;
    readonly inspectNotification: (input: unknown) => Promise<FawryNotificationReport>;
  };

  readonly #merchantCode: string;
  readonly #secureKey: string;
  readonly #language: string | undefined;
  readonly #allowBeta: boolean;
  readonly #http: HttpClientConfig;
  readonly #store: IdempotencyStore;

  constructor(config: FawryConfig) {
    assertServerRuntime(GATEWAY);
    assertConfig(config);

    this.#merchantCode = config.merchantCode;
    this.#secureKey = config.secureKey;
    this.#language = config.language;
    this.#allowBeta = config.allowBeta === true;
    this.#store = config.idempotencyStore ?? new MemoryIdempotencyStore();
    this.#http = {
      gateway: GATEWAY,
      baseUrl: config.baseUrl ?? FAWRY_HOSTS[config.mode],
      redactor: new Redactor([config.secureKey]),
      ...(config.fetch === undefined ? {} : { fetch: config.fetch }),
      ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
      ...(config.headers === undefined ? {} : { headers: config.headers }),
      ...(config.onRequest === undefined ? {} : { onRequest: config.onRequest }),
      ...(config.onResponse === undefined ? {} : { onResponse: config.onResponse }),
    };

    this.charges = { create: (params, options) => this.#createCharge(params, options) };
    this.payments = { status: (merchantRefNumber, options) => this.#status(merchantRefNumber, options) };
    this.refunds = { create: (params, options) => this.#createRefund(params, options) };
    this.orders = { cancelUnpaid: (params, options) => this.#cancelUnpaid(params, options) };

    const notificationOptions = { secureKey: config.secureKey, allowBeta: this.#allowBeta };

    this.webhooks = {
      constructNotification: (input) => constructNotification(input, notificationOptions),
      inspectNotification: (input) => inspectNotification(input, notificationOptions),
    };
  }

  // The escape hatch for endpoints the client doesn't wrap: the same pipeline, without signing or statusCode checks.
  request(spec: RequestSpec): Promise<HttpResponse> {
    return request(this.#http, spec);
  }

  toJSON(): string {
    return "Fawry [client]";
  }

  toString(): string {
    return "Fawry [client]";
  }

  #assert(name: string): void {
    assertCapability(FAWRY_CAPABILITIES as Capabilities, name, { allowBeta: this.#allowBeta, gateway: GATEWAY });
  }

  async #send(spec: RequestSpec): Promise<FawryResponse> {
    return checkResponse(await request(this.#http, spec), spec);
  }

  // The fingerprint covers the unsigned body, merchantCode included, so clients for two merchants sharing a store
  // never replay each other's results.
  #mutate(spec: RequestSpec, unsigned: unknown, options: FawryCallOptions | undefined): Promise<FawryResponse> {
    const call = { store: this.#store, key: options?.idempotencyKey, gateway: GATEWAY, operation: spec.operation, params: unsigned, ...withSignal(options) };

    return runIdempotent(call, () => this.#send({ ...spec, ...withSignal(options) }));
  }

  async #createCharge(params: FawryChargeParams, options: FawryCallOptions | undefined): Promise<FawryResponse> {
    this.#assert("charges.create");
    assertParams(params, ["merchantRefNum", "paymentMethod"], ["merchantCode", "signature"]);
    this.#assert(`paymentMethod.${params.paymentMethod}`);

    const language = params.language ?? this.#language;
    const unsigned = { ...params, merchantCode: this.#merchantCode, ...(language === undefined ? {} : { language }) };
    const signature = await chargeSignature(unsigned, this.#secureKey);
    const spec: RequestSpec = {
      method: "POST",
      path: CHARGE_PATH,
      kind: "mutation",
      operation: "charges.create",
      merchantReference: params.merchantRefNum,
      json: { ...unsigned, signature },
    };

    return this.#mutate(spec, unsigned, options);
  }

  async #status(merchantRefNumber: string, options: FawryReadOptions | undefined): Promise<FawryResponse> {
    this.#assert("payments.status");

    if (!nonEmptyString(merchantRefNumber)) {
      throw new InvalidArgumentError("merchantRefNumber must be a non-empty string", { gateway: GATEWAY });
    }

    const signature = await statusSignature(this.#merchantCode, merchantRefNumber, this.#secureKey);
    const query = { merchantCode: this.#merchantCode, merchantRefNumber, signature };

    return this.#send({
      method: "GET",
      path: STATUS_PATH,
      kind: "read",
      operation: "payments.status",
      merchantReference: merchantRefNumber,
      query,
      ...withSignal(options),
    });
  }

  async #createRefund(params: FawryRefundParams, options: FawryCallOptions | undefined): Promise<FawryResponse> {
    this.#assert("refunds.create");
    assertParams(params, ["referenceNumber"], ["merchantCode", "signature"]);

    const unsigned = { ...params, merchantCode: this.#merchantCode };
    const signature = await refundSignature(unsigned, this.#secureKey);
    const spec: RequestSpec = {
      method: "POST",
      path: REFUND_PATH,
      kind: "mutation",
      operation: "refunds.create",
      merchantReference: params.referenceNumber,
      json: { ...unsigned, signature },
    };

    return this.#mutate(spec, unsigned, options);
  }

  async #cancelUnpaid(params: FawryCancelParams, options: FawryCallOptions | undefined): Promise<FawryResponse> {
    this.#assert("orders.cancelUnpaid");
    assertParams(params, ["orderRefNo"], ["merchantAccount", "signature"]);

    const lang = params.lang ?? this.#language;
    const withLang = lang === undefined ? {} : { lang };
    const unsigned = { ...params, merchantAccount: this.#merchantCode, ...withLang };
    const signature = await cancelSignature({ merchantAccount: this.#merchantCode, orderRefNo: params.orderRefNo, ...withLang }, this.#secureKey);
    const spec: RequestSpec = {
      method: "POST",
      path: CANCEL_PATH,
      kind: "mutation",
      operation: "orders.cancelUnpaid",
      merchantReference: params.orderRefNo,
      json: { ...unsigned, signature },
    };

    return this.#mutate(spec, unsigned, options);
  }
}

function withSignal(options: FawryReadOptions | undefined): { signal?: AbortSignal } {
  return options?.signal === undefined ? {} : { signal: options.signal };
}
