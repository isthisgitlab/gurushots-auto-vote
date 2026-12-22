const mount = jest.fn();
jest.mock('../../src/ts/shells/remote/bookmarkletControl', () => ({ mountBookmarkletControl: mount }));

const flush = async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
};

afterEach(() => {
    jest.resetModules();
    mount.mockClear();
    delete (globalThis as { __capacitorBootstrap?: boolean }).__capacitorBootstrap;
});

test('mounts in an isolated top-level window', async () => {
    Object.defineProperty(window, 'opener', { configurable: true, value: null });
    jest.isolateModules(() => {
        require('../../src/ts/shells/remote/bookmarklet');
    });
    await flush();
    expect(mount).toHaveBeenCalledTimes(1);
});

test('does not load the controller when a window has an opener', async () => {
    Object.defineProperty(window, 'opener', { configurable: true, value: {} });
    jest.isolateModules(() => {
        require('../../src/ts/shells/remote/bookmarklet');
    });
    await flush();
    expect(mount).not.toHaveBeenCalled();
    Object.defineProperty(window, 'opener', { configurable: true, value: null });
});

test('does not load the controller in a frame', async () => {
    const original = Object.getOwnPropertyDescriptor(window, 'top');
    Object.defineProperty(window, 'top', { configurable: true, value: {} });
    try {
        jest.isolateModules(() => {
            require('../../src/ts/shells/remote/bookmarklet');
        });
        await flush();
        expect(mount).not.toHaveBeenCalled();
    } finally {
        if (original) Object.defineProperty(window, 'top', original);
        else Reflect.deleteProperty(window, 'top');
    }
});
