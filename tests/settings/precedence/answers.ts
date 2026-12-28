/**
 * What the settings code answers for one stored case. A case is a `config.json`, the title pins, and what it is read
 * against: the active challenge list, ids that are not in the list, the challenges not joined yet, and the clock.
 *
 * The code is read through the settings facade and the services, over the headless platform's storage pointed at the
 * case in memory, with the case's clock and a scenario ledger the questions fill in. The modules are loaded again for
 * every case, because their caches would otherwise carry from one case to the next.
 */

import { installHeadlessTestPlatform, restoreNodeTestPlatform } from '../../helpers/platform';
import { invalid } from '../../helpers/invalid';
import {
    isArrayOf,
    isNumber,
    isRecordOf,
    isShape,
    isString,
    isUnknown,
    optional,
    parseJson,
} from '../../helpers/parseJson';

import type * as scenarioStateStoreModule from '../../../src/ts/core/scenarioStateStore';
import type * as joinModule from '../../../src/ts/core/services/joinChallenges/settingsResolution';
import type * as scenarioStatusModule from '../../../src/ts/core/services/scenarioStatus';
import type * as settingsModule from '../../../src/ts/core/settings';
import type * as challengeFactsModule from '../../../src/ts/core/settings/challengeFacts';
import type * as ruleBehaviourModule from '../../../src/ts/core/settings/ruleBehaviour';
import type * as schemaModule from '../../../src/ts/core/settings/schema';
import type { AndroidHeadlessStore, RuleMatchChallenge } from '../../../src/ts/core/types/settings';
import type { ScenarioStateLedger } from '../../../src/ts/core/types/votingPass';

/** One stored case. */
type Case = {
    config: Record<string, unknown>;
    titlePins: Record<string, string>;
    challenges: RuleMatchChallenge[];
    offList: string[];
    candidates: RuleMatchChallenge[];
    /** The clock (epoch seconds). */
    now: number;
};

// A challenge holds whatever a list answered, so only its id is checked: the settings code reads the rest itself.
const isChallenge = isShape<RuleMatchChallenge>({
    id: optional((value): value is string | number => isString(value) || isNumber(value)),
    title: isUnknown,
    tags: isUnknown,
    type: isUnknown,
    max_photo_submits: isUnknown,
    start_time: isUnknown,
    close_time: isUnknown,
});

const isCase = isShape<Case>({
    config: isRecordOf(isUnknown),
    titlePins: isRecordOf(isString),
    challenges: isArrayOf(isChallenge),
    offList: isArrayOf(isString),
    candidates: isArrayOf(isChallenge),
    now: isNumber,
});

type Tree = { [key: string]: unknown };

/** The scenario state of one challenge as the ledger answers it. */
type LedgerEntry = {
    corrupt: false | 'file' | 'record' | 'unloaded';
    state: { scenario: string; phase: string } | null;
};

const TAG_KEYS = ['mustIncludeTags', 'shouldIncludeTags'];
// The keys the join and photo-pick code asks the join resolution for, and the ones with a layer of their own in it.
const JOIN_KEYS = [
    'autoJoin',
    'autoJoinTypes',
    'autoJoinExcludeTypes',
    'autoJoinChallengeTags',
    'autoJoinExcludeChallengeTags',
    'autoJoinWithinHoursOfEnd',
    'autoJoinAfterPercentElapsed',
    'autoJoinMaxCoins',
    'autoJoinCycleCoinBudget',
    'chosenPhotos',
    'chosenPhotosOnly',
    'chosenPhotosInOrder',
    'manualPhotosOnly',
    'autoSubmit',
    'submitWithoutTagMatch',
    'mustIncludeTags',
    'shouldIncludeTags',
    'ignoreTitleWords',
    'scenario',
    'exposure',
];

// JSON leaves out a key whose value is undefined, so an answer that went missing would read like one that equals the
// answer it is compared with. It is written down instead.
const asStored = (tree: unknown): unknown =>
    parseJson(JSON.stringify(tree, (_key, value: unknown) => (value === undefined ? '<undefined>' : value)));

