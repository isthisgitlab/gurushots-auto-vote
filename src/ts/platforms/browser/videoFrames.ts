import {
    validateVideoFrameRequest,
    validateVideoMediaUrl,
    videoFrameTimestampMs,
} from '../../core/platform/videoMedia';

const MAX_VIDEO_BYTES = 64 * 1024 * 1024;
const MAX_FRAME_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

const waitForMedia = (video: HTMLVideoElement, event: string, signal?: AbortSignal): Promise<void> =>
    new Promise((resolve, reject) => {
        const finish = (error?: Error): void => {
            clearTimeout(timer);
            video.removeEventListener(event, onReady);
            video.removeEventListener('error', onError);
            signal?.removeEventListener('abort', onAbort);
            if (error) reject(error);
            else resolve();
        };
        const onReady = (): void => finish();
        const onError = (): void => finish(new Error('Video decoding failed'));
        const onAbort = (): void => finish(new Error('Video extraction was cancelled'));
        const timer = setTimeout(() => finish(new Error('Video decoding timed out')), TIMEOUT_MS);
        video.addEventListener(event, onReady, { once: true });
        video.addEventListener('error', onError, { once: true });
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
    });

const extractBrowserVideoFrames = async (
    rawUrl: string,
    durationMs: number,
    positions: readonly number[],
    signal?: AbortSignal,
): Promise<string[]> => {
    const url = validateVideoMediaUrl(rawUrl);
    validateVideoFrameRequest(durationMs, positions);
    if (signal?.aborted) throw new Error('Video extraction was cancelled');
    const response = await fetch(url.toString(), { credentials: 'omit', redirect: 'error', signal });
    if (response.status !== 200 || !response.body) throw new Error('Video download failed');
    const reader = response.body.getReader();
    const onAbort = (): void => {
        reader.cancel().catch(() => undefined);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (signal?.aborted) throw new Error('Video extraction was cancelled');
            if (done) break;
            size += value.byteLength;
            if (size > MAX_VIDEO_BYTES) throw new Error('Video download is too large');
            chunks.push(new Uint8Array(value));
        }
    } finally {
        signal?.removeEventListener('abort', onAbort);
        reader.cancel().catch(() => undefined);
        reader.releaseLock();
    }
    const video = document.createElement('video');
    const objectUrl = URL.createObjectURL(new Blob(chunks));
    try {
        video.preload = 'auto';
        const loaded = waitForMedia(video, 'loadeddata', signal);
        video.src = objectUrl;
        await loaded;
        if (!video.videoWidth || !video.videoHeight) throw new Error('Video dimensions are invalid');
        const scale = Math.min(1, 1280 / video.videoWidth, 720 / video.videoHeight);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(video.videoWidth * scale));
        canvas.height = Math.max(1, Math.floor(video.videoHeight * scale));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Video frame canvas is unavailable');
        const actualDurationMs = Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1000 : null;
        const frames: string[] = [];
        for (const position of positions) {
            if (signal?.aborted) throw new Error('Video extraction was cancelled');
            const timestamp = videoFrameTimestampMs(durationMs, actualDurationMs, position) / 1000;
            if (video.currentTime !== timestamp) {
                const seeked = waitForMedia(video, 'seeked', signal);
                video.currentTime = timestamp;
                await seeked;
            }
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            if (signal?.aborted) throw new Error('Video extraction was cancelled');
            const frame = canvas.toDataURL('image/jpeg');
            if (signal?.aborted) throw new Error('Video extraction was cancelled');
            if (!frame.startsWith('data:image/jpeg;base64,')) throw new Error('Video frame encoding failed');
            const bytes = atob(frame.slice('data:image/jpeg;base64,'.length));
            if (bytes.length > MAX_FRAME_BYTES) throw new Error('Video frame JPEG is too large');
            frames.push(frame);
        }
        if (signal?.aborted) throw new Error('Video extraction was cancelled');
        return frames;
    } finally {
        try {
            video.removeAttribute('src');
            video.load();
        } finally {
            URL.revokeObjectURL(objectUrl);
        }
    }
};

export { extractBrowserVideoFrames };
