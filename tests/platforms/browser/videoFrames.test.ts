/** @jest-environment @happy-dom/jest-environment */

import { extractBrowserVideoFrames } from '../../../src/ts/platforms/browser/videoFrames';
import { invalid } from '../../helpers/invalid';

const url = 'https://media.gurushots.com/video.mp4';

afterEach(() => jest.restoreAllMocks());

test('validates requests before fetching', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    await expect(extractBrowserVideoFrames('https://example.com/a', 1000, [0.5])).rejects.toThrow('allowed');
    await expect(extractBrowserVideoFrames(url, 1000, Array(9).fill(0.5))).rejects.toThrow('Too many');
    expect(fetchMock).not.toHaveBeenCalled();
});

test('rejects an oversized download and cancels its reader', async () => {
    const cancel = jest.fn();
    const body = new ReadableStream<Uint8Array>({
        start(controller) {
            controller.enqueue(new Uint8Array(64 * 1024 * 1024 + 1));
        },
        cancel,
    });
    const fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status: 200 }));
    await expect(extractBrowserVideoFrames(url, 1000, [0.5])).rejects.toThrow('too large');
    expect(fetchMock).toHaveBeenCalledWith(url, { credentials: 'omit', redirect: 'error', signal: undefined });
    expect(cancel).toHaveBeenCalled();
});

test('honors an already aborted signal without fetching', async () => {
    const fetchMock = jest.spyOn(globalThis, 'fetch');
    const controller = new AbortController();
    controller.abort();
    await expect(extractBrowserVideoFrames(url, 1000, [0.5], controller.signal)).rejects.toThrow('cancelled');
    expect(fetchMock).not.toHaveBeenCalled();
});

test('cancels a pending download read when aborted', async () => {
    let started = (): void => undefined;
    const reading = new Promise<void>((resolve) => {
        started = resolve;
    });
    const cancel = jest.fn();
    const body = new ReadableStream<Uint8Array>({ pull: () => started(), cancel });
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status: 200 }));
    const controller = new AbortController();
    const result = extractBrowserVideoFrames(url, 1000, [0.5], controller.signal);
    const rejected = expect(result).rejects.toThrow('cancelled');
    await reading;
    controller.abort();
    await rejected;
    expect(cancel).toHaveBeenCalled();
});

test.each(['success', 'abort', 'oversized', 'encodingAbort', 'alreadySeeked', 'canvasAbort', 'finalAbort'] as const)(
    'handles %s and releases the video',
    async (mode) => {
        const abort = mode === 'abort';
        jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1]), { status: 200 }));
        const video = document.createElement('video');
        const canvas = document.createElement('canvas');
        const controller = new AbortController();
        const draw = jest.fn(() => {
            if (abort) controller.abort();
        });
        jest.spyOn(canvas, 'getContext').mockImplementation(() => {
            if (mode === 'canvasAbort') controller.abort();
            return invalid<CanvasRenderingContext2D>({ drawImage: draw });
        });
        if (mode === 'finalAbort') {
            const decode = globalThis.atob;
            jest.spyOn(globalThis, 'atob').mockImplementation((value) => {
                const result = decode(value);
                controller.abort();
                return result;
            });
        }
        jest.spyOn(canvas, 'toDataURL').mockImplementation(() => {
            if (mode === 'encodingAbort') controller.abort();
            return mode === 'oversized'
                ? `data:image/jpeg;base64,${btoa('x'.repeat(2 * 1024 * 1024 + 1))}`
                : 'data:image/jpeg;base64,/9g=';
        });
        const load = jest.spyOn(video, 'load').mockImplementation(() => undefined);
        const create = document.createElement.bind(document);
        jest.spyOn(document, 'createElement').mockImplementation(
            invalid<typeof document.createElement>((name: string) => {
                if (name === 'video') return video;
                if (name === 'canvas') return canvas;
                return create(name);
            }),
        );
        Object.defineProperties(video, {
            videoWidth: { value: 1920 },
            videoHeight: { value: 1080 },
            duration: { value: 2 },
            src: {
                set: () => {
                    queueMicrotask(() => video.dispatchEvent(new Event('loadeddata')));
                },
            },
            currentTime: {
                get: () => (mode === 'alreadySeeked' ? 1 : 0),
                set: (value: number) => {
                    seeks.push(value);
                    queueMicrotask(() => video.dispatchEvent(new Event('seeked')));
                },
            },
        });
        const seeks: number[] = [];
        const createUrl = jest.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test');
        const revoke = jest.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const result = extractBrowserVideoFrames(
            url,
            3000,
            mode === 'finalAbort' ? [0.5] : [0.5, 1],
            controller.signal,
        );
        if (abort || mode === 'encodingAbort' || mode === 'canvasAbort' || mode === 'finalAbort')
            await expect(result).rejects.toThrow('cancelled');
        else if (mode === 'oversized') await expect(result).rejects.toThrow('JPEG is too large');
        else await expect(result).resolves.toEqual(['data:image/jpeg;base64,/9g=', 'data:image/jpeg;base64,/9g=']);
        expect(seeks).toEqual(
            mode === 'success' ? [1, 1.999] : mode === 'alreadySeeked' ? [1.999] : mode === 'canvasAbort' ? [] : [1],
        );
        expect([canvas.width, canvas.height]).toEqual([1280, 720]);
        expect(draw).toHaveBeenCalledTimes(
            mode === 'success' || mode === 'alreadySeeked' ? 2 : mode === 'canvasAbort' ? 0 : 1,
        );
        expect(createUrl).toHaveBeenCalledTimes(1);
        expect(revoke).toHaveBeenCalledWith('blob:test');
        expect(load).toHaveBeenCalled();
    },
);