const isSame = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// The entries of `values` that differ from `base`.
const sparse = (values: Tree, base: Tree): Tree =>
    Object.fromEntries(Object.entries(values).filter(([key, value]) => !isSame(value, base[key])));

/** The modules of the settings code, loaded for one case. */
type Modules = {
    settings: typeof settingsModule;
    join: typeof joinModule;
    scenarioStatus: typeof scenarioStatusModule;
    ruleBehaviour: typeof ruleBehaviourModule;
    challengeFacts: typeof challengeFactsModule;
    schema: typeof schemaModule;
};

const loadModules = (ledger: ScenarioStateLedger): Modules => {
    jest.doMock('../../../src/ts/core/scenarioStateStore', () => ({
        __esModule: true,
        ...jest.requireActual<typeof scenarioStateStoreModule>('../../../src/ts/core/scenarioStateStore'),
        scenarioStateLedger: ledger,
        mockScenarioStateLedger: ledger,
        ledgerFor: () => ledger,
        scenarioStepLock: () => ({ ok: true, release: () => {} }),
    }));
    let modules: Modules | null = null;
    jest.isolateModules(() => {
        installHeadlessTestPlatform();
        modules = {
            settings: require('../../../src/ts/core/settings') as typeof settingsModule,
            join: require('../../../src/ts/core/services/joinChallenges/settingsResolution') as typeof joinModule,
            scenarioStatus: require('../../../src/ts/core/services/scenarioStatus') as typeof scenarioStatusModule,
            ruleBehaviour: require('../../../src/ts/core/settings/ruleBehaviour') as typeof ruleBehaviourModule,
            challengeFacts: require('../../../src/ts/core/settings/challengeFacts') as typeof challengeFactsModule,
            schema: require('../../../src/ts/core/settings/schema') as typeof schemaModule,
        };
    });
    if (!modules) throw new Error('the settings modules did not load');
    return modules;
};

/** The native side of the Android background service, in memory: the configuration and the title pins. */
const memoryStore = (c: Case): AndroidHeadlessStore => {
    const config = JSON.stringify(c.config);
    const titlePins = JSON.stringify(c.titlePins);
    return {
        read: () => config,
        write: () => false,
        readKey: (key) => (key === 'gs_title_pins' ? titlePins : null),
    };
};

