import {
  type ApiErrorOptions,
  AuthenticationError,
  assertCapability,
  assertNoCardData,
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
  SignatureVerificationError,
  safeEqualHex,
} from "@bawabajs/core";
import { APS_SHA_TYPES, type ApsShaType, GATEWAY, PAYFORT_CAPABILITIES, type PayfortCapability } from "./constants.js";
import { computeSignature } from "./signature.js";
import { constructFeedback, inspectFeedback, type PayfortFeedback, type PayfortFeedbackReport } from "./webhooks.js";

export type PayfortMode = "sandbox" | "production";

export interface PayfortHosts {
  // The hosted payment page the browser POSTs the form to.
  readonly checkout: string;
  // The origin of the server-to-server paymentApi.
  readonly api: string;
}

export const PAYFORT_HOSTS: Readonly<Record<PayfortMode, PayfortHosts>> = Object.freeze({
  sandbox: { checkout: "https://sbcheckout.payfort.com/FortAPI/paymentPage", api: "https://sbpaymentservices.payfort.com" },
  production: { checkout: "https://checkout.payfort.com/FortAPI/paymentPage", api: "https://paymentservices.payfort.com" },
});

export type PayfortLanguage = "en" | "ar";

export interface PayfortConfig {
  readonly merchantIdentifier: string;
  readonly accessCode: string;
  readonly requestPhrase: string;
  readonly responsePhrase: string;
  // Must match "Technical Settings" in the APS dashboard.
  readonly shaType: ApsShaType;
  readonly mode: PayfortMode;
  readonly language?: PayfortLanguage;
  readonly baseUrl?: string;
  readonly checkoutUrl?: string;
  readonly allowBeta?: boolean;
  readonly fetch?: FetchLike;
  readonly timeoutMs?: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly onRequest?: (event: RequestEvent) => void;
  readonly onResponse?: (event: ResponseEvent) => void;
  readonly idempotencyStore?: IdempotencyStore;
}

export interface PayfortCallOptions {
  readonly idempotencyKey?: string;
  readonly signal?: AbortSignal;
}

export interface PayfortReadOptions {
  readonly signal?: AbortSignal;
}

export type PayfortAmount = number | string;

export interface PayfortCheckoutParams {
  readonly command: "PURCHASE" | "AUTHORIZATION";
  readonly merchant_reference: string;
  readonly amount: PayfortAmount;
  readonly currency: string;
  readonly customer_email: string;
  readonly language?: string;
  readonly return_url?: string;
  readonly [field: string]: unknown;
}

export interface PayfortReference {
  readonly merchant_reference?: string;
  readonly fort_id?: string;
  readonly language?: string;
  readonly [field: string]: unknown;
}

export interface PayfortAmountParams extends PayfortReference {
  readonly amount: PayfortAmount;
  readonly currency: string;
}

export interface PayfortRefundParams extends PayfortAmountParams {
  readonly maintenance_reference?: string;
}

export interface PayfortFormPost {
  readonly action: string;
  readonly method: "POST";
  readonly fields: Readonly<Record<string, string>>;
}

export type PayfortResponse = Readonly<Record<string, unknown>>;

const API_PATH = "/FortAPI/paymentApi";
const RESPONSE_CODE = /^\d{5}$/;
const MINOR_UNITS = /^(0|[1-9]\d*)$/;
const CHECKOUT_RESERVED = ["access_code", "merchant_identifier", "signature"];
const RESERVED = ["command", "query_command", ...CHECKOUT_RESERVED];
const AUTHENTICATION_MESSAGES: ReadonlySet<string> = new Set(["008", "009", "010"]);
// Uncertain transaction, transaction pending and on hold: the money may have moved (payfort.md §5).
const UNKNOWN_STATUSES: ReadonlySet<string> = new Set(["15", "19", "20"]);
const UNCONFIRMED_MESSAGE = "777";

interface Operation {
  readonly name: PayfortCapability;
  readonly commandField: "command" | "query_command";
  readonly command: string;
  readonly success: string;
}

const CAPTURE: Operation = { name: "payments.capture", commandField: "command", command: "CAPTURE", success: "04" };
const VOID: Operation = { name: "payments.voidAuthorization", commandField: "command", command: "VOID_AUTHORIZATION", success: "08" };
const REFUND: Operation = { name: "payments.refund", commandField: "command", command: "REFUND", success: "06" };
const CHECK_STATUS: Operation = { name: "payments.checkStatus", commandField: "query_command", command: "CHECK_STATUS", success: "12" };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function normalizeName(name: string): string {
  return name.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
}

