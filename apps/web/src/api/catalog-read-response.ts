import { AnimeOverviewInput, CATALOG_ERROR_DEFS, PopularInput, WorkNotFoundData, catalogContract } from "@animichi/contract";
import { ORPCError } from "@orpc/client";
import type { OpenAPILinkOptions } from "@orpc/openapi-client/fetch";
import type { ApiClientContext } from "./context";

type CatalogRead = "popular" | "animeOverview";
type Interceptor = NonNullable<OpenAPILinkOptions<ApiClientContext>["interceptors"]>[number];

export function isCatalogRead(name: string | undefined): name is CatalogRead {
  return name === "popular" || name === "animeOverview";
}

// oRPC treats redirects as successes and non-JSON bodies as files.
export function checkCatalogResponse(response: Response): Response {
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const json = type === "application/json" && !response.headers.has("content-disposition");
  if (json && !response.redirected && (response.status === 200 || response.status === 404)) return response;
  void response.body?.cancel().catch(() => undefined);
  throw new Error("Invalid catalog response");
}

function catalogError(error: unknown, id: string | undefined) {
  const invalid = new ORPCError("BAD_GATEWAY", { message: "Invalid catalog response" });
  if (!id || !(error instanceof ORPCError) || !error.defined) return invalid;
  if (error.code !== "WORK_NOT_FOUND" || error.status !== 404) return invalid;
  const data = WorkNotFoundData.safeParse(error.data).data;
  if (error.data !== undefined && data?.bangumi_id !== id) return invalid;
  return new ORPCError("WORK_NOT_FOUND", { defined: true, status: 404, message: CATALOG_ERROR_DEFS.WORK_NOT_FOUND.message, data });
}

function requestedWork(name: CatalogRead, input: unknown) {
  if (name === "animeOverview") return AnimeOverviewInput.strict().parse(input).bangumi_id;
  PopularInput.strict().parse(input);
  return undefined;
}

function validatedOutput(name: CatalogRead, result: unknown, id: string | undefined) {
  const output = catalogContract[name]["~orpc"].outputSchema?.parse(result);
  if (!output || ("bangumi_id" in output && output.bangumi_id !== id)) throw new Error("Invalid catalog response");
  return output;
}

export const validateCatalogRead: Interceptor = async (call) => {
  if (!isCatalogRead(call.path[0])) return call.next();
  let id: string | undefined;
  try {
    id = requestedWork(call.path[0], call.input);
    return validatedOutput(call.path[0], await call.next(), id);
  } catch (error) {
    throw catalogError(error, id);
  }
};
