# Development Guidelines

`docs/architecture.md` is the reference behind these rules (`docs/scheduling.md` for the timers). Read the section named here before you change that area.

## Layers and platforms

- The app ships on Electron, CLI, Android (Capacitor) and a web shell. Business logic in `src/ts/core/` is shared. Only `src/ts/platforms/` and `src/ts/shells/` are platform-specific (§12).
- Core imports only core. A platform imports core. A shell imports core, platforms and react, never another shell. React imports react and core. Oxlint enforces this; type-only imports are exempt.
- What differs per platform reaches core through the Platform port, `platform()`. The renderer uses `platformKind()`. Never test which family you run on, and read the environment only in `src/ts/core/runtime.ts`.
- **Install before the logger**: each `shells/<shell>/platform.ts` is its entry's first import, and the logger reads `platform()` at load. Never add a static import of the logger, or of anything that reaches it, to that load chain. Use a call-time `require`.
- `appPaths.ts` stays at the root of `src/ts/`: its `__dirname/../..` depth must match the bundled `out/main/app.js`. Get the app's own files through `appPath(...)`, never a module's own `__dirname`.
- Real or mock is chosen in `src/ts/core/apiFactory.ts` by `settings.mock`. Business logic never imports `core/api/*`, `core/strategies/*` or `core/mock/*` directly.
- **IPC** (§6): `src/ts/core/ipc/manifest.ts` is the single source of truth for `window.api`. Handler modules export only `buildHandlers(deps)`, and every shell reuses them. Handlers return `{success,error}` and never throw to the renderer. `invokeHandler` is the only place where renderer arguments reach a handler. Do not release a new link version until the site serves its page, and keep on the site the page of every link version that a released build opens.
- **Persistence** (§7): use `createJsonStore()`, not `fs`.

## Invariants

- **Voting pass** (§1): `runVotingPass` is one shared loop for real and mock. Never fork it; inject differences through `deps`. The per-challenge runners are sequential, because they mutate shared challenge objects. The rule order in `_runVotingRules` is load-bearing.
- **Two sentinels, do not merge them**: for `exposureTarget`/`lastHourExposureTarget`, `0`/null means "target == trigger" and the rule stays active. For `boostTime`/`emergencySubmit`/`keyUnlockedBoostTime`, `0` means the feature is off.
- **Sleep boost**: `runSuspendBoost` is the only place where per-challenge runners run in parallel. It shares `runBoost`'s rules, and shares its selection `imminentBoostChallenges` with the quit guard.
- **Scheduler** (§2): one recursive `setTimeout` chain, no cron. The renderer owns the timer. `computeNextCycleDelayMs` is the one decision point, and it never sleeps past a boundary. Cancellation is a global flag that propagates by `return`, never `throw`.
- **API transport** (§3): every POST goes through `src/ts/core/api/api-client.ts`. `makePostRequest` returns the body, or `null` on failure, and never throws. Branch on `null`. Keep retry and backoff there. Custom (Android) adapters must call `finalizeAdapterResponse`.
- **Spends** go through `postOnce` and answer `body`, `refused` or `unclear`. Never retry a spend, and never treat `unclear` as failed.
- **Settings storage** (§7): `config.json` is the only source of truth. The one exception is the paired remote phone page, which keeps its view preferences in `localStorage`. The 1.x importer (`settings/importV1/`) is frozen. Read §7 before you touch `settings/persistence.ts` or `legacyImport.ts`. Change the import marker and the title pins with `updateNow`/`updateThrough`, never by writing the Android window's cache whole.
- **Settings access**: always go through the facade `src/ts/core/settings.ts`. Its internals are private. `loadSettings` already drops invalid values, so do not re-guard settings downstream; widen the load-time check. App configuration goes in settings, never in environment variables, and must work in both GUI and CLI.
- **Semantic lexicon** (§4) ranks auto-fill photos only, never the vote decision. `SEMANTIC_MATCH_FLOOR` is gated by `scripts/validate-lexicon.ts`, not tuned by hand.
- **Safety** (§5): optional-chain every per-challenge API read, because one unguarded throw aborts the whole pass. New-entry detection compares ids as sets, not positions. Mock mode must pass `cleanupStaleMetadata: null`, so it never touches the real `metadata.json`.
- **Scenarios** (§11): a phase's settings overlay sits above every layer of `getEffectiveSetting`. Unreadable scenario state halts the challenge and never restarts it silently. The runner re-reads live state before each action and saves progress after each one, so a resumed rule never repeats a spend.
- **Security** (§10): keep `contextIsolation` on, `nodeIntegration` off, the preload sandboxed, and `window.api` the only exposure. Keep the `isTrustedSender` check on every invoke. Never log a raw headers or token object: redaction only covers the key names it lists.

