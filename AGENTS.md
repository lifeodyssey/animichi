# Animichi

Animichi serves anime location search and route planning. Read the nearest package AGENTS.md and the relevant guide under docs/agents before changing a package. Read docs/DOCS_POLICY.md before writing docs. Keep working files out of the root.

## Boundaries

- The API edge verifies the web identity. The users service trusts only the identity forwarded by the edge. Keep the shared contract in packages/contract and the single Prisma migration chain in packages/db-schema. Keep the native Pi runtime in the API Worker.
- No third-party upstream requests from tests, scripts or development machines. Only the deployed egress service may reach `api.anitabi.cn` and `image.anitabi.cn`, and only as documented in `docs/api-reference/anitabi-api.md`. Stub traffic before first use. Consult pinned examples or approved staging fixtures.
- Ship only immutable releases through CD. Production workflows require owner dispatch and approval. Agents cannot deploy or trigger production. See docs/ops/deployment.md.
- No secrets, personal setup or machine-specific instructions in this tree. Record reusable facts in the owning guide. Keep sensitive notes private.
- Model types explicitly. No TypeScript any. Keep functions within 10 lines, classes within 50, files within 300 and nesting within two levels. No new suppressions or skipped checks without approval.
- Keep coverage floors monotonic within each tier. Mock clocks. Split conditional tests. Keep test files within 200 lines and use at most five mocks per test.

## Work and verification

- Start from a failing user journey. Prefer end-to-end checks and inspect the actual result. For isolated tests, enumerate failure cases and write the tests before implementation. See docs/testing-strategy.md.
- Use make dev-local and make local-login for local use. Run make check-full for repository verification and make e2e-setup then make e2e for browser journeys. Follow the package guide for narrower checks.
- Author scoped guidance under .rulesync/rules only. Refresh both targets using an approved local rulesync 58.0.0 installation and verify with python3 scripts/check-rulesync-drift.py. Apply matching paths from the generated .claude/rules files once. The .agents/rules files are a second rendering.
- Follow `docs/agents/delivery-flow.md` for delivery (one story = one PR, branch updates by merge).
- Consult docs/agents/owner-decisions.md, docs/agents/domain.md and docs/agents/issue-tracker.md for decisions, domain vocabulary and issue ownership.