function assertConfig(config: PayfortConfig): void {
  if (!isRecord(config)) {
    throw new ConfigError("The APS configuration must be an object", { gateway: GATEWAY });
  }

  const credentials = [config.merchantIdentifier, config.accessCode, config.requestPhrase, config.responsePhrase];

  if (!credentials.every(nonEmptyString)) {
    throw new ConfigError("APS needs a merchantIdentifier, an accessCode, a requestPhrase and a responsePhrase", { gateway: GATEWAY });
  }

  if (config.requestPhrase === config.responsePhrase) {
    throw new ConfigError("The APS request and response phrases must differ", { gateway: GATEWAY });
  }

  if (!APS_SHA_TYPES.includes(config.shaType)) {
    throw new ConfigError('The APS shaType must be "SHA-256" or "SHA-512"', { gateway: GATEWAY });
  }

  if (!Object.hasOwn(PAYFORT_HOSTS, config.mode)) {
    throw new ConfigError('The APS mode must be "sandbox" or "production"', { gateway: GATEWAY });
  }

  if (config.language !== undefined && config.language !== "en" && config.language !== "ar") {
    throw new ConfigError('The APS language must be "en" or "ar"', { gateway: GATEWAY });
  }
}

function assertMinorUnits(value: unknown, name: string): void {
  const valid = typeof value === "number" ? Number.isSafeInteger(value) && value >= 0 : typeof value === "string" && MINOR_UNITS.test(value);

  if (!valid) {
    throw new InvalidArgumentError(`The APS ${name} must be a whole number of minor units (AED 10.00 is 1000)`, { gateway: GATEWAY });
  }
}

// No method accepts raw card data, and the client sets the command, credentials and signature itself.
function assertParams(params: unknown, required: readonly string[], reservedNames: readonly string[]): asserts params is Readonly<Record<string, unknown>> {
  if (!isRecord(params)) {
    throw new InvalidArgumentError("The APS parameters must be an object", { gateway: GATEWAY });
  }

  assertNoCardData(params, GATEWAY);

  const reserved = new Set(reservedNames.map(normalizeName));

  for (const name of Object.keys(params)) {
    if (reserved.has(normalizeName(name))) {
      throw new InvalidArgumentError(`"${name}" is set by the client`, { gateway: GATEWAY });
    }
  }

  for (const name of required) {
    if (!nonEmptyString(params[name])) {
      throw new InvalidArgumentError(`"${name}" must be a non-empty string`, { gateway: GATEWAY });
    }
  }
}

// payfort.md §3 and APS-09: capture, void, refund and check status need merchant_reference or fort_id.
function assertReference(params: Readonly<Record<string, unknown>>): void {
  if (!nonEmptyString(params.merchant_reference) && !nonEmptyString(params.fort_id)) {
    throw new InvalidArgumentError("APS needs merchant_reference or fort_id", { gateway: GATEWAY });
  }
}

// Called after assertReference, so one of the two is a non-empty string.
function referenceOf(params: Readonly<Record<string, unknown>>): string {
  return nonEmptyString(params.merchant_reference) ? params.merchant_reference : (params.fort_id as string);
}

function withSignal(options: PayfortReadOptions | undefined): { signal?: AbortSignal } {
  return options?.signal === undefined ? {} : { signal: options.signal };
}

export class Payfort {
  static {
    Object.defineProperty(Payfort.prototype, Symbol.for("nodejs.util.inspect.custom"), { value: (): string => "Payfort [client]" });
  }

  readonly capabilities: Capabilities<PayfortCapability> = PAYFORT_CAPABILITIES;

  readonly checkout: { readonly formFields: (params: PayfortCheckoutParams) => Promise<PayfortFormPost> };
  readonly payments: {
    readonly capture: (params: PayfortAmountParams, options?: PayfortCallOptions) => Promise<PayfortResponse>;
    readonly voidAuthorization: (params: PayfortReference, options?: PayfortCallOptions) => Promise<PayfortResponse>;
    readonly refund: (params: PayfortRefundParams, options?: PayfortCallOptions) => Promise<PayfortResponse>;
    readonly checkStatus: (params: PayfortReference, options?: PayfortReadOptions) => Promise<PayfortResponse>;
  };
  readonly webhooks: {
    readonly constructFeedback: (input: RawWebhookRequest) => Promise<PayfortFeedback>;
    readonly inspectFeedback: (input: unknown) => Promise<PayfortFeedbackReport>;
  };

