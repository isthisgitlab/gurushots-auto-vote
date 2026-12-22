import { createPrivateKey, generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const devKeyPath = () => path.join(os.homedir(), '.gurushots-auto-vote', 'bookmarklet-dev-key.pem');

const loadDevKey = (file = devKeyPath()): KeyObject => {
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        if (!fs.existsSync(file)) {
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
        }
        const entry = fs.lstatSync(file);
        if (!entry.isFile()) throw new Error('The signing key must be a regular file.');
        const flags =
            fs.constants.O_RDONLY |
            (process.platform === 'win32' ? 0 : fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
        const fd = fs.openSync(file, flags);
        let pem: Buffer;
        try {
            const opened = fs.fstatSync(fd);
            if (!opened.isFile() || opened.dev !== entry.dev || opened.ino !== entry.ino)
                throw new Error('The signing key file changed during opening.');
            if (process.platform !== 'win32' && (opened.mode & 0o077) !== 0)
                throw new Error('The signing key must not be accessible to group or other users.');
            pem = fs.readFileSync(fd);
        } finally {
            fs.closeSync(fd);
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
