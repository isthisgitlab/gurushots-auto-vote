/**
 * UpdateChecker — the shared GitHub Releases poller used by the Android
 * bridge and the CLI `update` command. axios is globally mocked by
 * tests/setup.ts; each test wires `axios.get` explicitly.
 */

import axiosModule = require('axios');
const axios = jest.mocked(axiosModule);
import type * as UpdateCheckerModule from '../../src/ts/core/services/UpdateChecker';
import type * as loggerModule from '../../src/ts/core/logger';
const { checkForUpdates, compareSemver, pickAsset, getReleaseAsset, getReleasesUrl, REPO_OWNER, REPO_NAME } =
    require('../../src/ts/core/services/UpdateChecker') as typeof UpdateCheckerModule;

const LATEST_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const LIST_URL = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases?per_page=10`;

describe('UpdateChecker', () => {
    beforeEach(() => {
        axios.get = jest.fn();
    });

    describe('compareSemver', () => {
        it.each([
            ['1.2.3', '1.2.3', 0],
            ['v1.2.3', '1.2.3', 0],
            ['1.2.4', '1.2.3', 1],
            ['1.2.3', '1.10.0', -1],
            ['2.0', '1.9.9', 1],
            ['1.0.0', '1.0', 0],
            ['1.x.0', '1.0.0', 0],
            ['1.0.0', '1.0.0-beta.1', 1],
            ['1.0.0-beta.1', '1.0.0', -1],
            ['1.0.0-beta.2', '1.0.0-beta.1', 1],
            ['1.0.0-beta.1', '1.0.0-beta.2', -1],
            ['1.0.0-beta.1', '1.0.0-beta.1', 0],
            // Pre-release identifiers: numbers compare as numbers, numbers rank below words, a prefix ranks below its extension.
            ['1.0.0-beta.10', '1.0.0-beta.9', 1],
            ['1.0.0-beta.9', '1.0.0-beta.10', -1],
            ['1.0.0-rc.1', '1.0.0-beta.20', 1],
            ['1.0.0-alpha', '1.0.0-beta', -1],
            ['1.0.0-1', '1.0.0-alpha', -1],
            ['1.0.0-alpha', '1.0.0-1', 1],
            ['1.0.0-beta', '1.0.0-beta.1', -1],
            ['1.0.0-beta.1', '1.0.0-beta', 1],
            ['1.0.0-beta-2.1', '1.0.0-beta-1.5', 1],
            ['1.0.0-99999999999999999999.1', '1.0.0-99999999999999999998.1', 1],
            ['1.0.0+build.5', '1.0.0+build.2', 0],
            ['1.0.0-beta.1+x', '1.0.0-beta.1', 0],
        ])('compare(%s, %s) === %d', (a, b, expected) => {
            expect(compareSemver(a, b)).toBe(expected);
        });
    });

    describe('pickAsset', () => {
        const release = {
            assets: [
                { name: 42, browser_download_url: 'bad' },
                { name: 'app.dmg', browser_download_url: 'dmg-url' },
                { name: 'app.apk', browser_download_url: 'apk-url' },
            ],
        };

        it('returns the asset whose name ends with the suffix', () => {
            expect(pickAsset(release, '.apk')).toEqual({ name: 'app.apk', browser_download_url: 'apk-url' });
        });

        it('keeps the full and lite builds apart whatever order the release lists them in', () => {
            const both = {
                assets: [
                    { name: 'GuruShotsAutoVote-v2.0.0-lite.apk', browser_download_url: 'lite-url' },
                    { name: 'GuruShotsAutoVote-v2.0.0.apk', browser_download_url: 'full-url' },
                ],
            };
            expect(pickAsset(both, '.apk')!.browser_download_url).toBe('full-url');
            expect(pickAsset(both, '-lite.apk')!.browser_download_url).toBe('lite-url');
            expect(pickAsset({ assets: both.assets.slice(0, 1) }, '.apk')).toBeNull();
        });

        it('returns null when nothing matches', () => {
            expect(pickAsset(release, '.exe')).toBeNull();
        });

        it('returns null for a release without assets or no release at all', () => {
            expect(pickAsset({}, '.apk')).toBeNull();
            expect(pickAsset(null, '.apk')).toBeNull();
        });
    });

    it('getReleasesUrl points at the public releases page', () => {
        expect(getReleasesUrl()).toBe(`https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`);
    });

    describe('checkForUpdates', () => {
        const empty = {
            updateAvailable: false,
            version: null,
            downloadUrl: null,
            isPrerelease: false,
            releaseNotes: '',
            releaseDate: null,
        };

        it('refuses to run without a currentVersion (including no options at all)', async () => {
            await expect(checkForUpdates()).resolves.toEqual({ ...empty, error: 'currentVersion is required' });
            expect(axios.get).not.toHaveBeenCalled();
        });

        it('reports a newer stable release with the matching asset url', async () => {
            axios.get.mockResolvedValue({
                data: {
                    tag_name: 'v2.0.0',
                    prerelease: false,
                    body: 'notes',
                    published_at: '2026-01-01T00:00:00Z',
                    html_url: 'html-url',
                    assets: [{ name: 'app.apk', browser_download_url: 'apk-url' }],
                },
            });

            const result = await checkForUpdates({ currentVersion: '1.0.0', assetSuffix: '.apk' });

            expect(axios.get).toHaveBeenCalledWith(LATEST_URL, { timeout: 15000 });
            expect(result).toEqual({
                updateAvailable: true,
                version: '2.0.0',
                downloadUrl: 'apk-url',
                isPrerelease: false,
                releaseNotes: 'notes',
                releaseDate: '2026-01-01T00:00:00Z',
            });
        });

        it('remembers the picked asset with its digest and release page, for that download url only', async () => {
            axios.get.mockResolvedValue({
                data: {
                    tag_name: 'v2.0.0',
                    html_url: 'html-url',
                    assets: [{ name: 'app.apk', browser_download_url: 'apk-url', digest: 'sha256:abc' }],
                },
            });

            await checkForUpdates({ currentVersion: '1.0.0', assetSuffix: '.apk' });

            expect(getReleaseAsset('apk-url')).toEqual({
                downloadUrl: 'apk-url',
                digest: 'sha256:abc',
                releaseUrl: 'html-url',
            });
            expect(getReleaseAsset('https://elsewhere/app.apk')).toBeNull();
        });

        it('remembers a missing digest and release page as null, and keeps an asset when a later check picks none', async () => {
            axios.get.mockResolvedValue({
                data: {
                    tag_name: 'v2.0.0',
                    assets: [{ name: 'app.apk', browser_download_url: 'apk-url', digest: null }],
                },
            });
            await checkForUpdates({ currentVersion: '1.0.0', assetSuffix: '.apk' });
            expect(getReleaseAsset('apk-url')).toEqual({ downloadUrl: 'apk-url', digest: null, releaseUrl: null });

            axios.get.mockResolvedValue({ data: { tag_name: 'v3.0.0', html_url: 'html-url', assets: [] } });
            await checkForUpdates({ currentVersion: '1.0.0', assetSuffix: '.apk' });
            expect(getReleaseAsset('apk-url')).toEqual({ downloadUrl: 'apk-url', digest: null, releaseUrl: null });
        });

        it('keeps the digest of the URL an open dialog holds when a later check picks another asset', async () => {
            axios.get.mockResolvedValue({
                data: {
                    tag_name: 'v2.0.0',
                    html_url: 'html-2',
                    assets: [{ name: 'app.apk', browser_download_url: 'apk-2', digest: 'sha256:two' }],
                },
            });
            await checkForUpdates({ currentVersion: '1.0.0', assetSuffix: '.apk' });
            axios.get.mockResolvedValue({
                data: {
                    tag_name: 'v3.0.0',
                    html_url: 'html-3',
                    assets: [{ name: 'app.apk', browser_download_url: 'apk-3', digest: 'sha256:three' }],
                },
            });
            await checkForUpdates({ currentVersion: '1.0.0', assetSuffix: '.apk' });

            expect(getReleaseAsset('apk-2')).toEqual({
                downloadUrl: 'apk-2',
                digest: 'sha256:two',
                releaseUrl: 'html-2',
            });
            expect(getReleaseAsset('apk-3')?.digest).toBe('sha256:three');
        });

        it('falls back to the html page, empty notes and null date when fields are missing', async () => {
            axios.get.mockResolvedValue({ data: { tag_name: '1.0.0', html_url: 'html-url' } });

            const result = await checkForUpdates({ currentVersion: '1.0.0' });

            expect(result).toEqual({
                updateAvailable: false,
                version: '1.0.0',
                downloadUrl: 'html-url',
                isPrerelease: false,
                releaseNotes: '',
                releaseDate: null,
            });
        });

        it('uses a null downloadUrl when neither the asset nor html_url exist', async () => {
            axios.get.mockResolvedValue({ data: { tag_name: '3.0.0', assets: [] } });

            const result = await checkForUpdates({ currentVersion: '1.0.0', assetSuffix: '.apk' });

            expect(result.downloadUrl).toBeNull();
            expect(result.updateAvailable).toBe(true);
        });

        it('returns the empty result when the latest release has no data or no tag', async () => {
            axios.get.mockResolvedValueOnce({ data: null });
            await expect(checkForUpdates({ currentVersion: '1.0.0' })).resolves.toEqual(empty);

            axios.get.mockResolvedValueOnce({ data: { name: 'untagged' } });
            await expect(checkForUpdates({ currentVersion: '1.0.0' })).resolves.toEqual(empty);
        });

        it('passes a caller-supplied timeout to both release lookups', async () => {
            axios.get.mockResolvedValue({ data: null });

            await checkForUpdates({ currentVersion: '1.0.0', timeoutMs: 2500 });
            await checkForUpdates({ currentVersion: '1.0.0', isBetaChannel: true, timeoutMs: 2500 });

            expect(axios.get).toHaveBeenNthCalledWith(1, LATEST_URL, { timeout: 2500 });
            expect(axios.get).toHaveBeenNthCalledWith(2, LIST_URL, { timeout: 2500 });
        });

        it('picks the newest prerelease on the beta channel', async () => {
            axios.get.mockResolvedValue({
                data: [
                    { tag_name: 'v1.5.0', prerelease: false },
                    { tag_name: 'v1.6.0-beta.1', prerelease: true, html_url: 'beta-html' },
                    { tag_name: 'v1.4.0-beta.9', prerelease: true },
                ],
            });

            const result = await checkForUpdates({ currentVersion: '1.5.0', isBetaChannel: true });

            expect(axios.get).toHaveBeenCalledWith(LIST_URL, { timeout: 15000 });
            expect(result).toMatchObject({
                updateAvailable: true,
                version: '1.6.0-beta.1',
                downloadUrl: 'beta-html',
                isPrerelease: true,
            });
        });

        it('skips partial production releases and beta releases without the requested file', async () => {
            axios.get.mockResolvedValue({
                data: [
                    { prerelease: true },
                    { tag_name: 'v1.7.0', prerelease: true, assets: [{ name: 'gurucli-v1.7.0-mac' }] },
                    { tag_name: 'v1.6.0-beta.2', prerelease: true, assets: [{ name: 'gurucli-v1.6.0-beta.2-linux' }] },
                    {
                        tag_name: 'v1.6.0-beta.1',
                        prerelease: true,
                        assets: [{ name: 'gurucli-v1.6.0-beta.1-mac', browser_download_url: 'beta-mac' }],
                    },
                ],
            });

            const result = await checkForUpdates({ currentVersion: '1.5.0', isBetaChannel: true, assetSuffix: '-mac' });

            expect(result).toMatchObject({ updateAvailable: true, version: '1.6.0-beta.1', downloadUrl: 'beta-mac' });
        });

        it('returns the empty result on the beta channel when no prerelease exists or data is null', async () => {
            axios.get.mockResolvedValueOnce({ data: [{ tag_name: 'v1.5.0', prerelease: false }] });
            await expect(checkForUpdates({ currentVersion: '1.0.0', isBetaChannel: true })).resolves.toEqual(empty);

            axios.get.mockResolvedValueOnce({ data: null });
            await expect(checkForUpdates({ currentVersion: '1.0.0', isBetaChannel: true })).resolves.toEqual(empty);
        });

        it('turns a network failure into an error result instead of throwing', async () => {
            axios.get.mockRejectedValueOnce(new Error('ECONNRESET'));
            await expect(checkForUpdates({ currentVersion: '1.0.0' })).resolves.toEqual({
                ...empty,
                error: 'ECONNRESET',
            });

            axios.get.mockRejectedValueOnce({});
            await expect(checkForUpdates({ currentVersion: '1.0.0' })).resolves.toEqual({
                ...empty,
                error: 'Failed to check for updates',
            });
        });
    });
});

describe('UpdateChecker debug records', () => {
    const logger = jest.mocked(require('../../src/ts/core/logger') as typeof loggerModule);

    test.each([
        [false, LATEST_URL, { tag_name: 'v9.9.9' }],
        [true, LIST_URL, [{ prerelease: true, tag_name: 'v9.9.9-beta.1' }]],
    ])('beta channel %s: the request and the answer, body included, go to the debug log', async (beta, url, body) => {
        axios.get = jest.fn().mockResolvedValue({ status: 200, headers: { etag: 'x' }, data: body });
        await checkForUpdates({ currentVersion: '1.0.0', isBetaChannel: beta, timeoutMs: 5000 });
        expect(logger.writeDebug.mock.calls).toEqual([
            ['http-out', `GET ${url}`, { url, timeoutMs: 5000 }],
            [
                'http-in',
                `GET ${url} → 200`,
                { url, status: 200, headers: { etag: 'x' }, durationMs: expect.any(Number), body },
            ],
        ]);
        expect(axios.get).toHaveBeenCalledWith(url, { timeout: 5000 });
    });

    test('a failed request leaves only the http-out record; the error still comes back as the result', async () => {
        axios.get = jest.fn().mockRejectedValue(new Error('offline'));
        const result = await checkForUpdates({ currentVersion: '1.0.0' });
        expect(result.error).toBe('offline');
        expect(logger.writeDebug.mock.calls.map(([kind]) => kind)).toEqual(['http-out']);
    });
});
