import { createStandaloneControls, type RuntimeController } from '../../src/ts/shells/bookmarklet/run/controls';

test('close stops a live run and waits for settlement', () => {
    let status: ReturnType<RuntimeController['status']> = 'running';
    const controller: RuntimeController = {
        status: () => status,
        start: jest.fn(async () => {}),
        stop: jest.fn(),
        dispose: jest.fn(async () => {}),
        reconcile: jest.fn(async () => true),
        subscribe: () => () => {},
    };
    const controls = createStandaloneControls(controller, () => 'limits');
    expect(controls.requestClose()).toBe(false);
    expect(controller.stop).toHaveBeenCalledTimes(1);
    expect(controller.dispose).not.toHaveBeenCalled();
    status = 'uncertain';
    expect(controls.requestClose()).toBe(true);
    expect(controller.dispose).toHaveBeenCalledTimes(1);
});

test('commands reach the controller', () => {
    const controller: RuntimeController = {
        status: () => 'idle',
        start: jest.fn(async () => {}),
        stop: jest.fn(),
        dispose: jest.fn(async () => {}),
        reconcile: jest.fn(async () => true),
        subscribe: () => () => {},
    };
    const controls = createStandaloneControls(controller, () => 'limits');
    controls.command('start');
    controls.command('stop');
    controls.command('reconcile');
    expect(controller.start).toHaveBeenCalledTimes(1);
    expect(controller.stop).toHaveBeenCalledTimes(1);
    expect(controller.reconcile).toHaveBeenCalledTimes(1);
    expect(controls.limits()).toBe('limits');
});

test('handles rejected controller promises', async () => {
    const controller: RuntimeController = {
        status: () => 'idle',
        start: jest.fn(async () => {
            throw new Error('start');
        }),
        stop: jest.fn(),
        dispose: jest.fn(async () => {
            throw new Error('dispose');
        }),
        reconcile: jest.fn(async () => {
            throw new Error('reconcile');
        }),
        subscribe: () => () => {},
    };
    const controls = createStandaloneControls(controller, () => 'limits');
    controls.command('start');
    controls.command('reconcile');
    expect(controls.requestClose()).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.stop).toHaveBeenCalledTimes(1);
});
