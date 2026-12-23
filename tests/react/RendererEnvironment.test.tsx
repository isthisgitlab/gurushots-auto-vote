import { fireEvent, render, waitFor } from '@testing-library/preact';
import { useState } from 'react';
import {
    findRendererElement,
    rendererActiveElement,
    RendererEnvironmentProvider,
} from '@/contexts/RendererEnvironment';
import { TranslationProvider } from '@/contexts/TranslationContext';
import { useDocumentTheme } from '@/hooks/useDocumentTheme';
import { Modal } from '@/components/ui/Modal';
import { mockApi } from './helpers/setup';
import { invalid } from '../helpers/invalid';

function Panel() {
    const [open, setOpen] = useState(false);
    useDocumentTheme('dark', 1);
    return (
        <>
            <button onClick={() => setOpen(true)}>open</button>
            <Modal isOpen={open} onClose={() => setOpen(false)} title="Panel">
                <button>inside</button>
            </Modal>
        </>
    );
}

test('isolates theme, language, modal focus and scroll inside a shadow panel', async () => {
    window.api = invalid(mockApi);
    mockApi.getSetting.mockResolvedValue('lv');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: 'open' });
    const surface = document.createElement('div');
    const scroll = document.createElement('div');
    const container = document.createElement('div');
    const portal = document.createElement('div');
    scroll.appendChild(container);
    surface.append(scroll, portal);
    shadow.appendChild(surface);
    const theme = document.documentElement.getAttribute('data-theme');
    const language = document.documentElement.lang;
    document.body.style.overflow = 'clip';
    scroll.style.overflow = 'auto';
    const view = render(
        <RendererEnvironmentProvider environment={{ surface, scroll, portal }}>
            <TranslationProvider>
                <Panel />
            </TranslationProvider>
        </RendererEnvironmentProvider>,
        { container },
    );
    await waitFor(() => expect(surface.lang).toBe('lv'));
    expect(surface.getAttribute('data-theme')).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe(theme);
    expect(document.documentElement.lang).toBe(language);
    const trigger = container.querySelector('button')!;
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = portal.querySelector('[role="dialog"]')!;
    const close = dialog.querySelector('button')!;
    const inside = Array.from(dialog.querySelectorAll('button'))[1];
    expect(shadow.activeElement).toBe(close);
    expect(scroll.style.overflow).toBe('hidden');
    expect(document.body.style.overflow).toBe('clip');
    inside.focus();
    fireEvent.keyDown(inside, { key: 'Tab' });
    expect(shadow.activeElement).toBe(close);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(portal.querySelector('[role="dialog"]')).not.toBeNull();
    fireEvent.keyDown(close, { key: 'Escape' });
    expect(portal.querySelector('[role="dialog"]')).toBeNull();
    expect(shadow.activeElement).toBe(trigger);
    expect(scroll.style.overflow).toBe('auto');
    fireEvent.click(trigger);
    view.unmount();
    expect(scroll.style.overflow).toBe('auto');
    expect(portal.childElementCount).toBe(0);
    expect(document.body.style.overflow).toBe('clip');
    document.body.style.overflow = '';
    host.remove();
    mockApi.getSetting.mockResolvedValue(null);
});

test('an embedded error does not offer a host-page reload', () => {
    const { ErrorBoundary } =
        require('@/components/ui/ErrorBoundary') as typeof import('@/components/ui/ErrorBoundary');
    const host = document.createElement('div');
    const surface = document.createElement('div');
    const portal = document.createElement('div');
    surface.append(host, portal);
    document.body.appendChild(surface);
    const Boom = () => {
        throw new Error('test');
    };
    const view = render(
        <RendererEnvironmentProvider environment={{ surface, scroll: surface, portal }}>
            <ErrorBoundary>
                <Boom />
            </ErrorBoundary>
        </RendererEnvironmentProvider>,
        { container: host },
    );
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.textContent).not.toContain('errors.reload');
    view.unmount();
    surface.remove();
});

test('embedded focus and ID lookup stay inside the bookmarklet surface', () => {
    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    const surface = document.createElement('div');
    const portal = document.createElement('div');
    const button = document.createElement('button');
    const outside = document.createElement('button');
    button.id = outside.id = 'shared-fixture-id';
    surface.append(button, portal);
    shadow.append(surface);
    document.body.append(outside, host);
    const environment = { surface, portal, scroll: surface };
    try {
        expect(findRendererElement(environment, button.id)).toBe(button);
        expect(findRendererElement(environment, 'absent')).toBeNull();
        expect(findRendererElement(null, outside.id)).toBe(outside);
        button.focus();
        expect(rendererActiveElement(environment)).toBe(button);
        expect(rendererActiveElement(null)).toBe(host);
        outside.focus();
        expect(rendererActiveElement(environment)).toBeNull();
    } finally {
        outside.remove();
        host.remove();
    }
});
