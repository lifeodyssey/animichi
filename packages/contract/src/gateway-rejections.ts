/**
 * Gateway rejection envelopes as OpenAPI schema branches.
 *
 * The edge gateway answers its own rejections in ONE nested envelope —
 * `{ error: { code, message? } }` (`workers/api/src/gateway/responses.ts`) —
 * which is not the oRPC `{ defined, code, status, message, data }` shape the
 * error registry declares. Every authenticated route the edge fronts can
 * therefore answer either shape: the service's defined oRPC errors when the
 * forward completes, the gateway's nested envelope when the edge itself
 * refuses the request (an absent/rejected bearer, an unverifiable credential,
 * a write-limiter outage). The builders here extend an emitted operation's
 * error responses with branches for that nested envelope, so the published
 * document accepts what the wire actually carries.
 */

import type { OpenAPI } from "@orpc/contract";

/** The nested `{ error: { code, message? } }` envelope one status carries at the edge. */
export function gatewayEnvelopeBranch(codes: readonly string[]): OpenAPI.SchemaObject {
  return {
    type: "object",
    additionalProperties: false,
    properties: {
      error: {
        type: "object",
        additionalProperties: false,
        properties: { code: { type: "string", enum: [...codes] }, message: { type: "string" } },
        required: ["code"],
      },
    },
    required: ["error"],
  };
}

function mergeBranches(schema: OpenAPI.SchemaObject | OpenAPI.ReferenceObject | undefined, branch: OpenAPI.SchemaObject): OpenAPI.SchemaObject {
  if (schema === undefined || "$ref" in schema || schema.oneOf === undefined) {
    throw new Error("the emitted error response must be a oneOf composition before gateway envelopes can merge into it");
  }
  return { ...schema, oneOf: [...schema.oneOf, branch] };
}

/**
 * An OpenAPI `spec` transform that appends the gateway rejection envelope to
 * an operation's documented `401`/`503` responses. `envelopes` maps the status
 * to the literal codes the edge emits for that operation's gates; the oRPC
 * branches the error map generated stay first and unchanged.
 */
export function gatewayRejectionEnvelopes(envelopes: Readonly<Record<string, readonly string[]>>) {
  return (operation: OpenAPI.OperationObject): OpenAPI.OperationObject => {
    const responses = { ...operation.responses };
    for (const [status, codes] of Object.entries(envelopes)) {
      const response = responses[status] as OpenAPI.ResponseObject;
      responses[status] = {
        ...response,
        content: {
          "application/json": {
            schema: mergeBranches(response.content?.["application/json"]?.schema, gatewayEnvelopeBranch(codes)),
          },
        },
      };
    }
    return { ...operation, responses };
  };
}
