import { createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import fs from 'node:fs';
import {
    packBookmarklet,
    signArchive,
    stageSignedBookmarklet,
    verifyArchive,
    type SignedRelease,
} from './build-site/signed-bookmarklet';
import { runIfMain } from './lib/run-if-main';

const env = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new Error(`Missing ${name}`);
    return value;
};
const checkedArchive = (name: string, digestName: string): Buffer => {
    const archive = fs.readFileSync(env(name));
    const expected = env(digestName);
    if (!/^[0-9a-f]{64}$/.test(expected) || createHash('sha256').update(archive).digest('hex') !== expected)
        throw new Error('Bookmarklet archive digest mismatch');
    return archive;
};
const readRelease = (prefix: string): SignedRelease => ({
    archive: checkedArchive(`${prefix}_ARCHIVE`, `${prefix}_ARCHIVE_SHA256`),
    signed: fs.readFileSync(env(`${prefix}_MANIFEST`), 'utf8'),
    tag: env(`${prefix}_TAG`),
    source: env(`${prefix}_SOURCE`),
    commit: env(`${prefix}_COMMIT`),
});
const main = (): void => {
    const command = process.argv[2];
    if (command === 'pack') {
        fs.writeFileSync(
            env('BOOKMARKLET_ARCHIVE'),
            packBookmarklet(env('BOOKMARKLET_TREE'), env('BOOKMARKLET_TAG'), env('BOOKMARKLET_SOURCE')),
        );
        return;
    }
    if (command === 'sign') {
        const archive = checkedArchive('BOOKMARKLET_ARCHIVE', 'BOOKMARKLET_ARCHIVE_SHA256');
        const key = createPrivateKey(env('BOOKMARKLET_PRIVATE_KEY'));
        if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
            throw new Error('Invalid bookmarklet signing key');
        fs.writeFileSync(
            env('BOOKMARKLET_MANIFEST'),
            signArchive(archive, env('BOOKMARKLET_TAG'), env('BOOKMARKLET_SOURCE'), env('BOOKMARKLET_COMMIT'), key),
        );
        return;
    }
    const key = createPublicKey(env('BOOKMARKLET_PUBLIC_KEY'));
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
        throw new Error('Invalid bookmarklet public key');
    const current = readRelease('CURRENT');
    if (command === 'verify') {
        verifyArchive(current.archive, current.signed, current.tag, current.source, current.commit, key);
        return;
    }
    if (command === 'stage') {
        stageSignedBookmarklet(
            current,
            process.env.PREVIOUS_ARCHIVE ? readRelease('PREVIOUS') : null,
            env('BOOKMARKLET_OUTPUT'),
            key,
        );
        return;
    }
    throw new Error('Invalid bookmarklet release command');
};
runIfMain(require.main, module, main);
export { main };
