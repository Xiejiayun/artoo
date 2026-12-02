# Artood rc.10 release repair plan

**Goal:** Publish a new immutable Windows x64 daemon from current main after repairing its existing release gates.

**Architecture:** Keep released SQL migrations and node verification authority unchanged. Repair historical test inputs at their original schema boundaries, route new task producers through the existing transactional enqueue owner, and retain approval blocker semantics. Use the existing GitHub candidate/publication workflows and npm staged publishing.

**Tech stack:** TypeScript, Drizzle/PGlite, Vitest, Playwright, npm, GitHub Actions.

**Spec:** `AGENTS.md`, `docs/github-actions-production-release.md`, `scripts/npm-daemon/STAGED-PUBLISHING.md`; user approved fixing release blockers before publication.

## Constraints

- No changes to released migrations or bypasses of release gates.
- Preserve initiating-user authorization, system attribution and ordinary manual execution.
- Version rc.9 remains immutable; use rc.10, with exact source and package hashes.
- Treat GitHub distribution, npm publication, and live-provider acceptance as distinct evidence.

## Repair and verification

- [ ] Update historical database fixture seeds and task inserts to use columns actually present at the migration under test. Keep current production seed behavior intact. Files: `packages/db/src/migration-test-support.ts` and the failing migration tests. Run affected tests with `npx vitest run ... --maxWorkers=2`.
- [ ] Bind the controlled ordinary-verification fence fixture to its explicit mocked platform assumptions, while leaving native-backend admission untouched. File: `apps/artood/src/imported-implementation-ordinary-fences.test.ts`. Run all four cases on Windows.
- [ ] Route idea materialization and requirement repair task creation through `enqueueTask`, retain room/business writes in the same transaction, and include requirement identity only for new requirement-bound intent digests. Files: the corresponding services, task enqueue service and focused tests. Verify existing source attribution and transactional rollback.
- [ ] Reproduce the approval replacement failure with status/body assertions; correct the ready-task precondition or implementation at the actual failing boundary. Run `execution-approval.test.ts` in full.
- [ ] Update only vulnerable compatible production dependency resolutions; verify `npm audit --omit=dev --audit-level=high` and installation consistency.
- [ ] Update rc.10 release/registry pins and documentation without publishing the Web portal as part of this daemon request.
- [ ] Stage intended files, run `npm run check:staged`, typecheck, build, `npm test -- --maxWorkers=2`, and Web Playwright tests. Keep native build outputs untracked.
- [ ] Commit/push the repair branch, create a reviewable PR, merge after successful required checks, and require successful main gate jobs on the resulting exact SHA.
- [ ] Build and qualify rc.10 on that main SHA. Publish the exact candidate through `daemon-github-release.yml`, then stage the identical tarball through `npm-daemon-release.yml`.
- [ ] Complete npm browser login/2FA with the user when needed; verify the approved version, next tag, immutable tarball hashes, and Windows registry installation before reporting npm publication complete.
