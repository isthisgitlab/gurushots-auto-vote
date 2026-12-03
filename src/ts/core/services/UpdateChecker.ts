/**
 * Shared GitHub Releases poller. Decides *whether* an update is
 * available; each platform's installer decides *how* to deliver it.
 *
 * Electron uses electron-updater (which has its own poll machinery
 * driven by the publishConfig in electron-builder) — this module is
 * the path for any Electron flow that wants the same answer without
 * spinning up the full electron-updater Promise. Android uses this
 * unconditionally because the WebView has no equivalent of
 * electron-updater.
 *
 * No electron — axios, semver comparison and the logger's debug log (a
 * dirty build records each request there; a Capacitor build has no logs
 * directory, so it writes nothing). Safe to bundle into the Capacitor
 * renderer.
 */

import axios from 'axios';
import { errorMessage } from '../errorMessage';
import * as logger from '../logger';

/**
 * The subset of a GitHub release (REST `releases` payload) this module reads.
 */
type GithubReleaseAsset = { name?: unknown; browser_download_url?: string; digest?: string | null };

type GithubRelease = {
    tag_name?: string;
    html_url?: string;
    prerelease?: boolean;
    body?: string;
    published_at?: string;
    assets?: GithubReleaseAsset[];
};

const REPO_OWNER = 'isthisgitlab';
const REPO_NAME = 'gurushots-auto-vote';

// Longest a release lookup may take; overridable per call through `opts.timeoutMs`.
const DEFAULT_TIMEOUT_MS = 15_000;

/** What the in-app installer needs to verify a downloaded asset and to send the user somewhere safe when it cannot. */
type ReleaseAssetInfo = { downloadUrl: string; digest: string | null; releaseUrl: string | null };

// The assets the checks picked, by download URL. The installer looks one up by the URL the open dialog holds, so a
// later check (which may pick another asset or none) never takes away the digest of that URL, and a URL that did not
// come from a check never carries one.
const pickedAssets = new Map<string, ReleaseAssetInfo>();

