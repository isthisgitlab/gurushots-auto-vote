import { createPrivateKey, generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readBookmarkletFile } from './lib/read-bookmarklet-file';

const devKeyPath = () => path.join(os.homedir(), '.gurushots-auto-vote', 'bookmarklet-dev-key.pem');

const readDevKey = (file: string): Buffer | null =>
    readBookmarkletFile(file, (opened) => {
        if (process.platform !== 'win32' && (opened.mode & 0o077) !== 0)
            throw new Error('The signing key must not be accessible to group or other users.');
    });

const loadDevKey = (file = devKeyPath()): KeyObject => {
    try {
        let pem = readDevKey(file);
        if (!pem) {
            fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
            const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
            const temp = path.join(path.dirname(file), `.bookmarklet-key-${process.pid}-${randomUUID()}`);
            try {
                fs.writeFileSync(temp, privateKey.export({ type: 'pkcs8', format: 'pem' }), {
                    mode: 0o600,
                    flag: 'wx',
                });
                try {
                    fs.linkSync(temp, file);
                } catch (error) {
                    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
                }
            } finally {
                fs.rmSync(temp, { force: true });
            }
            pem = readDevKey(file);
            if (!pem) throw new Error('The development signing key was not published.');
        }
        const key = createPrivateKey(pem);
        if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
            throw new Error('Expected a P-256 private key');
        }
        return key;
    } catch (error) {
        throw new Error(
            `Cannot use development signing key at ${file}. Check its permissions and file type, restore the saved key, or remove it and replace the bookmark.`,
            { cause: error },
        );
    }
};

export { devKeyPath, loadDevKey };