/** The questions asked of the settings code, each answer checked and in the shape the golden file holds. */
const questionsFor = ({ settings, join, scenarioStatus, ruleBehaviour, challengeFacts, schema }: Modules) => {
    // A configuration that did not load answers defaults, which can equal the recorded answers.
    const checked = <T>(answer: T): T => {
        const recovery = settings.getSettingsRecovery();
        if (recovery) throw new Error(`the configuration of the case did not load: ${JSON.stringify(recovery)}`);
        return answer;
    };
    const effectiveAll = (id: string | null): Tree =>
        Object.fromEntries(
            Object.keys(schema.SETTINGS_SCHEMA).map((key) => [key, checked(settings.getEffectiveSetting(key, id))]),
        );
    const profileOf = (profile: { name: string; values: object } | null) =>
        profile ? { name: profile.name, values: profile.values } : null;
    const ruleValues = (target: RuleMatchChallenge | string, suppress: boolean) => {
        const info = checked(settings.getTitleProfile(invalid(target)));
        return suppress
            ? { values: info.inlineValues, sources: info.inlineSources, profile: null }
            : { values: info.ruleValues, sources: info.ruleSources, profile: profileOf(info.profile) };
    };
    const tagsOf = (challenge: RuleMatchChallenge, values: Tree): Tree => {
        const words = checked(settings.getEffectiveIgnoreTitleWords(invalid(challenge)));
        return {
            ...Object.fromEntries(
                TAG_KEYS.map((key) => [key, checked(settings.getEffectiveTagSetting(key, invalid(challenge)))]),
            ),
            ignoreTitleWords: isSame(words, values.ignoreTitleWords) ? 'same as the value' : words,
        };
    };
    const scenarios = () =>
        Object.fromEntries(
            Object.values(checked(settings.getScenarios())).map((scenario) => [
                scenario.name,
                {
                    start: scenario.start,
                    phases: Object.fromEntries(
                        Object.entries(scenario.phases).map(([name, phase]) => [
                            name,
                            Object.keys(phase.settings ?? {}).sort(),
                        ]),
                    ),
                },
            ]),
        );
    const statusOf = (id: string) => {
        const { assigned, scenario, state, corrupt } = checked(scenarioStatus.getScenarioStatus(id));
        return {
            assigned,
            scenario: scenario?.name ?? null,
            phase: state?.phase ?? null,
            corrupt,
            phaseMissing: Boolean(scenario && state && !corrupt && !scenario.phases[state.phase]),
        };
    };
    const titleOf = (id: string): string => {
        const { title } = checked(challengeFacts.challengeTargetForId(id));
        return typeof title === 'string' ? title : '';
    };
    // The classification of react/hooks/useCustomizedChallengeIds.ts, over the settings facade.
    const customization = (id: string, title: string) => {
        const manual = Object.keys(checked(settings.getChallengeOverrides(id))).length > 0;
        const rules = checked(settings.getTitleProfile(title, id));
        const automatic = rules.profile !== null && !rules.suppressed;
        if (manual) return automatic ? 'both' : 'manual';
        if (automatic) return 'profile';
        return ruleBehaviour.hasPostJoinInlineValue(rules.inlineValues) ? 'rule' : null;
    };
    // The ledger states worth reading a challenge under, when its assigned scenario can run: unreadable state of three
    // kinds, a state of another scenario, each phase, a phase that is gone, and the name in other spellings.
    const statesFor = (id: string, found: ReturnType<typeof scenarios>): Array<[string, LedgerEntry]> => {
        const { assigned, scenario } = statusOf(id);
        if (scenario === null || !Object.hasOwn(found, scenario)) return [];
        const { start, phases } = found[scenario];
        const state = (name: string, phase: string): LedgerEntry => ({
            corrupt: false,
            state: { scenario: name, phase },
        });
        return [
            ['corrupt:file', { corrupt: 'file', state: null }],
            ['corrupt:record', { corrupt: 'record', state: null }],
            ['corrupt:unloaded', { corrupt: 'unloaded', state: null }],
            ['other scenario', state('Some Other Plan', start)],
            ['phase gone', state(scenario, 'removed')],
            ['name upper-cased', state(scenario.toUpperCase(), start)],
            ['name padded', state(` ${scenario} `, start)],
            ['assigned spelling', state(assigned, start)],
            ...Object.keys(phases).map((phase): [string, LedgerEntry] => [`phase ${phase}`, state(scenario, phase)]),
        ];
    };

    return {
        checked,
        effectiveAll,
        profileOf,
        ruleValues,
        tagsOf,
        scenarios,
        statusOf,
        titleOf,
        customization,
        statesFor,
        settings,
        join,
    };
};

type Questions = ReturnType<typeof questionsFor>;

/** One joined challenge or listed id: under no ledger state, then as what each state changes. */
const askChallenge = (
    q: Questions,
    challenge: RuleMatchChallenge,
    globalValues: Tree,
    found: ReturnType<Questions['scenarios']>,
    ledger: Record<string, LedgerEntry>,
): Tree => {
    const { checked, settings } = q;
    const id = String(challenge.id);
    const title = typeof challenge.title === 'string' ? challenge.title : '';
    const values = q.effectiveAll(id);
    const tags = q.tagsOf(challenge, values);
    const info = checked(settings.getTitleProfile(title, id));
    const record: Tree = {
        title: q.titleOf(id),
        values: sparse(values, globalValues),
        tags,
        overrides: checked(settings.getChallengeOverrides(id)),
        customization: q.customization(id, title),
        titleProfile: {
            profile: q.profileOf(info.profile),
            suppressed: info.suppressed,
            ruleValues: info.ruleValues,
            inlineValues: info.inlineValues,
            ruleSources: info.ruleSources,
            inlineSources: info.inlineSources,
        },
        entryPin: checked(settings.getEntryPins(id)),
        scenario: q.statusOf(id),
    };
    const states: Tree = {};
    for (const [label, entry] of q.statesFor(id, found)) {
        ledger[id] = entry;
        const underState = q.effectiveAll(id);
        states[label] = {
            scenario: q.statusOf(id),
            values: sparse(underState, values),
            tags: sparse(q.tagsOf(challenge, underState), tags),
        };
        delete ledger[id];
    }
    if (Object.keys(states).length > 0) record.ledger = states;
    return record;
};