const releasesLatestUrl = () => `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const releasesListUrl = (perPage: number) =>
    `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases?per_page=${perPage}`;

/**
 * GET a GitHub API document. A dirty build records the request and the answer, body included, in the debug log.
 */
const getJson = async <T>(url: string, timeoutMs: number): Promise<T> => {
    logger.writeDebug('http-out', `GET ${url}`, { url, timeoutMs });
    const startTime = Date.now();
    const response = await axios.get<T>(url, { timeout: timeoutMs });
    logger.writeDebug('http-in', `GET ${url} → ${response.status}`, {
        url,
        status: response.status,
        headers: response.headers,
        durationMs: Date.now() - startTime,
        body: response.data,
    });
    return response.data;
};

/**
 * Compare two versions per SemVer 2.0: the dotted-numeric core first, then the pre-release identifiers
 * (a release outranks any pre-release of the same core; numeric identifiers compare as numbers, so
 * beta.10 > beta.9, and rank below alphanumeric ones; a shorter list ranks below a longer one it prefixes).
 * Build metadata (+...) is ignored. Returns -1, 0, or 1.
 */
const compareSemver = (a: string, b: string): -1 | 0 | 1 => {
    const parse = (v: string) => {
        const [withoutBuild] = v.replace(/^v/, '').split('+', 1);
        const dash = withoutBuild.indexOf('-');
        const base = dash === -1 ? withoutBuild : withoutBuild.slice(0, dash);
        const pre = dash === -1 ? null : withoutBuild.slice(dash + 1);
        return { parts: base.split('.').map((n) => parseInt(n, 10) || 0), pre: pre === null ? null : pre.split('.') };
    };
    const compareIdentifier = (x: string, y: string): -1 | 0 | 1 => {
        const xNumeric = /^\d+$/.test(x);
        const yNumeric = /^\d+$/.test(y);
        if (xNumeric && yNumeric) {
            const xn = BigInt(x);
            const yn = BigInt(y);
            return xn === yn ? 0 : xn > yn ? 1 : -1;
        }
        if (xNumeric !== yNumeric) return xNumeric ? -1 : 1;
        return x === y ? 0 : x > y ? 1 : -1;
    };
    const av = parse(a);
    const bv = parse(b);
    for (let i = 0; i < Math.max(av.parts.length, bv.parts.length); i++) {
        const ai = av.parts[i] || 0;
        const bi = bv.parts[i] || 0;
        if (ai !== bi) return ai > bi ? 1 : -1;
    }
    if (av.pre === null || bv.pre === null) return av.pre === bv.pre ? 0 : av.pre === null ? 1 : -1;
    for (let i = 0; i < Math.min(av.pre.length, bv.pre.length); i++) {
        const c = compareIdentifier(av.pre[i], bv.pre[i]);
        if (c !== 0) return c;
    }
    return av.pre.length === bv.pre.length ? 0 : av.pre.length > bv.pre.length ? 1 : -1;
};

/**
 * Pick the asset whose filename matches the requested platform glob.
 * E.g. '.apk' for Android, '.dmg' for macOS DMG, '-lite.apk' for the lite
 * Android build. Lite assets share each release with the full ones, so a
 * plain suffix never matches them.
 */
const pickAsset = (release: GithubRelease | null | undefined, suffix: string): GithubReleaseAsset | null => {
    if (!release?.assets) return null;
    const liteSuffix = suffix.startsWith('-lite') ? null : `-lite${suffix}`;
    return (
        release.assets.find(
            (a: GithubReleaseAsset) =>
                typeof a.name === 'string' && a.name.endsWith(suffix) && !(liteSuffix && a.name.endsWith(liteSuffix)),
        ) || null
    );
};

/**
 * Fetch latest release information and compare against currentVersion.
 *
 * @param opts.currentVersion - Current app version (without leading 'v'); required — a
 *   missing value resolves to the empty result carrying an `error`.
 * @param opts.isBetaChannel - When true, picks the newest develop beta with the requested asset.
 * @param opts.assetSuffix - File suffix to pick from release assets (e.g. '.apk'). If omitted,
 *   downloadUrl falls back to the release HTML page so the user can download manually.
 * @param opts.timeoutMs - Per-request timeout in ms; defaults to 15 seconds.
 */
const checkForUpdates = async ({
    currentVersion,
    isBetaChannel = false,
    assetSuffix = null,
    timeoutMs = DEFAULT_TIMEOUT_MS,
}: {
    currentVersion?: string;
    isBetaChannel?: boolean;
    assetSuffix?: string | null;
    timeoutMs?: number;
} = {}): Promise<
    {
        downloadUrl: string | null;
        isPrerelease: boolean;
        releaseNotes: string;
        releaseDate: string | null;
        error?: string;
    } & ({ updateAvailable: true; version: string } | { updateAvailable: false; version: string | null })
> => {
    const empty = {
        updateAvailable: false as const,
        version: null,
        downloadUrl: null,
        isPrerelease: false,
        releaseNotes: '',
        releaseDate: null,
    };
    if (!currentVersion) {
        return { ...empty, error: 'currentVersion is required' };
    }
    try {
        let release: GithubRelease | null = null;
        if (isBetaChannel) {
            const data = await getJson<GithubRelease[] | null>(releasesListUrl(10), timeoutMs);
            // A partial production release also has GitHub's prerelease flag.
            release =
                (data || []).find(
                    (r) =>
                        r.prerelease &&
                        /^v\d+\.\d+\.\d+-beta\.\d+$/.test(r.tag_name ?? '') &&
                        (!assetSuffix || pickAsset(r, assetSuffix)?.browser_download_url),
                ) || null;
        } else {
            const data = await getJson<GithubRelease | null>(releasesLatestUrl(), timeoutMs);
            release = data || null;
        }
        if (!release || !release.tag_name) return empty;

        const remoteVersion = release.tag_name.replace(/^v/, '');
        const updateAvailable = compareSemver(remoteVersion, currentVersion) > 0;

        const asset = assetSuffix ? pickAsset(release, assetSuffix) : null;
        const downloadUrl = asset?.browser_download_url || release.html_url || null;
        if (asset?.browser_download_url) {
            pickedAssets.set(asset.browser_download_url, {
                downloadUrl: asset.browser_download_url,
                digest: asset.digest || null,
                releaseUrl: release.html_url || null,
            });
        }

        return {
            updateAvailable,
            version: remoteVersion,
            downloadUrl,
            isPrerelease: !!release.prerelease,
            releaseNotes: release.body || '',
            releaseDate: release.published_at || null,
        };
    } catch (error) {
        return {
            ...empty,
            error: errorMessage(error) || 'Failed to check for updates',
        };
    }
};

/** The digest and release page of the asset a check picked, when `downloadUrl` is that asset's URL. */
const getReleaseAsset = (downloadUrl: string): ReleaseAssetInfo | null => pickedAssets.get(downloadUrl) ?? null;

const getReleasesUrl = () => `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const getReleaseDownloadBase = (version: string) =>
    `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/download/v${encodeURIComponent(version)}`;

export {
    checkForUpdates,
    compareSemver,
    pickAsset,
    getReleaseAsset,
    getReleasesUrl,
    getReleaseDownloadBase,
    REPO_OWNER,
    REPO_NAME,
};
