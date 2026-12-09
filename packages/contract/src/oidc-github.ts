/**
 * @animichi/contract/oidc-github — reusable GitHub Actions OIDC verifier.
 *
 * Migration Executor (spec §"Trigger authentication"): CI jobs present the
 * built-in GitHub OIDC token (jose, RS256 against GitHub's JWKS); the
 * migrator verifies it and then enforces a per-environment-anchored claims
 * allowlist. The JWKS source is constructor-injected so tests sign with a
 * local key pair while production points at
 * https://token.actions.githubusercontent.com/.well-known/jwks.
 *
 * MED-2 (issue #1051 amendment) forbids the OR form (`ref==main OR
 * environment==production`). Each target environment is enforced by a
 * dedicated worker with its own anchored rule:
 *   - staging: ref == refs/heads/main AND environment == staging
 *   - production: sub == repo:{repo}:environment:production, OR
 *     ref == refs/heads/main AND environment == production
 * The disjunction in the production policy is fine — the two branches are
 * independently fully-anchored shapes, not a weak `ref OR environment`.
 * Prior art: the edge worker's verifier (workers/api/src/identity/auth.ts)
 * and @animichi/contract/jwt (the Neon Auth EdDSA token).
 */

import { jwtVerify, type JWTClaimVerificationOptions, type JWTPayload, type JWTVerifyGetKey } from "jose";

/** GitHub Actions OIDC issuer (fixed by GitHub; not forgeable). */
export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";

/** Claims GitHub's OIDC token carries for an environment-scoped deploy job. */
export interface GitHubOidcClaims {
  iss?: string;
  aud?: string | string[];
  sub?: string;
  ref?: string;
  repository?: string;
  workflow_ref?: string;
  job_workflow_ref?: string;
  environment?: string;
  sha?: string;
}

/**
 * The per-environment claims allowlist. `refAllow` is the ref-and-environment
 * anchored shape (staging); `subAllow` is the fully-qualified sub anchor
 * (production). `trustedWorkflowRefs` restricts workflow_ref/job_workflow_ref
 * to the deploy workflows that may present a token.
 */
export interface GitHubOidcPolicy {
  issuer: string;
  audience: string;
  repository: string;
  refAllow: { ref: string; environment?: string }[];
  subAllow: string[];
  trustedWorkflowRefs: string[];
}

export type GitHubOidcAllowlistResult =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * `keysUnavailable` marks the one failure that says nothing about the caller: no usable signing
 * key set could be obtained (timeout, connection failure, an unusable answer). It is transient and
 * the caller may retry; every other failure is a verdict on the token and stays final. The reason
 * of an unavailable result names what went wrong for the Worker's own log, never for a response.
 */
export type GitHubOidcVerificationResult =
  | { ok: true; claims: GitHubOidcClaims }
  | { ok: false; reason: string; keysUnavailable?: true };

function isNonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function audienceMatches(policy: GitHubOidcPolicy, audience: GitHubOidcClaims["aud"]): boolean {
  if (typeof audience === "string") return audience === policy.audience;
  return Array.isArray(audience) ? audience.some((entry) => entry === policy.audience) : false;
}

function trustedWorkflow(claim: unknown, policy: GitHubOidcPolicy): boolean {
  return typeof claim === "string" && policy.trustedWorkflowRefs.includes(claim);
}

function refAnchored(claims: GitHubOidcClaims, policy: GitHubOidcPolicy): boolean {
  return policy.refAllow.some(
    (shape) =>
      claims.ref === shape.ref &&
      (shape.environment === undefined || claims.environment === shape.environment),
  );
}

function subAnchored(claims: GitHubOidcClaims, policy: GitHubOidcPolicy): boolean {
  return isNonEmpty(claims.sub) && policy.subAllow.includes(claims.sub);
}

/**
 * MED-2: the token must match one fully-anchored shape for this environment —
 * the ref+environment pair, or the environment-scoped sub. The disjunction is
 * between two independently complete anchors, never between two halves of one.
 */
function environmentAnchored(claims: GitHubOidcClaims, policy: GitHubOidcPolicy): boolean {
  return refAnchored(claims, policy) || subAnchored(claims, policy);
}

/**
 * Every workflow ref the token carries must be a trusted deploy workflow, and
 * at least one must be present — a token naming no workflow at all is rejected
 * fail-closed. A ref that is present but not a string counts as carried and
 * untrusted: `claims` comes from an unverified payload, so a non-string here is
 * a forged shape, not an absent claim.
 */