test.each(['status', 'body'] as const)('rejects a video response with invalid %s', async (mode) => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        mode === 'status' ? new Response('error', { status: 500 }) : new Response(null, { status: 200 }),
    );
    await expect(extractBrowserVideoFrames(url, 1000, [0.5])).rejects.toThrow('download failed');
});

test.each(['error', 'dimensions', 'canvas', 'encoding', 'duration'] as const)(
    'handles video %s and releases its object URL',
    async (mode) => {
        jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1])));
        const video = document.createElement('video');
        const canvas = document.createElement('canvas');
        const draw = jest.fn();
        jest.spyOn(canvas, 'getContext').mockReturnValue(
            mode === 'canvas' ? null : invalid<CanvasRenderingContext2D>({ drawImage: draw }),
        );
        jest.spyOn(canvas, 'toDataURL').mockReturnValue(
            mode === 'encoding' ? 'data:image/png;base64,AA==' : 'data:image/jpeg;base64,/9g=',
        );
        jest.spyOn(video, 'load').mockImplementation(() => undefined);
        const create = document.createElement.bind(document);
        jest.spyOn(document, 'createElement').mockImplementation(
            invalid<typeof document.createElement>((name: string) => {
                if (name === 'video') return video;
                if (name === 'canvas') return canvas;
                return create(name);
            }),
        );
        Object.defineProperties(video, {
            videoWidth: { value: mode === 'dimensions' ? 0 : 640 },
            videoHeight: { value: 480 },
            duration: { value: mode === 'duration' ? NaN : 1 },
            src: {
                set: () => {
                    queueMicrotask(() => video.dispatchEvent(new Event(mode === 'error' ? 'error' : 'loadeddata')));
                },
            },
            currentTime: {
                get: () => 0,
                set: () => {
                    queueMicrotask(() => video.dispatchEvent(new Event('seeked')));
                },
            },
        });
        jest.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture');
        const revoke = jest.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const result = extractBrowserVideoFrames(url, 1000, [0.5]);
        if (mode === 'duration') await expect(result).resolves.toEqual(['data:image/jpeg;base64,/9g=']);
        else
            await expect(result).rejects.toThrow(
                {
                    error: 'decoding failed',
                    dimensions: 'dimensions are invalid',
                    canvas: 'canvas is unavailable',
                    encoding: 'encoding failed',
                }[mode],
            );
        expect(revoke).toHaveBeenCalledWith('blob:fixture');
    },
);

test.each(['abort', 'timeout'] as const)('cleans up when loading ends by %s', async (mode) => {
    jest.useFakeTimers();
    try {
        jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1])));
        const video = document.createElement('video');
        jest.spyOn(video, 'load').mockImplementation(() => undefined);
        let loading = (): void => undefined;
        const loaded = new Promise<void>((resolve) => {
            loading = resolve;
        });
        Object.defineProperty(video, 'src', {
            set: () => {
                loading();
            },
        });
        const create = document.createElement.bind(document);
        jest.spyOn(document, 'createElement').mockImplementation(
            invalid<typeof document.createElement>((name: string) => (name === 'video' ? video : create(name))),
        );
        jest.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture');
        const revoke = jest.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const controller = new AbortController();
        const result = extractBrowserVideoFrames(url, 1000, [0.5], controller.signal);
        const rejected = expect(result).rejects.toThrow(mode === 'abort' ? 'cancelled' : 'timed out');
        await loaded;
        if (mode === 'abort') controller.abort();
        else jest.advanceTimersByTime(30_000);
        await rejected;
        expect(revoke).toHaveBeenCalledWith('blob:fixture');
    } finally {
        jest.useRealTimers();
    }
});

test('cancels the reader if the signal aborts as the download arrives', async () => {
    const controller = new AbortController();
    const cancel = jest.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        controller.abort();
        return new Response(body);
    });
    await expect(extractBrowserVideoFrames(url, 1000, [0.5], controller.signal)).rejects.toThrow('cancelled');
    expect(cancel).toHaveBeenCalled();
});

test('observes cancellation while media listeners are installed', async () => {
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new Uint8Array([1])));
    const controller = new AbortController();
    const video = document.createElement('video');
    const add = video.addEventListener.bind(video);
    jest.spyOn(video, 'addEventListener').mockImplementation(
        invalid<typeof video.addEventListener>(
            (type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions) => {
                add(type, listener, options);
                if (type === 'loadeddata') controller.abort();
            },
        ),
    );
    jest.spyOn(video, 'load').mockImplementation(() => undefined);
    const create = document.createElement.bind(document);
    jest.spyOn(document, 'createElement').mockImplementation(
        invalid<typeof document.createElement>((name: string) => (name === 'video' ? video : create(name))),
    );
    jest.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture');
    const revoke = jest.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    await expect(extractBrowserVideoFrames(url, 1000, [0.5], controller.signal)).rejects.toThrow('cancelled');
    expect(revoke).toHaveBeenCalledWith('blob:fixture');
});

test('releases a video reader when cancellation rejects', async () => {
    const controller = new AbortController();
    let finishRead = (): void => {};
    const read = jest.fn(
        () =>
            new Promise<{ done: boolean }>((resolve) => {
                finishRead = () => resolve({ done: true });
            }),
    );
    const cancel = jest.fn(() => {
        finishRead();
        return Promise.reject(new Error('cancel failed'));
    });
    const releaseLock = jest.fn();
    const reader = { read, cancel, releaseLock };
    jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        invalid<Response>({ status: 200, body: { getReader: () => reader } }),
    );
    const result = extractBrowserVideoFrames(url, 1000, [0.5], controller.signal);
    const rejected = expect(result).rejects.toThrow('cancelled');
    await Promise.resolve();
    controller.abort();
    await rejected;
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(releaseLock).toHaveBeenCalled();
});
