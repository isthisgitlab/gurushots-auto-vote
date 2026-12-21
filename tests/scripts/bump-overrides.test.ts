import fs from 'node:fs';
import ncu from 'npm-check-updates';
import { main } from '../../scripts/bump-overrides';
import { isPlainObject } from '../../src/ts/core/plainObject';

jest.mock('npm-check-updates', () => ({ __esModule: true, default: { run: jest.fn() } }));
jest.mock('node:fs', () => {
    const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
    const mocked = { ...actual, readFileSync: jest.fn(), writeFileSync: jest.fn() };
    return { __esModule: true, ...mocked, default: mocked };
});

const read = jest.mocked(fs.readFileSync);
const write = jest.mocked(fs.writeFileSync);
const run = jest.mocked(ncu.run);

/** Answers each lookup from `latest`, as ncu does: only packages with a newer version. */
const publish = (latest: Record<string, string>) =>
    run.mockImplementation((async (options: { packageData: string }) => {
        const data: unknown = JSON.parse(options.packageData);
        if (!isPlainObject(data) || !isPlainObject(data.dependencies)) throw new Error('unexpected package data');
        const [name] = Object.keys(data.dependencies);
        return latest[name] ? { [name]: latest[name] } : {};
    }) as typeof ncu.run);

describe('bump-overrides', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    it('rewrites the catalog and override pins and keeps everything else', async () => {
        const workspace = [
            'minimumReleaseAge: 360',
            'catalog:',
            '    tar: 8.1.10',
            '# why',
            'overrides:',
            "    'tar@<8.0.2': 'catalog:'",
            "    'glob@>=9 <15': 15.0.9",
            "    'typed-rest-client@2.3.1>qs': '6.17.2'",
            "    '@parcel/watcher@<2.6.0': 2.6.0",
            '',
        ].join('\n');
        read.mockReturnValue(workspace);
        publish({ tar: '8.1.12', glob: '16.0.0', qs: '6.18.0' });

        await main();

        expect(write).toHaveBeenCalledWith(
            expect.stringContaining('pnpm-workspace.yaml'),
            workspace.replace('8.1.10', '8.1.12').replace('15.0.9', '16.0.0').replace('6.17.2', '6.18.0'),
        );
        expect(run).toHaveBeenCalledWith(expect.objectContaining({ cooldown: '360m' }));
        expect(run).toHaveBeenCalledTimes(4);
    });

    it('leaves the file alone when nothing is newer', async () => {
        read.mockReturnValue('overrides:\n    uuid: 14.0.3\n');
        publish({});

        await main();

        expect(write).not.toHaveBeenCalled();
        expect(run).toHaveBeenCalledWith(expect.objectContaining({ cooldown: '0m' }));
    });
});
