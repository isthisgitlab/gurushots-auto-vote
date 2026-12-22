import { createPrivateKey, createPublicKey, sign, verify, KeyObject, type KeyLike } from 'node:crypto';

type BookmarkletPayload =
    | { channel: 'dev'; loader: string; integrity: string }
    | {
          channel: 'production';
          loader: string;
          integrity: string;
          tag: string;
          commit: string;
          assets: Record<string, string>;
      };

type BootstrapOptions = { channel: BookmarkletPayload['channel']; origin: string; publicKey: KeyLike };

const productionVersionFiles = [
    'loader.js',
    'remote/index.html',
    'remote/bookmarkletPanel-bundle.js',
    'remote/styles.css',
    'remote/THIRD_PARTY_NOTICES.txt',
    'control/index.html',
    'control/bookmarkletControl-bundle.js',
    'control/styles.css',
    'control/THIRD_PARTY_NOTICES.txt',
    'LICENSE',
    'NOTICE',
];
const productionRootFiles = ['privacy.html', 'privacy.lv.html'];
const bookmarkletProductionFiles = (version: string): string[] =>
    [...productionVersionFiles.map((name) => `${version}/${name}`), ...productionRootFiles].sort();

// Keep this validator aligned with the browser bootstrap validator.
const validatePayload = (value: unknown): BookmarkletPayload => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid manifest payload');
    const payload = value as Record<string, unknown>;
    const sri = (v: unknown): v is string => typeof v === 'string' && /^sha384-[A-Za-z0-9+/]{64}$/.test(v);
    if (!sri(payload.integrity)) throw new Error('Invalid loader integrity');
    if (payload.channel === 'dev') {
        if (payload.loader !== 'loader.js' || Object.keys(payload).sort().join(',') !== 'channel,integrity,loader')
            throw new Error('Invalid dev manifest');
        return payload as BookmarkletPayload;
    }
    if (
        payload.channel !== 'production' ||
        typeof payload.loader !== 'string' ||
        !/^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.]+)?\/loader\.js$/.test(payload.loader) ||
        typeof payload.tag !== 'string' ||
        payload.tag !== `v${payload.loader.slice(0, -10)}` ||
        typeof payload.commit !== 'string' ||
        !/^[0-9a-f]{40}$/.test(payload.commit) ||
        !payload.assets ||
        typeof payload.assets !== 'object' ||
        Array.isArray(payload.assets) ||
        Object.keys(payload).sort().join(',') !== 'assets,channel,commit,integrity,loader,tag'
    )
        throw new Error('Invalid production manifest');
    const assets = payload.assets as Record<string, unknown>;
    if (
        assets[payload.loader] !== payload.integrity ||
        Object.entries(assets).some(
            ([name, hash]) =>
                !/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(name) ||
                name.split('/').some((part) => part === '.' || part === '..') ||
                !sri(hash),
        )
    )
        throw new Error('Invalid asset digests');
    if (Object.keys(assets).sort().join('\n') !== bookmarkletProductionFiles(payload.loader.slice(0, -10)).join('\n'))
        throw new Error('Invalid asset inventory');
    return payload as BookmarkletPayload;
};

const signBookmarkletManifest = (privateKey: KeyLike, payload: BookmarkletPayload): string => {
    const key = privateKey instanceof KeyObject ? privateKey : createPrivateKey(privateKey);
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
        throw new Error('Invalid private key');
    const bytes = Buffer.from(JSON.stringify(validatePayload(payload)));
    const signature = sign('sha256', bytes, { key, dsaEncoding: 'ieee-p1363' });
    return JSON.stringify({ payload: bytes.toString('base64url'), signature: signature.toString('base64url') });
};

const verifyBookmarkletManifest = (publicKey: KeyLike, serialized: string): BookmarkletPayload => {
    const key = publicKey instanceof KeyObject ? publicKey : createPublicKey(publicKey);
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
        throw new Error('Invalid public key');
    const envelope: unknown = JSON.parse(serialized);
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope))
        throw new Error('Invalid manifest envelope');
    const record = envelope as Record<string, unknown>;
    if (
        Object.keys(record).sort().join(',') !== 'payload,signature' ||
        typeof record.payload !== 'string' ||
        typeof record.signature !== 'string' ||
        !/^[A-Za-z0-9_-]+$/.test(record.payload) ||
        !/^[A-Za-z0-9_-]+$/.test(record.signature)
    )
        throw new Error('Invalid manifest envelope');
    const bytes = Buffer.from(record.payload, 'base64url');
    const signature = Buffer.from(record.signature, 'base64url');
    if (signature.length !== 64 || !verify('sha256', bytes, { key, dsaEncoding: 'ieee-p1363' }, signature))
        throw new Error('Invalid manifest signature');
    return validatePayload(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
};