## Renderer (§8-9)

- Backend calls go through `src/ts/react/api/` only, with no per-platform branches in components.
- Style with Tailwind and DaisyUI. No custom CSS except the existing Latvian color theme. Theme with `data-theme`, not `dark:`.
- Reuse `src/ts/react/components/ui/`. New modals must use `ui/Modal.tsx`, which owns the focus trap. No router and no toast library: use inline `alert` and `ui/ErrorBoundary`. Drive high-frequency ticks with `@preact/signals` (`useTimers`).
- User-facing text goes through `useTranslation().t()`, in both `translations/english.ts` and `latvian.ts`. Errors say what happened, why, and what next, never raw status codes. Log strings stay English.

## Commands

Use pnpm 12+ (`corepack enable`); npm is not supported. Before you change build scripts, packaging or commands, read [Development command reference](CONTRIBUTING.md#development-command-reference).

- Run: `pnpm dev`, `pnpm web`, `pnpm cli:start|vote|status|login|help`. Settings: `pnpm settings:get|set|schema|reset`.
- After a code change: `pnpm lint`, `pnpm typecheck`, `pnpm test`. CI also runs `pnpm test:coverage`, `pnpm knip`, `pnpm size`, `pnpm size:cli` and `pnpm audit --prod --audit-level=high`.
- Build: `pnpm build:mac|win|linux|android|cli:all`, each with a `:lite` twin. Build CLI targets on their native architecture. Never strip CLI binaries or use UPX.
- Run scripts that use `src/` or `scripts/` code with `node --import tsx scripts/….ts`. The `afterPack` hook and Oxlint `jsPlugins` are `.mts` and must not use CommonJS globals.
- After intentional renderer growth: `pnpm size:update`, and commit `.size-baseline.json`.
- After a dependency change: `pnpm build:notices` and a full `pnpm audit`. After an Android graph change, including Capacitor bumps: `scripts/android-verification-metadata.sh`, and commit its output.
- After a version change: `pnpm update:readme`. After editing `scripts/lexicon-concepts.json`: `pnpm fetch:embeddings`, `pnpm build:lexicon`, `pnpm verify:lexicon`.
- After an `--ignore-scripts` install: `pnpm exec lefthook install`. Lefthook restages whole files, even partly staged ones.

## Tests

- Tests live in `tests/`, React `.test.tsx` files in `tests/react/`. Never use `mock: false` in a test or test command.
- CI requires 100% coverage of `src/ts/**` and `scripts/**`, and on Android (`./gradlew jacocoTestCoverageVerification`). Use `istanbul ignore` only for a branch Jest cannot reach, with a comment that says why.
- Scripts gate their CLI entry with `runIfMain(require.main, module, main)`, never an inline `require.main === module`.
- **Mocking ES modules**: a real module's exports are non-configurable getters, so `jest.spyOn` on it throws. Mock it partly first: `jest.mock(p, () => ({ __esModule: true, ...jest.requireActual(p) }))`. For a default-imported builtin (fs), also pass `default: <the real module>`.
- Put `__esModule: true` in any factory whose properties a test replaces. Without it, `import * as x` gets a copy and the code under test does not see the replacement.

## Types and dependencies

Before you change dependencies, types, lint or test conventions, read [Dependency and type reference](CONTRIBUTING.md#dependency-and-type-reference).

- `pnpm typecheck` runs `tsrs`, the Rust port of TypeScript 7. It only checks: esbuild bundles, swc compiles for Jest, and `tsx` runs scripts.
- Never use `any`, `@ts-ignore`, `@ts-expect-error` or `@ts-nocheck`. Use `unknown` only for validators, unvalidated JSON, caught errors and logger payloads. Read caught messages through `errorMessage`.
- Keep parameter types precise, and do not widen them for loose callers. Endpoint wrappers do not cast: `makePostRequest<T>` types the response. In tests use typed mocks and `invalid<T>(…)`, never `as unknown as T`.
- `void` does not handle a rejected promise. Add `.catch` when the rejection matters.
- Pins: Prettier stays on `4.0.0-alpha` (`next`) and electron-builder on `v26`. Do not downgrade them to `latest` or merge such bot PRs. Other dependencies use the exact latest stable version.
- `pnpm-workspace.yaml` holds CVE overrides and advisory ignores. Remove one when upstream leaves the vulnerable range. Keep `allowBuilds:` minimal, because each entry can run arbitrary code.
- Log with `import * as logger`, preferably `logger.withCategory('voting').info(msg, data)`. Use `console.*` only in bootstrap code where the logger is not available.

## Repository rules

- Never push. All git work stays local.
- Never revert files with `git checkout`.
- Create documentation files only when asked.
