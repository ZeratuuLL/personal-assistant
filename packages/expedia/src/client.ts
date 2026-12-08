/*
Copyright 2026 Expedia Group, Inc.

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.

Modified for Personal Assistant: adapted from src/adapter-client.ts of
ExpediaGroup/expedia-openclaw at b1ce841e98e31f058c5c8372ec1a2cb10d417e46.
Fixed service URL and Personal Assistant User-Agent; removed plugin
configuration, synthetic mode, logging, health and thumbnail rewriting; added
caller cancellation, a bounded timeout, success-shape checks and safe error
classification. See packages/expedia/NOTICE.
*/

import { classifyFailure, ExpediaError, type ExpediaEndpoint } from "./errors.js";
import type {
  SearchFlightsRequest,
  SearchFlightsResponse,
  SearchStaysRequest,
  SearchStaysResponse,
  SignupRequest,
  SignupResponse,
  TenantStatusResponse,
  VerificationRequest,
  VerificationResponse,
} from "./types.js";

/** The service documented by the official connector. */
export const EXPEDIA_SERVICE_URL = "https://www.expedia.com/product/expedia-in-openclaw";
export const EXPEDIA_USER_AGENT = "PersonalAssistant-Expedia/1";
export const EXPEDIA_DEFAULT_TIMEOUT_MS = 12_000;

export interface ExpediaClientOptions {
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

type Json = Record<string, unknown>;

function isJsonObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): boolean {
  return typeof value === "string" && value !== "";
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Direct client for Expedia's connector service. Each method makes exactly one
 * transport attempt, returns the provider's JSON unchanged on success and
 * otherwise throws an ExpediaError.
 */
export class ExpediaClient {
  readonly #fetch: typeof globalThis.fetch;
  readonly #timeoutMs: number;

  constructor({ fetch = globalThis.fetch, timeoutMs = EXPEDIA_DEFAULT_TIMEOUT_MS }: ExpediaClientOptions = {}) {
    this.#fetch = fetch;
    this.#timeoutMs = timeoutMs;
  }

  signup(contact: string, signal?: AbortSignal): Promise<SignupResponse> {
    const body: SignupRequest = { contact, contact_method: "email" };
    return this.#request("signup", "POST", "/v1/signup", () => true, body, undefined, signal);
  }

  verify(contact: string, code: string, signal?: AbortSignal): Promise<VerificationResponse> {
    const body: VerificationRequest = { contact, contact_method: "email", code };
    return this.#request(
      "verify",
      "POST",
      "/v1/signup/verify",
      (json) => nonEmptyString(json.token) && nonEmptyString(json.tenant_id),
      body,
      undefined,
      signal,
    );
  }

  tenant(token: string, signal?: AbortSignal): Promise<TenantStatusResponse> {
    return this.#request(
      "tenant",
      "GET",
      "/v1/tenant/me",
      (json) => typeof json.tenant_id === "string",
      undefined,
      token,
      signal,
    );
  }

  searchStays(token: string, request: SearchStaysRequest, signal?: AbortSignal): Promise<SearchStaysResponse> {
    return this.#request("stays", "POST", "/v1/search/stays", hasResults, request, token, signal);
  }

  searchFlights(token: string, request: SearchFlightsRequest, signal?: AbortSignal): Promise<SearchFlightsResponse> {
    return this.#request("flights", "POST", "/v1/search/flights", hasResults, request, token, signal);
  }

  async #request<T>(
    endpoint: ExpediaEndpoint,
    method: "GET" | "POST",
    path: string,
    isSuccess: (json: Json) => boolean,
    body: unknown,
    token: string | undefined,
    signal: AbortSignal | undefined,
  ): Promise<T> {
    if (signal?.aborted) throw new ExpediaError({ kind: "cancelled", endpoint });
    const timeout = AbortSignal.timeout(this.#timeoutMs);
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
      "User-Agent": EXPEDIA_USER_AGENT,
    };
    if (token !== undefined) headers.Authorization = `Bearer ${token}`;

    let status: number;
    let text: string;
    try {
      const response = await this.#fetch(`${EXPEDIA_SERVICE_URL}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      status = response.status;
      text = await response.text();
    } catch {
      throw new ExpediaError({ kind: signal?.aborted ? "cancelled" : "network", endpoint });
    }
    if (signal?.aborted) throw new ExpediaError({ kind: "cancelled", endpoint });

    const json = parseJson(text);
    if (status >= 200 && status < 300) {
      if (isJsonObject(json) && isSuccess(json)) return json as T;
      throw new ExpediaError({ kind: "unexpected", endpoint, status });
    }
    throw classifyFailure(endpoint, status, json);
  }
}

function hasResults(json: Json): boolean {
  return Array.isArray(json.results);
}
