/** @jest-environment @happy-dom/jest-environment */
import { loaderBase, openPanel } from '../../src/ts/shells/bookmarklet/loader';
import { startPanel } from '../../src/ts/shells/bookmarklet/panel';

describe('bookmarklet presentation', () => {
    afterEach(() => {
        document.body.replaceChildren();
    });

    it('accepts only versioned production loader URLs', () => {
        expect(loaderBase('https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1.2.3/loader.js')?.href).toBe(
            'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/',
        );
        for (const url of [
            'https://other.example/gurushots-auto-vote/bookmarklet/1/loader.js',
            'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/loader.js',
            'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1/loader.js?x=1',
            'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1/loader.js#x',
            'https://user@isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1/loader.js',
            'https://:password@isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1/loader.js',
            'invalid',
        ])
            expect(loaderBase(url)).toBeNull();
    });

    it('removes its own script after loading, including when its script URL is rejected', () => {
        for (const src of [
            'https://isthisgitlab.github.io/gurushots-auto-vote/bookmarklet/1/loader.js',
            'https://other.example/loader.js',
        ]) {
            const script = document.createElement('script');
            script.src = src;
            const remove = jest.spyOn(script, 'remove');
            Object.defineProperty(document, 'currentScript', { configurable: true, value: script });
            try {
                jest.isolateModules(() => {
                    jest.requireActual('../../src/ts/shells/bookmarklet/loader');
                });
                expect(remove).toHaveBeenCalledTimes(1);
            } finally {
                Reflect.deleteProperty(document, 'currentScript');
            }
        }
    });

    it('toggles one frame and only accepts a close message from that frame', () => {
        const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
        const button = document.createElement('button');
        document.body.append(button);
        button.focus();
        const base = new URL('https://pages.example/bookmarklet/');
        openPanel(window, document, base, window.location.origin);
        const frame = document.querySelector('iframe');
        const postMessage = jest.fn();
        const frameWindow = { postMessage } as Pick<Window, 'postMessage'> as Window;
        Object.defineProperty(frame!, 'contentWindow', { value: frameWindow });
        frame?.dispatchEvent(new Event('load'));
        expect(postMessage).toHaveBeenCalledWith({ type: 'init' }, base.origin);
        expect(frame?.referrerPolicy).toBe('no-referrer');
        expect(frame?.src).toBe('https://pages.example/bookmarklet/remote/');
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: window, data: { type: 'close' } }),
        );
        expect(document.querySelector('iframe')).toBe(frame);
        for (const data of [null, 'close', { unrelated: 'close' }, { type: 'init' }]) {
            window.dispatchEvent(new MessageEvent('message', { origin: base.origin, source: frameWindow, data }));
            expect(document.querySelector('iframe')).toBe(frame);
        }
        window.dispatchEvent(
            new MessageEvent('message', {
                origin: base.origin,
                source: frameWindow,
                data: { type: 'close', extra: true },
            }),
        );
        expect(document.querySelector('iframe')).toBe(frame);
        window.dispatchEvent(
            new MessageEvent('message', { origin: base.origin, source: frameWindow, data: { type: 'close' } }),
        );
        expect(document.querySelector('iframe')).toBeNull();
        expect(document.activeElement).toBe(button);
        openPanel(window, document, base, window.location.origin);
        button.remove();
        openPanel(window, document, base, window.location.origin);
        expect(document.querySelector('iframe')).toBeNull();
        consoleError.mockRestore();
    });

    it('mounts only after the parent sends the exact initialization message', () => {
        const postMessage = jest.fn();
        const parent = { postMessage } as Pick<Window, 'postMessage'> as Window;
        const original = Object.getOwnPropertyDescriptor(window, 'parent');
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
        document.body.innerHTML = '<div id="root"></div>';
        startPanel(window, document, 'https://host.example');
        const root = document.getElementById('root')!;
        window.dispatchEvent(
            new MessageEvent('message', { origin: 'https://wrong.example', source: parent, data: { type: 'init' } }),
        );
        window.dispatchEvent(
            new MessageEvent('message', { origin: 'https://host.example', source: window, data: { type: 'init' } }),
        );
        window.dispatchEvent(
            new MessageEvent('message', {
                origin: 'https://host.example',
                source: parent,
                data: { type: 'init', extra: true },
            }),
        );
        expect(root.childElementCount).toBe(0);
        window.dispatchEvent(
            new MessageEvent('message', { origin: 'https://host.example', source: parent, data: { type: 'init' } }),
        );
        if (original) Object.defineProperty(window, 'parent', original);
        expect(root.querySelector('a')?.rel).toBe('noopener noreferrer');
        expect(root.querySelector('button')?.textContent).toBe('Close');
    });

    it('provides Latvian controls and targets the verified parent on close', () => {
        const postMessage = jest.fn();
        const parent = { postMessage } as Pick<Window, 'postMessage'> as Window;
        const original = Object.getOwnPropertyDescriptor(window, 'parent');
        const language = jest.spyOn(window.navigator, 'language', 'get').mockReturnValue('lv-LV');
        Object.defineProperty(window, 'parent', { configurable: true, value: parent });
        const origin = 'https://host.example';
        try {
            startPanel(window, document, origin);
            for (const data of [null, 'init', { unrelated: 'init' }, { type: 'close' }, { type: 'init' }]) {
                window.dispatchEvent(new MessageEvent('message', { origin, source: parent, data }));
            }
            document.body.innerHTML = '<div id="root"></div>';
            window.dispatchEvent(new MessageEvent('message', { origin, source: parent, data: { type: 'init' } }));
            expect(document.documentElement.lang).toBe('lv');
            expect(document.querySelector('a')?.textContent).toBe('Atvērt attālināto piekļuvi');
            document.querySelector('button')?.click();
            expect(postMessage).toHaveBeenCalledWith({ type: 'close' }, origin);
        } finally {
            if (original) Object.defineProperty(window, 'parent', original);
            document.documentElement.lang = '';
            language.mockRestore();
        }
    });
});
