/**
 * GuruShots API constants — base URLs, endpoint paths, and shared
 * content types. Single source so the mobile and web header profiles
 * stay aligned across api-client, login, voting, boost, turbo,
 * submissions, and challenges modules.
 */

// aislop-ignore-next-line ai-slop/hardcoded-url -- typed config module; CLAUDE.md forbids env-var configuration
const API_BASE = 'https://api.gurushots.com';

// rest_mobile/* endpoints share the iOS-spoof header profile assembled
// in randomizer.ts. rest/* endpoints use the WEB profile (x-env: WEB,
// x-api-version: 13) built by createWebHeaders below and shared by
// turbo.ts / submissions.ts.
const ENDPOINTS = {
    signup: `${API_BASE}/rest_mobile/signup`,
    activeChallenges: `${API_BASE}/rest_mobile/get_my_active_challenges`,
    // The WEB-profile twin of activeChallenges: only it reports the snap-aware
    // member.turbo (state + `mode`); the mobile read has no `mode` and a wrong
    // turbo state for a snap challenge. See api/challenges.ts fetchWebActiveTurbos.
    webActiveChallenges: `${API_BASE}/rest/get_my_active_challenges`,
    voteImages: `${API_BASE}/rest_mobile/get_vote_images`,
    submitVote: `${API_BASE}/rest_mobile/submit_vote`,
    boostPhoto: `${API_BASE}/rest_mobile/boost_photo`,

    challengeTurbo: `${API_BASE}/rest/get_challenge_turbo`,
    submitTurboSelection: `${API_BASE}/rest/submit_challenge_turbo_selection`,
    setTurbo: `${API_BASE}/rest/set_challenge_turbo`,
    startTurboSession: `${API_BASE}/rest/start_turbo_session`,
    submitSnapVote: `${API_BASE}/rest/submit_snap_vote`,
    submitSnapScore: `${API_BASE}/rest/submit_snap_score`,
    submitSnapPairVote: `${API_BASE}/rest/submit_snap_pair_vote`,
    submitSnapPairScore: `${API_BASE}/rest/submit_snap_pair_score`,
    submitSnapRanking: `${API_BASE}/rest/submit_snap_ranking`,
    photosPrivate: `${API_BASE}/rest/get_photos_private`,
    imageData: `${API_BASE}/rest/get_image_data`,
    submitToChallenge: `${API_BASE}/rest/submit_to_challenge`,

    // Join flow (WEB profile). getMemberChallenges lists un-joined challenges;
    // coinsUnlock spends COINS to open a paid challenge before submit_to_challenge;
    // getBankroll reports the account currency balances (keys/swaps/fills/coins).
    getMemberChallenges: `${API_BASE}/rest/get_member_challenges`,
    coinsUnlock: `${API_BASE}/rest/coins_unlock`,
    getBankroll: `${API_BASE}/rest/get_bankroll`,

    // Bankroll-currency spends on an entered challenge (WEB profile), captured
    // from the web app: keyUnlock spends a KEY to unlock a LOCKED boost (does not
    // apply it), swap spends a SWAP to replace an entered photo, exposureAutofill
    // spends a FILL to top exposure up to 100%. See api/currency.ts.
    keyUnlock: `${API_BASE}/rest/key_unlock`,
    swap: `${API_BASE}/rest/swap`,
    exposureAutofill: `${API_BASE}/rest/exposure_autofill`,

    // Tag resolution for auto-fill (WEB profile). searchAutocomplete maps a
    // partial word onto the tags that actually exist on the member's own
    // photos; currentMemberProfile supplies the member_id it requires. See
    // api/tags.ts for why the pair exists.
    searchAutocomplete: `${API_BASE}/rest/search_autocomplete`,
    currentMemberProfile: `${API_BASE}/rest/get_current_member_profile`,

    // Prize claiming (WEB profile), captured from the web app: a finished
    // challenge's rewards are claimed with claimResources, a completed mission's
    // with claimMissionPrizes; the two list calls report what is claimable
    // (claim_state === 'CLAIM'). See api/rewards.ts.
    getMyCompletedChallenges: `${API_BASE}/rest/get_my_completed_challenges`,
    claimResources: `${API_BASE}/rest/claim_resources`,
    getMyMissions: `${API_BASE}/rest/get_my_missions`,
    claimMissionPrizes: `${API_BASE}/rest/claim_mission_prizes`,

    // Team match (WEB profile): getTeams reports the member's team, getMatch
    // that team's current match with both sides' vote totals. See api/teams.ts.
    getTeams: `${API_BASE}/rest/get_teams`,
    getMatch: `${API_BASE}/rest/get_match`,
};

const FORM_CONTENT_TYPE = 'application/x-www-form-urlencoded; charset=utf-8';

// WEB header profile for the /rest/ endpoints (turbo + submissions flows).
// The session token sent via x-token works the same as the mobile flow.
const createWebHeaders = (token: string): Record<string, string> => ({
    host: 'api.gurushots.com',
    accept: '*/*',
    'content-type': FORM_CONTENT_TYPE,
    'x-api-version': '13',
    'x-env': 'WEB',
    'x-requested-with': 'XMLHttpRequest',
    'x-token': token,
});

// Builds a module-scoped required-argument guard whose thrown message is
// prefixed with the calling module's name (e.g. 'turbo: token is required').
const makeRequireValue =
    (prefix: string): (<T>(value: T, label: string) => T) =>
    (value, label) => {
        if (value === null || value === undefined || value === '') {
            throw new Error(`${prefix}: ${label} is required`);
        }
        return value;
    };

export { ENDPOINTS, FORM_CONTENT_TYPE, createWebHeaders, makeRequireValue };
