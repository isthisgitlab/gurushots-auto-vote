/**
 * Which layer a setting comes from: the schema default, the global defaults, the matching rules and their profile, a
 * challenge's own values and the active scenario phase. `cases.json` holds stored configurations with what they are
 * read against, `golden.json` what the settings code answers for each, one case on a line in both.
 *
 * A new setting adds an answer to every case. After such a change, or a deliberate change of what is resolved:
 *
 *     UPDATE_GOLDEN=1 pnpm jest tests/settings/precedence
 *
 * and review the diff. It rewrites the answers only, never the cases.
 */

import { isRecordOf, parseJsonAs, parseJsonObject } from '../../helpers/parseJson';
import { isPlainObject } from '../../../src/ts/core/plainObject';
import { answersFor, isCase } from './answers';

const CASES_FILE = `${__dirname}/cases.json`;
const GOLDEN_FILE = `${__dirname}/golden.json`;

const fs = jest.requireActual<typeof import('node:fs')>('fs');

const cases = Object.entries(parseJsonAs(fs.readFileSync(CASES_FILE, 'utf8'), isRecordOf(isCase)));

// The places where two trees differ, a key only one of them has among them.
const differences = (recorded: unknown, now: unknown, path = ''): string[] => {
    if (isPlainObject(recorded) && isPlainObject(now)) {
        return [...new Set([...Object.keys(recorded), ...Object.keys(now)])].flatMap((key) =>
            differences(
                Object.hasOwn(recorded, key) ? recorded[key] : undefined,
                Object.hasOwn(now, key) ? now[key] : undefined,
                path ? `${path}.${key}` : key,
            ),
        );
    }
    const before = JSON.stringify(recorded) ?? 'missing';
    const after = JSON.stringify(now) ?? 'missing';
    return before === after ? [] : [`${path}: recorded ${before.slice(0, 200)}, now ${after.slice(0, 200)}`];
};

test('a missing answer is a difference, on either side', () => {
    expect(differences({ a: 1, b: { c: null } }, { a: 1, b: {} })).toEqual(['b.c: recorded null, now missing']);
    expect(differences({}, { a: false })).toEqual(['a: recorded missing, now false']);
});

if (process.env.UPDATE_GOLDEN === '1') {
    test('regenerates the golden answers', () => {
        const lines = cases.map(([name, c]) => `${JSON.stringify(name)}: ${JSON.stringify(answersFor(c))}`);
        fs.writeFileSync(GOLDEN_FILE, `{\n${lines.join(',\n')}\n}\n`);
    });
} else {
    const golden = parseJsonObject(fs.readFileSync(GOLDEN_FILE, 'utf8'));

    describe('settings precedence', () => {
        test('every case has recorded answers, and no other is recorded', () => {
            expect(Object.keys(golden)).toEqual(cases.map(([name]) => name));
        });

        test.each(cases)('%s', (name, c) => {
            expect(differences(golden[name], answersFor(c)).slice(0, 8)).toEqual([]);
        });
    });
}