  readonly #merchantIdentifier: string;
  readonly #accessCode: string;
  readonly #requestPhrase: string;
  readonly #responsePhrase: string;
  readonly #shaType: ApsShaType;
  readonly #language: string;
  readonly #checkoutUrl: string;
  readonly #allowBeta: boolean;
  readonly #http: HttpClientConfig;
  readonly #store: IdempotencyStore;

  constructor(config: PayfortConfig) {
    assertServerRuntime(GATEWAY);
    assertConfig(config);

    this.#merchantIdentifier = config.merchantIdentifier;
    this.#accessCode = config.accessCode;
    this.#requestPhrase = config.requestPhrase;
    this.#responsePhrase = config.responsePhrase;
    this.#shaType = config.shaType;
    this.#language = config.language ?? "en";
    this.#checkoutUrl = config.checkoutUrl ?? PAYFORT_HOSTS[config.mode].checkout;
    this.#allowBeta = config.allowBeta === true;
    this.#store = config.idempotencyStore ?? new MemoryIdempotencyStore();
    this.#http = {
      gateway: GATEWAY,
      baseUrl: config.baseUrl ?? PAYFORT_HOSTS[config.mode].api,
      redactor: new Redactor([config.accessCode, config.requestPhrase, config.responsePhrase]),
      ...(config.fetch === undefined ? {} : { fetch: config.fetch }),
      ...(config.timeoutMs === undefined ? {} : { timeoutMs: config.timeoutMs }),
      ...(config.headers === undefined ? {} : { headers: config.headers }),
      ...(config.onRequest === undefined ? {} : { onRequest: config.onRequest }),
      ...(config.onResponse === undefined ? {} : { onResponse: config.onResponse }),
    };