const createBookmarkletBootstrap = ({ channel, origin, publicKey }: BootstrapOptions): Buffer => {
    const base = new URL(origin);
    if (
        base.href !== origin ||
        !origin.endsWith('/') ||
        base.search ||
        base.hash ||
        base.username ||
        base.password ||
        (channel === 'dev' ? base.origin !== 'http://127.0.0.1:17837' : base.protocol !== 'https:')
    )
        throw new Error('Invalid bookmarklet base URL');
    const key =
        typeof publicKey === 'object' && 'type' in publicKey && publicKey.type === 'public'
            ? (publicKey as KeyObject)
            : createPublicKey(publicKey);
    if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1')
        throw new Error('Invalid public key');
    const spki = key.export({ type: 'spki', format: 'der' }).toString('base64');
    return Buffer.from(
        `(()=>{
const channel=${JSON.stringify(channel)},base=${JSON.stringify(origin)},spki=${JSON.stringify(spki)};
const validate=value=>{
if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid manifest payload');
const sri=v=>typeof v==='string'&&/^sha384-[A-Za-z0-9+/]{64}$/.test(v);
if(!sri(value.integrity))throw Error('Invalid loader integrity');
if(value.channel==='dev'){if(value.loader!=='loader.js'||Object.keys(value).sort().join(',')!=='channel,integrity,loader')throw Error('Invalid dev manifest');return value;}
if(value.channel!=='production'||typeof value.loader!=='string'||!new RegExp('^[0-9]+[.][0-9]+[.][0-9]+(?:-[0-9A-Za-z.]+)?/loader[.]js$').test(value.loader)||typeof value.tag!=='string')throw Error('Invalid production manifest');
if(value.tag!=='v'+value.loader.slice(0,-10)||typeof value.commit!=='string'||!/^[0-9a-f]{40}$/.test(value.commit)||!value.assets||typeof value.assets!=='object'||Array.isArray(value.assets)||Object.keys(value).sort().join(',')!=='assets,channel,commit,integrity,loader,tag')throw Error('Invalid production manifest');
if(value.assets[value.loader]!==value.integrity||Object.entries(value.assets).some(([name,hash])=>!new RegExp('^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)*$').test(name)||name.split('/').some(part=>part==='.'||part==='..')||!sri(hash)))throw Error('Invalid asset digests');
if(Object.keys(value.assets).sort().join('\\n')!==[...${JSON.stringify(productionVersionFiles)}.map(name=>value.loader.slice(0,-10)+'/'+name),...${JSON.stringify(productionRootFiles)}].sort().join('\\n'))throw Error('Invalid asset inventory');
return value;
};
const decode=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
(async()=>{
if(window.top!==window||location.origin!=='https://gurushots.com')throw Error('Open this bookmark on the top-level GuruShots page.');
const response=await fetch(new URL('manifest.json',base),{mode:'cors',credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(10000)});
if(!response.ok)throw Error('Could not load the update manifest.');
const envelope=await response.json();
if(!envelope||typeof envelope!=='object'||Array.isArray(envelope)||Object.keys(envelope).sort().join(',')!=='payload,signature'||typeof envelope.payload!=='string'||typeof envelope.signature!=='string'||!/^[A-Za-z0-9_-]+$/.test(envelope.payload)||!/^[A-Za-z0-9_-]+$/.test(envelope.signature))throw Error('Invalid update manifest.');
const bytes=decode(envelope.payload),signature=decode(envelope.signature);
const key=await crypto.subtle.importKey('spki',decode(spki),{name:'ECDSA',namedCurve:'P-256'},false,['verify']);
if(signature.length!==64||!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,signature,bytes))throw Error('Update signature is invalid.');
const payload=validate(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
if(payload.channel!==channel)throw Error('Update channel does not match.');
const url=new URL(payload.loader,base);
if(url.origin!==new URL(base).origin||url.href!==base+payload.loader)throw Error('Invalid loader URL.');
const script=document.createElement('script');script.src=url.href;script.integrity=payload.integrity;script.crossOrigin='anonymous';script.referrerPolicy='no-referrer';script.onerror=()=>alert('Could not load the verified bookmarklet. Check your connection and try again.');document.head.appendChild(script);
})().catch(error=>alert('Could not start the bookmarklet: '+(error instanceof Error?error.message:String(error))));
})();
`,
    );
};

export { bookmarkletProductionFiles, createBookmarkletBootstrap, signBookmarkletManifest, verifyBookmarkletManifest };
export type { BookmarkletPayload, BootstrapOptions };
