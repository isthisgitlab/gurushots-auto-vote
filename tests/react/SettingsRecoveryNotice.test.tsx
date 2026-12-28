/**
 * The settings-recovery notice: a damaged settings file moved aside, a file that cannot be read, or a settings.json that could not be imported.
 * Each reads as what happened / why (with the file's path) / what next, and can be dismissed for the session.
 */

import { act, fireEvent, render, screen, waitFor, within } from './helpers/test-utils';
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
        ['settings-import-failed', 'Import'],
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
        ['settings-import-failed', 'Import', 'gurushots-settings'],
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

        answer({ code: 'settings-import-failed', path: '/data/settings.json', blocking: true });
        act(() => fireSettingsChanged());

        expect((await screen.findByRole('alert')).textContent).toContain('notice.recoveryImportWhat');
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
    ])('%s shows nothing', async (_name, result) => {
        jest.mocked(window.api.getSettingsRecovery).mockResolvedValue(invalid(result));
        const { container } = render(<SettingsRecoveryNotice />);
        await waitFor(() => expect(window.api.getSettingsRecovery).toHaveBeenCalledTimes(1));
        expect(container.textContent).toBe('');
    });
});

describe('SettingsRecoveryNotice for a failed import', () => {
    afterEach(() => {
        mockTranslator.t.mockImplementation(defaultTranslate);
        resetPlatformKind();
    });

    test('a failed import that blocks saving says what to do next and offers only Dismiss', async () => {
        answer({ code: 'settings-import-failed', path: '/data/settings.json', blocking: true });
        render(<SettingsRecoveryNotice />);

        const alert = await screen.findByRole('alert');
        expect(alert.textContent).toContain('notice.recoveryImportNext');
        expect(
            within(alert)
                .getAllByRole('button')
                .map((b) => b.textContent),
        ).toEqual(['errors.dismiss']);
    });

    test('the container is a named region only while it has something in it', async () => {
        answer(null);
        const empty = render(<SettingsRecoveryNotice />);
        await waitFor(() => expect(window.api.getSettingsRecovery).toHaveBeenCalledTimes(1));
        // Nothing to say: no landmark for a screen reader to stop at.
        expect(screen.queryByRole('region')).toBeNull();
        empty.unmount();

        answer({ code: 'settings-import-failed', path: '/x', blocking: true });
        render(<SettingsRecoveryNotice />);
        await screen.findByRole('alert');
        expect(screen.getByRole('region', { name: 'notice.recoveryRegion' })).toBeTruthy();

        fireEvent.click(screen.getByRole('button', { name: 'errors.dismiss' }));
        expect(screen.queryByRole('region')).toBeNull();
    });

    describe('an import that cannot pass (the defaults were stored in its place)', () => {
        test('names the reason, says saving works, and offers no action', async () => {
            answer({ code: 'settings-import-failed', path: '/data/settings.json', blocking: false, detail: 'corrupt' });
            render(<SettingsRecoveryNotice />);

            const alert = await screen.findByRole('alert');
            expect(alert.textContent).toContain('notice.recoveryImportSettledWhat');
            expect(alert.textContent).toContain('notice.recoveryImportWhyCorrupt');
            expect(alert.textContent).toContain('notice.recoveryImportSettledNext');
            expect(
                within(alert)
                    .getAllByRole('button')
                    .map((b) => b.textContent),
            ).toEqual(['errors.dismiss']);
        });

        test('the settled advice says where the files are: it carries the path settings.json sits at', async () => {
            mockTranslator.t.mockImplementation((text, vars) =>
                fillTemplate(
                    text === 'notice.recoveryImportSettledNext'
                        ? 'delete config.json in the folder of settings.json ({path})'
                        : text,
                    vars,
                ),
            );
            answer({ code: 'settings-import-failed', path: '/data/settings.json', blocking: false, detail: 'corrupt' });
            render(<SettingsRecoveryNotice />);

            expect((await screen.findByRole('alert')).textContent).toContain(
                'delete config.json in the folder of settings.json (/data/settings.json)',
            );
        });

        test('a conversion that cannot be done is named as the reason', async () => {
            answer({
                code: 'settings-import-failed',
                path: '/data/settings.json',
                blocking: false,
                detail: 'migration-failed',
            });
            render(<SettingsRecoveryNotice />);

            expect((await screen.findByRole('alert')).textContent).toContain('notice.recoveryImportWhyMigration');
        });

        test('on Android it names no file', async () => {
            markPlatformKind('capacitor');
            answer({ code: 'settings-import-failed', path: 'gurushots-settings', blocking: false, detail: 'corrupt' });
            render(<SettingsRecoveryNotice />);

            const alert = await screen.findByRole('alert');
            expect(alert.textContent).toContain('notice.recoveryImportSettledWhatAndroid');
            expect(alert.textContent).toContain('notice.recoveryImportWhyCorrupt');
            expect(alert.textContent).toContain('notice.recoveryImportSettledNextAndroid');
            expect(alert.textContent).not.toContain('gurushots-settings');
        });
    });
});
