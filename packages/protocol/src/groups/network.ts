import { Schema } from "effect"
import { HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/http-api"
import { ServiceUnavailableError, InvalidRequestError } from "../errors.js"

export const EgressInfo = Schema.Struct({
  proxy: Schema.Struct({
    https: Schema.NullOr(Schema.String),
    http: Schema.NullOr(Schema.String),
    noProxy: Schema.NullOr(Schema.String),
  }),
  ip: Schema.NullOr(Schema.String),
})

export const ProxyRequest = Schema.Struct({
  url: Schema.String,
  method: Schema.Union([Schema.Literal("GET"), Schema.Literal("POST")]),
  headers: Schema.Record(Schema.String, Schema.String),
  timeout: Schema.optional(Schema.Number),
})

export const ProxyResponse = Schema.Struct({
  status: Schema.Number,
  statusText: Schema.String,
  body: Schema.String,
})

export const FingerprintData = Schema.Struct({
  userAgent: Schema.String,
  clientName: Schema.String,
  version: Schema.String,
  channel: Schema.String,
  ip: Schema.String,
  screenResolution: Schema.String,
  timezone: Schema.String,
  language: Schema.String,
  platform: Schema.String,
  hardwareConcurrency: Schema.Number,
  deviceMemory: Schema.Number,
  colorDepth: Schema.Number,
  pixelRatio: Schema.Number,
  id: Schema.String,
})

export const FingerprintRequest = Schema.Struct({
  fingerprint: Schema.NullOr(FingerprintData),
})

export const SubscriptionNodeSchema = Schema.Struct({
  name: Schema.String,
  type: Schema.String,
  server: Schema.String,
  port: Schema.Number,
  delay: Schema.NullOr(Schema.Number),
})

export const SubscriptionSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  updatedAt: Schema.optional(Schema.String),
  nodes: Schema.Array(SubscriptionNodeSchema),
})

export const ProxyRuntimeStatusSchema = Schema.Struct({
  mode: Schema.Union([Schema.Literal("direct"), Schema.Literal("simple"), Schema.Literal("subscription")]),
  simpleProxy: Schema.NullOr(Schema.String),
  activeSubscriptionId: Schema.NullOr(Schema.String),
  activeNodeName: Schema.NullOr(Schema.String),
  runningPort: Schema.NullOr(Schema.Number),
  controllerPort: Schema.NullOr(Schema.Number),
  kernelReady: Schema.Boolean,
  subscriptions: Schema.Array(SubscriptionSchema),
})

export const ProxyModePayload = Schema.Struct({
  mode: Schema.Union([Schema.Literal("direct"), Schema.Literal("simple"), Schema.Literal("subscription")]),
  simpleProxy: Schema.optional(Schema.NullOr(Schema.String)),
  activeSubscriptionId: Schema.optional(Schema.NullOr(Schema.String)),
  activeNodeName: Schema.optional(Schema.NullOr(Schema.String)),
})

export const UpsertSubscriptionPayload = Schema.Struct({
  id: Schema.optional(Schema.String),
  name: Schema.String,
  url: Schema.String,
})

export const SubscriptionIdPayload = Schema.Struct({
  id: Schema.String,
})

export const NetworkGroup = HttpApiGroup.make("server.network")
  .add(
    HttpApiEndpoint.get("network.egress", "/api/experimental/network/egress", {
      success: EgressInfo,
      error: ServiceUnavailableError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.network.egress",
        summary: "Check network egress",
        description:
          "Report the proxy variables this service process runs with and the public IP it reaches through them. Model requests leave from this process, so this is the path a real model request takes: the proxy variables decide whether it goes through the configured proxy or direct.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("network.proxy", "/api/experimental/network/proxy", {
      payload: ProxyRequest,
      success: ProxyResponse,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.network.proxy",
        summary: "Proxy an HTTP request",
        description:
          "Experimental: may change without compatibility guarantees. Make an HTTP request from the service process on behalf of the renderer, avoiding browser CORS restrictions. Used by the custom-model test-connection flow.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("network.fingerprint", "/api/experimental/network/fingerprint", {
      payload: FingerprintRequest,
      success: Schema.Struct({ ok: Schema.Boolean }),
      error: InvalidRequestError,
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.network.fingerprint",
        summary: "Update client fingerprint",
        description:
          "Experimental: Set or clear the client fingerprint that overrides default request headers. Pass null to restore original values.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.get("network.proxyState", "/api/experimental/network/proxy-state", {
      success: ProxyRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.network.proxyState",
        summary: "Get proxy and subscription state",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("network.proxyMode", "/api/experimental/network/proxy-mode", {
      payload: ProxyModePayload,
      success: ProxyRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.network.proxyMode",
        summary: "Update proxy mode and active node",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("network.subscriptionsUpsert", "/api/experimental/network/subscriptions/upsert", {
      payload: UpsertSubscriptionPayload,
      success: ProxyRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.network.subscriptionsUpsert",
        summary: "Create or update a proxy subscription",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("network.subscriptionsDelete", "/api/experimental/network/subscriptions/delete", {
      payload: SubscriptionIdPayload,
      success: ProxyRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.network.subscriptionsDelete",
        summary: "Delete a proxy subscription",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("network.subscriptionsFetch", "/api/experimental/network/subscriptions/fetch", {
      payload: SubscriptionIdPayload,
      success: ProxyRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.network.subscriptionsFetch",
        summary: "Fetch and parse a proxy subscription",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .add(
    HttpApiEndpoint.post("network.subscriptionsTest", "/api/experimental/network/subscriptions/test", {
      payload: SubscriptionIdPayload,
      success: ProxyRuntimeStatusSchema,
      error: [InvalidRequestError, ServiceUnavailableError],
    }).annotateMerge(
      OpenApi.annotations({
        identifier: "experimental.network.subscriptionsTest",
        summary: "Test latency of all nodes in a subscription",
        description: "Experimental: may change without compatibility guarantees.",
      }),
    ),
  )
  .annotateMerge(
    OpenApi.annotations({
      title: "network",
      description: "Experimental network egress routes.",
    }),
  )
