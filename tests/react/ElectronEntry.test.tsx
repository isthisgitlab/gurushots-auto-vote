const mockMountApp = jest.fn();
jest.mock('../../src/ts/react/pages/App', () => ({ mountApp: mockMountApp }));

afterEach(() => {
    document.body.innerHTML = '';
    jest.clearAllMocks();
});

test.each([true, false])('mounts the Electron app only when the root exists: %s', (hasRoot) => {
    document.body.innerHTML = hasRoot ? '<div id="root"></div>' : '';
    jest.isolateModules(() => {
        require('../../src/ts/shells/electron/page');
    });
    if (hasRoot) expect(mockMountApp).toHaveBeenCalledWith(document.getElementById('root'));
    else expect(mockMountApp).not.toHaveBeenCalled();
});