/** One challenge read as a target of the rules and of the join decisions. */
const askTarget = (q: Questions, target: RuleMatchChallenge, globalValues: Tree): Tree => {
    const { checked, settings, join } = q;
    const ruled = q.ruleValues(target, false);
    const answered = Object.fromEntries(
        [...new Set([...JOIN_KEYS, ...Object.keys(ruled.values)])].map((key) => [
            key,
            checked(join.resolveJoinSetting(key, invalid(target))),
        ]),
    );
    return {
        ruleValues: ruled,
        inlineValues: q.ruleValues(target, true),
        ruleProfile: q.profileOf(checked(settings.getTitleProfile(invalid(target))).profile),
        joinOptIn: checked(settings.hasRuleJoinOptIn(invalid(target))),
        join: sparse(answered, globalValues),
    };
};

/**
 * Ask everything: the value of every setting for the global read, every challenge (under every ledger state) and every
 * challenge not joined yet, and each of the other decisions. A challenge's values are recorded as what differs from
 * the global read, and a ledger state's values as what differs from no state.
 */
const ask = (modules: Modules, c: Case, ledger: Record<string, LedgerEntry>): Tree => {
    const q = questionsFor(modules);
    const { checked, settings, join } = q;
    settings.rememberChallengeTitles(invalid(c.challenges));

    const found = q.scenarios();
    const globalValues = q.effectiveAll(null);

    const listed = [...c.challenges, ...c.offList.map((id): RuleMatchChallenge => ({ id }))];
    const challenges: Tree = {};
    for (const challenge of listed) {
        const id = String(challenge.id);
        if (Object.hasOwn(challenges, id)) continue;
        challenges[id] = askChallenge(q, challenge, globalValues, found, ledger);
    }

    const targets: Tree = {};
    for (const target of c.challenges) {
        targets[`challenge ${String(target.id)}`] = askTarget(q, target, globalValues);
    }
    c.candidates.forEach((target, index) => {
        targets[`candidate ${String(target.id ?? index)}`] = askTarget(q, target, globalValues);
    });
    const titles = new Set(
        [...c.challenges, ...c.candidates].map((target) => (typeof target.title === 'string' ? target.title : '')),
    );
    for (const title of titles) {
        targets[`title ${JSON.stringify(title)}`] = {
            ruleValues: q.ruleValues(title, false),
            inlineValues: q.ruleValues(title, true),
        };
    }

    return {
        global: {
            values: globalValues,
            anyRuleEnablesAutoJoin: checked(join.anyTitleRuleEnablesAutoJoin()),
            autoJoinActive: checked(join.isAutoJoinActive()),
            scenarios: found,
            profiles: checked(settings.getChallengeProfiles()),
        },
        challenges,
        targets,
    };
};

const headless = globalThis as typeof globalThis & { AndroidHeadlessStore?: AndroidHeadlessStore };

/** Everything the settings code answers for a case, as the golden file holds it. */
const answersFor = (c: Case): unknown => {
    const ledger: Record<string, LedgerEntry> = {};
    const stateLedger = invalid<ScenarioStateLedger>({
        get: (challengeId: string | number) => {
            const key = String(challengeId);
            const entry = Object.hasOwn(ledger, key) ? ledger[key] : { corrupt: false, state: null };
            return { ...entry, epoch: { all: 0, gen: 0 } };
        },
    });
    jest.useFakeTimers({ now: c.now * 1000, doNotFake: ['performance', 'hrtime', 'nextTick', 'queueMicrotask'] });
    try {
        const modules = loadModules(stateLedger);
        headless.AndroidHeadlessStore = memoryStore(c);
        return asStored(ask(modules, c, ledger));
    } finally {
        delete headless.AndroidHeadlessStore;
        restoreNodeTestPlatform();
        jest.useRealTimers();
    }
};

export { answersFor, isCase };
