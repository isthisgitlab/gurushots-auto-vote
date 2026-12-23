import fs from 'node:fs';
import path from 'node:path';
import { isPlainObject } from '../../src/ts/core/plainObject';

const sameRegularFile = (entry: fs.Stats, opened: fs.Stats): boolean =>
    entry.isFile() && entry.dev === opened.dev && entry.ino === opened.ino;

function readBookmarkletFile(file: string, validate?: (opened: fs.Stats) => void): Buffer | null {
    const target = path.resolve(file);
    const windows = process.platform === 'win32';
    let earlier: fs.Stats | undefined;
    if (windows) {
        // Node lacks no-follow and nonblocking open flags on Windows. The
        // caller must use a directory controlled by the developer or build.
        if (target.startsWith('\\\\')) throw new Error('Bookmarklet files require a local Windows drive path.');
        earlier = fs.lstatSync(target, { throwIfNoEntry: false });
        if (!earlier) return null;
        if (!earlier.isFile()) throw new Error('Invalid bookmarklet file type.');
    }

    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    let fd: number;
    try {
        fd = fs.openSync(target, windows ? O_RDONLY : O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    } catch (error) {
        if (isPlainObject(error) && error.code === 'ENOENT') {
            if (!windows || !fs.lstatSync(target, { throwIfNoEntry: false })) return null;
        }
        throw new Error('Invalid bookmarklet file.', { cause: error });
    }

    try {
        const opened = fs.fstatSync(fd);
        if (
            !opened.isFile() ||
            !sameRegularFile(fs.lstatSync(target), opened) ||
            (earlier && !sameRegularFile(earlier, opened))
        ) {
            throw new Error('Invalid bookmarklet file type or identity.');
        }
        validate?.(opened);
        return fs.readFileSync(fd);
    } finally {
        fs.closeSync(fd);
    }
}

export { readBookmarkletFile };