    this.checkout = { formFields: (params) => this.#formFields(params) };
    this.payments = {
      capture: (params, options) => this.#mutate(CAPTURE, params, ["amount"], options),
      voidAuthorization: (params, options) => this.#mutate(VOID, params, [], options),
      refund: (params, options) => this.#mutate(REFUND, params, ["amount"], options),
      checkStatus: (params, options) => this.#checkStatus(params, options),
    };

    const feedbackOptions = { responsePhrase: config.responsePhrase, shaType: config.shaType, allowBeta: this.#allowBeta };

    this.webhooks = {
      constructFeedback: (input) => constructFeedback(input, feedbackOptions),
      inspectFeedback: (input) => inspectFeedback(input, feedbackOptions),
    };
  }

  // The escape hatch for calls the client doesn't wrap: the same pipeline, without signing or response checks.
  request(spec: RequestSpec): Promise<HttpResponse> {
    return request(this.#http, spec);
  }

  toJSON(): string {
    return "Payfort [client]";
  }

  toString(): string {
    return "Payfort [client]";
  }

  #assert(name: string): void {
    assertCapability(PAYFORT_CAPABILITIES as Capabilities, name, { allowBeta: this.#allowBeta, gateway: GATEWAY });
  }

  // The access code goes into the browser form by APS's design (payfort.md §3); the phrases never do.
  async #formFields(params: PayfortCheckoutParams): Promise<PayfortFormPost> {
    const command = (params as { command?: unknown } | null)?.command;
    this.#assert(`checkout.${command === "PURCHASE" || command === "AUTHORIZATION" ? command : "invalid"}`);
    assertParams(params, ["merchant_reference", "currency", "customer_email"], CHECKOUT_RESERVED);
    assertMinorUnits(params.amount, "amount");

    const body = { ...params, access_code: this.#accessCode, merchant_identifier: this.#merchantIdentifier, language: params.language ?? this.#language };
    // Signing first refuses any value the recipe can't sign, so every field below is a string or a safe integer.
    const signature = await computeSignature(body, this.#requestPhrase, this.#shaType);
    const fields: Record<string, string> = {};

    for (const [name, value] of Object.entries(body)) {
      if (value !== null && value !== undefined) {
        fields[name] = String(value);
      }
    }

    return { action: this.#checkoutUrl, method: "POST", fields: { ...fields, signature } };
  }

  #prepare(operation: Operation, params: unknown, required: readonly string[]): Readonly<Record<string, unknown>> {
    this.#assert(operation.name);
    assertParams(params, operation === CHECK_STATUS || operation === VOID ? [] : ["currency"], RESERVED);
    assertReference(params);

    for (const name of required) {
      assertMinorUnits(params[name], name);
    }

    return {
      ...params,
      [operation.commandField]: operation.command,
      merchant_identifier: this.#merchantIdentifier,
      language: params.language ?? this.#language,
    };
  }

  async #spec(
    operation: Operation,
    unsigned: Readonly<Record<string, unknown>>,
    kind: "mutation" | "read",
    signal: { signal?: AbortSignal },
  ): Promise<RequestSpec> {
    const body = { ...unsigned, access_code: this.#accessCode };
    const signature = await computeSignature(body, this.#requestPhrase, this.#shaType);

    return {
      method: "POST",
      path: API_PATH,
      kind,
      operation: operation.name,
      merchantReference: referenceOf(unsigned),
      json: { ...body, signature },
      ...signal,
    };
  }

  // The fingerprint covers the body without the access code, so no credential reaches the idempotency store.
  async #mutate(operation: Operation, params: unknown, required: readonly string[], options: PayfortCallOptions | undefined): Promise<PayfortResponse> {
    const unsigned = this.#prepare(operation, params, required);
    const spec = await this.#spec(operation, unsigned, "mutation", withSignal(options));
    const call = { store: this.#store, key: options?.idempotencyKey, gateway: GATEWAY, operation: operation.name, params: unsigned, ...withSignal(options) };

    return runIdempotent(call, () => this.#send(operation, spec));
  }

  async #checkStatus(params: PayfortReference, options: PayfortReadOptions | undefined): Promise<PayfortResponse> {
    const unsigned = this.#prepare(CHECK_STATUS, params, []);

    return this.#send(CHECK_STATUS, await this.#spec(CHECK_STATUS, unsigned, "read", withSignal(options)));
  }

  async #send(operation: Operation, spec: RequestSpec): Promise<PayfortResponse> {
    const response = await request(this.#http, spec);

    return checkResponse(response, spec, operation, await this.#verified(response.data));
  }

  // Never throws: a response it can't sign is reported as unverified, because the request has reached APS.
  async #verified(data: unknown): Promise<boolean> {
    if (!isRecord(data)) {
      return false;
    }

    try {
      return safeEqualHex(await computeSignature(data, this.#responsePhrase, this.#shaType), data.signature);
    } catch {
      return false;
    }
  }
}

function unknownOutcome(spec: RequestSpec, cause: Error): OutcomeUnknownError {
  return new OutcomeUnknownError(`The outcome of ${spec.operation} is unknown`, {
    gateway: GATEWAY,
    operation: spec.operation,
    merchantReference: spec.merchantReference,
    cause,
  });
}

// APS reports failures inside HTTP 200 responses, and signs its responses with the response phrase. Nothing here may
// throw a never-sent error: the request has reached APS, so a failure keeps the idempotency claim.
function checkResponse(response: HttpResponse, spec: RequestSpec, operation: Operation, verified: boolean): PayfortResponse {
  const mutation = spec.kind === "mutation";

  if (!verified) {
    const error = new SignatureVerificationError(`The ${GATEWAY} response signature is missing or wrong`, { gateway: GATEWAY });

    throw mutation ? unknownOutcome(spec, error) : error;
  }

  const data = response.data as PayfortResponse;
  const options: ApiErrorOptions = { gateway: GATEWAY, status: response.status, headers: response.headers, requestId: response.requestId, raw: data };
  const code = typeof data.response_code === "string" ? data.response_code : "";

  if (!RESPONSE_CODE.test(code)) {
    const error = new GatewayServerError(`${GATEWAY} returned a response without a valid response_code`, options);

    throw mutation ? unknownOutcome(spec, error) : error;
  }

  const status = code.slice(0, 2);
  const message = code.slice(2);
  const text = `${GATEWAY} returned response_code ${code} for ${spec.operation}`;

  // Checked before the success status: 04777 is a capture APS processed but could not confirm.
  if (mutation && (UNKNOWN_STATUSES.has(status) || message === UNCONFIRMED_MESSAGE)) {
    throw unknownOutcome(spec, new GatewayServerError(text, options));
  }

  if (status === operation.success) {
    return data;
  }

  throw AUTHENTICATION_MESSAGES.has(message) ? new AuthenticationError(text, options) : new BadRequestError(text, options);
}
