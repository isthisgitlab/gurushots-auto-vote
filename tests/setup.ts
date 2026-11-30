/**
 * Jest Setup File
 *
 * This file contains global setup configuration for Jest tests.
 * It mocks external dependencies and sets up common test utilities.
 */

// Mock axios for all tests to prevent real HTTP calls
jest.mock('axios', () => jest.fn());

// Mock fs operations if needed
jest.mock('fs', () => ({
    existsSync: jest.fn(),
    readFileSync: jest.fn(),
    writeFileSync: jest.fn(),
    appendFileSync: jest.fn(),
    readdirSync: jest.fn(() => []),
    mkdirSync: jest.fn(),
    chmodSync: jest.fn(),
    renameSync: jest.fn(),
    unlinkSync: jest.fn(),
    openSync: jest.fn(() => 3),
    writeSync: jest.fn(),
    fsyncSync: jest.fn(),
    closeSync: jest.fn(),
    statSync: jest.fn(),
}));

// Mock path operations. Spread the real module first so less-common
// methods (basename, extname, sep, …) keep working — a partial mock here
// silently returns undefined for anything it omits. `default` is the mock
// itself, so a default import (`import path from 'node:path'`) sees the same
// stubs as a namespace import.
jest.mock('path', () => {
    const mocked = {
        __esModule: true,
        ...jest.requireActual<typeof import('node:path')>('path'),
        join: jest.fn((...args) => args.join('/')),
        dirname: jest.fn(),
        resolve: jest.fn(),
    };
    return Object.assign(mocked, { default: mocked });
});

// Mock logger to prevent fs/path dependency issues in tests
jest.mock('../src/ts/core/logger', () => ({
    info: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    success: jest.fn(),
    warning: jest.fn(),
    api: jest.fn(),
    startOperation: jest.fn(),
    endOperation: jest.fn(),
    apiRequest: jest.fn(),
    apiResponse: jest.fn(),
    progress: jest.fn(),
    cliInfo: jest.fn(),
    cliError: jest.fn(),
    cliSuccess: jest.fn(),
    cliDebug: jest.fn(),
    cliWarning: jest.fn(),
    isDevMode: jest.fn(() => false),
    // The debug log of a dirty build: off in tests, so a record is never written unless a test turns it on.
    writeDebug: jest.fn(),
    debugLogEnabled: jest.fn(() => false),
    // Runtime detection helpers (canonical source) — settings.ts destructures these from logger.
    isSourceCode: jest.fn(() => true),
    getAppName: jest.fn(() => 'gurushots-auto-vote-dev'),
    challengeTag: jest.fn(
        (c: { id?: string | number; title?: string } | string | number | null | undefined, t?: string | null) =>
            c && typeof c === 'object'
                ? `[Challenge ${c.id ?? 'unknown'}: ${c.title ?? 'unknown'}]`
                : `[Challenge ${c ?? 'unknown'}: ${t ?? 'unknown'}]`,
    ),
    getRecentLogs: jest.fn(() => []),
    // Faithful implementation — production code interpolates its return value
    // into log/messages, so a bare jest.fn() would break those call sites.
    sanitizeLogString: jest.fn((value: unknown, maxLength: number = 200) =>
        String(value ?? '')
            .replace(/[\r\n\t]/g, ' ')
            .slice(0, maxLength),
    ),
    CATEGORIES: {
        SETTINGS: 'settings',
        AUTHENTICATION: 'authentication',
        VOTING: 'voting',
        CHALLENGES: 'challenges',
        API: 'api',
        UI: 'ui',
        TRANSLATION: 'translation',
        MIDDLEWARE: 'middleware',
        UPDATE: 'update',
    },
    // The T-methods render through the real catalog and land on the same level
    // fn, so assertions written against the plain methods keep passing.
    withCategory: jest.fn(() => {
        const { renderLogTemplate } = require('./helpers/logTemplate') as typeof import('./helpers/logTemplate');
        const log = {
            info: jest.fn(),
            error: jest.fn(),
            debug: jest.fn(),
            success: jest.fn(),
            warning: jest.fn(),
            api: jest.fn(),
            apiRequest: jest.fn(),
            startOperation: jest.fn(),
            endOperation: jest.fn(),
            progress: jest.fn(),
        };
        const tMethod =
            (line: (message: string, data: unknown) => void) => (key: string, params: unknown[], data?: unknown) =>
                line(renderLogTemplate(key, params), data);
        return {
            ...log,
            infoT: jest.fn(tMethod(log.info)),
            warningT: jest.fn(tMethod(log.warning)),
            errorT: jest.fn(tMethod(log.error)),
        };
    }),
}));

// Global test timeout
jest.setTimeout(10000);

// Suppress console logs during tests unless explicitly testing them
beforeEach(() => {
    jest.clearAllMocks();
});
