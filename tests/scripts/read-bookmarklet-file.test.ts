jest.unmock('fs');
jest.unmock('path');
jest.unmock('os');
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadDevKey } from '../../scripts/bookmarklet-dev-key';
import { readBookmarkletFile } from '../../scripts/lib/read-bookmarklet-file';

let root: string;
let file: string;

beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'bookmarklet-read-'));
    file = path.join(root, 'input');
    fs.writeFileSync(file, 'original bytes');
});

afterEach(() => {
    jest.restoreAllMocks();
    fs.rmSync(root, { recursive: true, force: true });
});

test('reads the regular file and distinguishes a missing input', () => {
    expect(readBookmarkletFile(file)).toEqual(Buffer.from('original bytes'));
    expect(readBookmarkletFile(path.join(root, 'missing'))).toBeNull();
});

test('does not read through a descriptor with a different device identity', () => {
    const observed = fs.statSync(file);
    observed.dev++;
    jest.spyOn(fs, 'fstatSync').mockReturnValueOnce(observed);
    const read = jest.spyOn(fs, 'readFileSync');
    expect(() => readBookmarkletFile(file)).toThrow('Invalid bookmarklet file type or identity');
    expect(read.mock.calls.some(([input]) => typeof input === 'number' || input === file)).toBe(false);
});

test('rejects a path entry that is no longer a regular file', () => {
    const directory = fs.statSync(root);
    const lstat = jest.spyOn(fs, 'lstatSync');
    if (process.platform === 'win32') lstat.mockReturnValueOnce(fs.statSync(file));
    lstat.mockReturnValueOnce(directory);
    expect(() => readBookmarkletFile(file)).toThrow('Invalid bookmarklet file type or identity');
});

describe('Windows path validation', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform');
    beforeEach(() => {
        Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
    });

    afterEach(() => {
        if (platform) Object.defineProperty(process, 'platform', platform);
    });

    test('rejects network and device namespaces before opening the input', () => {
        const open = jest.spyOn(fs, 'openSync');
        jest.spyOn(path, 'resolve').mockReturnValueOnce('\\\\server\\share\\input');
        expect(() => readBookmarkletFile(file)).toThrow('require a local Windows drive path');
        expect(open).not.toHaveBeenCalled();
    });

    test('rejects an unsupported key path before creating a directory', () => {
        const mkdir = jest.spyOn(fs, 'mkdirSync');
        jest.spyOn(path, 'resolve').mockReturnValueOnce('\\\\server\\share\\key.pem');
        expect(() => loadDevKey(file)).toThrow('Cannot use development signing key');
        expect(mkdir).not.toHaveBeenCalled();
    });

    test('creates and reuses a development key when its parent directory is absent', () => {
        const key = path.join(root, 'missing-parent', 'key.pem');
        expect(fs.existsSync(path.dirname(key))).toBe(false);
        const first = loadDevKey(key);
        expect(fs.statSync(key).isFile()).toBe(true);
        expect(loadDevKey(key).equals(first)).toBe(true);
    });

    test('rejects nonregular entries before opening and identifies absent entries', () => {
        const open = jest.spyOn(fs, 'openSync');
        expect(() => readBookmarkletFile(root)).toThrow('Invalid bookmarklet file type');
        expect(readBookmarkletFile(path.join(root, 'missing'))).toBeNull();
        expect(open).not.toHaveBeenCalled();
    });

    test('rejects a mismatch with the entry checked before opening', () => {
        const earlier = fs.statSync(file);
        earlier.ino++;
        jest.spyOn(fs, 'lstatSync').mockReturnValueOnce(earlier);
        expect(() => readBookmarkletFile(file)).toThrow('Invalid bookmarklet file type or identity');
    });

    test.each([true, false])('checks entry presence when opening reports a missing target (%s)', (exists) => {
        const lstat = jest.spyOn(fs, 'lstatSync');
        lstat.mockReturnValueOnce(fs.statSync(file));
        if (!exists) lstat.mockReturnValueOnce(undefined);
        jest.spyOn(fs, 'openSync').mockImplementationOnce(() => {
            throw Object.assign(new Error('Missing target'), { code: 'ENOENT' });
        });
        if (exists) expect(() => readBookmarkletFile(file)).toThrow('Invalid bookmarklet file');
        else expect(readBookmarkletFile(file)).toBeNull();
    });
});