function workflowRefsTrusted(claims: GitHubOidcClaims, policy: GitHubOidcPolicy): boolean {
  const carried = [claims.workflow_ref, claims.job_workflow_ref].filter(
    (ref) => ref !== undefined,
  );
  return carried.length > 0 && carried.every((ref) => trustedWorkflow(ref, policy));
}

/**
 * The pure claims allowlist (testable without jose). Enforces audience,
 * issuer, repository, the workflow_ref/job_workflow_ref deploy-workflow
 * constraint, and the per-environment ref/sub anchor exactly per MED-2.
 * At least one of workflow_ref/job_workflow_ref must be present and trusted;
 * a token carrying neither (or an untrusted one) is rejected fail-closed.
 */
export function enforceGitHubOidcAllowlist(
  claims: GitHubOidcClaims,
  policy: GitHubOidcPolicy,
): GitHubOidcAllowlistResult {
  if (claims.iss !== policy.issuer) {
    return { ok: false, reason: `untrusted issuer ${claims.iss ?? "(missing)"}` };
  }
  if (!audienceMatches(policy, claims.aud)) {
    return { ok: false, reason: `audience not allowed for this project` };
  }
  if (claims.repository !== policy.repository) {
    return { ok: false, reason: `untrusted repository ${claims.repository ?? "(missing)"}` };
  }
  if (!workflowRefsTrusted(claims, policy)) {
    return { ok: false, reason: `workflow_ref/job_workflow_ref not a trusted deploy workflow` };
  }
  if (!environmentAnchored(claims, policy)) {
    return { ok: false, reason: `claims not anchored to the target environment (MED-2)` };
  }
  return { ok: true };
}

export interface GitHubOidcVerifier {
  verify(token: string): Promise<GitHubOidcVerificationResult>;
}

/**
 * GitHub's OIDC token always carries `exp`
 * (https://docs.github.com/en/actions/reference/security/oidc); jose checks it
 * only when present, so it is required. GitHub documents no lifetime, so no
 * `maxTokenAge` is set: a guessed bound would refuse a legitimate deploy.
 */
const GITHUB_OIDC_TOKEN_CLAIMS = {
  requiredClaims: ["exp"],
} satisfies JWTClaimVerificationOptions;

/**
 * jose raises these two when a key set WAS obtained and none (or more than one) of its keys fits the
 * token: that is a verdict on the token. Matched by `code`, not `instanceof`, because the key set
 * the Worker injects may come from another copy of jose than this verifier's.
 */
const KEY_SET_VERDICT_CODES = ["ERR_JWKS_NO_MATCHING_KEY", "ERR_JWKS_MULTIPLE_MATCHING_KEYS"];

class KeySetUnavailable extends Error {}

function thrownCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

/**
 * Whatever else a key lookup throws means no usable key set was obtained, and is reported as such
 * instead of as a bad token. Both outcomes refuse the request; only the answer differs.
 */
function unavailableWhenNoKeySet(jwks: JWTVerifyGetKey): JWTVerifyGetKey {
  return async (header, token) => {
    try {
      return await jwks(header, token);
    } catch (error) {
      if (KEY_SET_VERDICT_CODES.some((code) => code === thrownCode(error))) throw error;
      throw new KeySetUnavailable(error instanceof Error ? error.name : "unknown error");
    }
  };
}

function verificationFailure(error: unknown): GitHubOidcVerificationResult {
  if (error instanceof KeySetUnavailable) {
    return { ok: false, reason: `OIDC signing keys unavailable (${error.message})`, keysUnavailable: true };
  }
  return { ok: false, reason: "OIDC token failed signature, claim or expiry validation" };
}

/**
 * Factory returning the OIDC verifier. `jwks` is the injected get-key
 * (tests pass a local JWKS; production passes GitHub's remote JWKS).
 */
export function createGitHubOidcVerifier(
  policy: GitHubOidcPolicy,
  jwks: JWTVerifyGetKey,
): GitHubOidcVerifier {
  return {
    async verify(token: string): Promise<GitHubOidcVerificationResult> {
      let payload: JWTPayload;
      try {
        ({ payload } = await jwtVerify(token, unavailableWhenNoKeySet(jwks), {
          algorithms: ["RS256"],
          issuer: policy.issuer,
          audience: policy.audience,
          ...GITHUB_OIDC_TOKEN_CLAIMS,
        }));
      } catch (error) {
        return verificationFailure(error);
      }
      const allowed = enforceGitHubOidcAllowlist(payload, policy);
      return allowed.ok ? { ok: true, claims: payload } : allowed;
    },
  };
}
