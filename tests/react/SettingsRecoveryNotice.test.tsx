/**
 * The settings-recovery notice: a damaged settings file moved aside, a file that cannot be read, or a settings.json that could not be imported.
 * Each reads as what happened / why (with the file's path) / what next, and can be dismissed for the session.
 */

import { act, fireEvent, render, screen, waitFor } from './helpers/test-utils';
import { SettingsRecoveryNotice } from '@/components/app/SettingsRecoveryNotice';
import { mockTranslator, defaultTranslate, fillTemplate, fireSettingsChanged } from './helpers/setup';
import { invalid } from '../helpers/invalid';
import { resetPlatformKind } from '../helpers/platformKind';
import { markPlatformKind } from '../../src/ts/core/platform/kind';

const answer = (recovery: unknown) =>
    jest.mocked(window.api.getSettingsRecovery).mockResolvedValue(invalid({ success: true, recovery }));

describe('SettingsRecoveryNotice', () => {
    afterEach(() => {
        mockTranslator.t.mockImplementation(defaultTranslate);
        resetPlatformKind();
    });

    test('shows nothing when the settings are in use', async () => {
        answer(null);
        const { container } = render(<SettingsRecoveryNotice />);
        await waitFor(() => expect(window.api.getSettingsRecovery).toHaveBeenCalledTimes(1));
        expect(container.textContent).toBe('');
    });

    test.each([
        ['settings-corrupt', 'Corrupt'],
        ['settings-unreadable', 'Unreadable'],
    ])('%s says what happened, why with the path, and what next', async (code, key) => {
        mockTranslator.t.mockImplementation((text, vars) =>
            fillTemplate(text === `notice.recovery${key}Why` ? 'Why at {path}' : text, vars),
        );
        answer({ code, path: '/data/config.json.corrupt-1' });
        render(<SettingsRecoveryNotice />);

        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toContain(`notice.recovery${key}What`);
        expect(alert.textContent).toContain('Why at /data/config.json.corrupt-1');
        expect(alert.textContent).toContain(`notice.recovery${key}Next`);
    });

    test.each([
        ['conflict', 'recoveryDroppedWhyConflict', 'recoveryDroppedNext'],
        ['too-large', 'recoveryDroppedWhyTooLarge', 'recoveryDroppedNextTooLarge'],
        ['storage', 'recoveryDroppedWhyStorage', 'recoveryDroppedNext'],
        ['something-else', 'recoveryDroppedWhyUnknown', 'recoveryDroppedNext'],
        [undefined, 'recoveryDroppedWhyUnknown', 'recoveryDroppedNext'],
        ['constructor', 'recoveryDroppedWhyUnknown', 'recoveryDroppedNext'],
    ])('a dropped save with cause %s words its why (%s) and next (%s) by that cause', async (cause, why, next) => {
        answer({ code: 'settings-save-dropped', path: 'gurushots-config', cause });
        render(<SettingsRecoveryNotice />);

        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toContain('notice.recoveryDroppedWhat');
        expect(alert.textContent).toContain(`notice.${why}`);
        expect(alert.textContent).toContain(`notice.${next}`);
        // One why only: the causes are not stacked.
        expect(alert.textContent?.match(/recoveryDroppedWhy/g)).toHaveLength(1);
    });

    test.each([
        ['settings-corrupt', 'Corrupt', 'gurushots-config_corrupt'],
        ['settings-unreadable', 'Unreadable', 'gurushots-config'],
    ])('%s on Android names no file and asks for no step on one', async (code, key, path) => {
        markPlatformKind('capacitor');
        answer({ code, path });
        render(<SettingsRecoveryNotice />);

        const alert = await screen.findByRole('alert');
        // The what of a notice that names a file has its own wording where there is none to name.
        expect(alert.textContent).toContain(
            key === 'Unreadable' ? `notice.recovery${key}What` : `notice.recovery${key}WhatAndroid`,
        );
        expect(alert.textContent).toContain(`notice.recovery${key}WhyAndroid`);
        expect(alert.textContent).toContain(`notice.recovery${key}NextAndroid`);
        expect(alert.textContent).not.toContain(path);
    });

    test('a dropped save words the same on Android as elsewhere', async () => {
        markPlatformKind('capacitor');
        answer({ code: 'settings-save-dropped', path: 'gurushots-config', cause: 'storage' });
        render(<SettingsRecoveryNotice />);

        expect((await screen.findByRole('alert')).textContent).toContain('notice.recoveryDroppedWhyStorage');
    });

    test('Dismiss hides it', async () => {
        answer({ code: 'settings-corrupt', path: '/x' });
        render(<SettingsRecoveryNotice />);
        await screen.findByRole('alert');
        fireEvent.click(screen.getByRole('button', { name: 'errors.dismiss' }));
        expect(screen.queryByRole('alert')).toBeNull();
    });

    test('a save given up after it was first read shows the notice, and one that lands afterwards takes it away', async () => {
        answer(null);
        const { container } = render(<SettingsRecoveryNotice />);
        await waitFor(() => expect(window.api.getSettingsRecovery).toHaveBeenCalledTimes(1));
        expect(container.textContent).toBe('');

        answer({ code: 'settings-save-dropped', path: 'gurushots-settings' });
        act(() => fireSettingsChanged());
        await screen.findByRole('alert');

        answer(null);
        act(() => fireSettingsChanged());
        await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    });

    test('a notice dismissed and then gone shows again when a later save is given up', async () => {
        answer({ code: 'settings-save-dropped', path: 'gurushots-settings' });
        render(<SettingsRecoveryNotice />);
        await screen.findByRole('alert');
        fireEvent.click(screen.getByRole('button', { name: 'errors.dismiss' }));
        expect(screen.queryByRole('alert')).toBeNull();

        answer(null);
        act(() => fireSettingsChanged());
        await waitFor(() => expect(window.api.getSettingsRecovery).toHaveBeenCalledTimes(2));

        answer({ code: 'settings-save-dropped', path: 'gurushots-settings' });
        act(() => fireSettingsChanged());
        await screen.findByRole('alert');
    });

    test('a notice stays dismissed when the same one is read again, and shows again for another save given up with the same cause', async () => {
        const dropped = (serial: number) => ({
            code: 'settings-save-dropped',
            path: 'gurushots-config',
            cause: 'too-large',
            serial,
        });
        answer(dropped(1));
        render(<SettingsRecoveryNotice />);
        await screen.findByRole('alert');
        fireEvent.click(screen.getByRole('button', { name: 'errors.dismiss' }));
        expect(screen.queryByRole('alert')).toBeNull();

        // The same save, read again after another settings change.
        act(() => fireSettingsChanged());
        await waitFor(() => expect(window.api.getSettingsRecovery).toHaveBeenCalledTimes(2));
        expect(screen.queryByRole('alert')).toBeNull();

        // The next change is given up too, for the same cause, with no notice between.
        answer(dropped(2));
        act(() => fireSettingsChanged());
        await screen.findByRole('alert');
    });

    test('a different notice replacing a dismissed one is shown', async () => {
        answer({ code: 'settings-corrupt', path: '/data/config.json.corrupt-1' });
        render(<SettingsRecoveryNotice />);
        await screen.findByRole('alert');
        fireEvent.click(screen.getByRole('button', { name: 'errors.dismiss' }));
        expect(screen.queryByRole('alert')).toBeNull();

        answer({ code: 'settings-unreadable', path: '/data/config.json', blocking: true });
        act(() => fireSettingsChanged());

        expect((await screen.findByRole('alert')).textContent).toContain('notice.recoveryUnreadableWhat');
    });

    test.each([
        ['on a desktop', false, 'notice.recoverySignInKept'],
        ['on Android', true, 'notice.recoverySignInKeptAndroid'],
    ])('the damaged copy %s may still hold the sign-in, and the notice says so', async (_name, native, key) => {
        if (native) markPlatformKind('capacitor');
        answer({ code: 'settings-corrupt', path: '/data/config.json.corrupt-1' });
        render(<SettingsRecoveryNotice />);

        expect((await screen.findByRole('alert')).textContent).toContain(key);
    });

    test.each([
        ['a code this build has no wording for', { success: true, recovery: { code: 'settings-new', path: '/x' } }],
        ['a refused read', { success: false, error: 'x' }],
        ['no answer', undefined],
        // A released desktop can still send this code to the phone page.
        [
            'a released host`s blocking import failure',
            { success: true, recovery: { code: 'settings-import-failed', path: '/x', blocking: true } },
        ],
        [
            'a released host`s settled import failure',
            {
                success: true,
                recovery: { code: 'settings-import-failed', path: '/x', blocking: false, detail: 'corrupt' },
            },
        ],
    ])('%s shows nothing', async (_name, result) => {
        jest.mocked(window.api.getSettingsRecovery).mockResolvedValue(invalid(result));
        const { container } = render(<SettingsRecoveryNotice />);
        await waitFor(() => expect(window.api.getSettingsRecovery).toHaveBeenCalledTimes(1));
        expect(container.textContent).toBe('');
        expect(screen.queryByRole('region')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    test('the container is a named region only while it has something in it', async () => {
        answer(null);
        const empty = render(<SettingsRecoveryNotice />);
        await waitFor(() => expect(window.api.getSettingsRecovery).toHaveBeenCalledTimes(1));
        // Nothing to say: no landmark for a screen reader to stop at.
        expect(screen.queryByRole('region')).toBeNull();
        empty.unmount();

        answer({ code: 'settings-unreadable', path: '/x' });
        render(<SettingsRecoveryNotice />);
        await screen.findByRole('alert');
        expect(screen.getByRole('region', { name: 'notice.recoveryRegion' })).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'errors.dismiss' }));
        expect(screen.queryByRole('region')).toBeNull();
    });
});
