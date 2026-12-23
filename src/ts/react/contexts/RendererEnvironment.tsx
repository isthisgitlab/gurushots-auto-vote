import { createContext, useContext } from 'react';
import type { ComponentChildren } from 'preact';

/** Elements owned by an embedded renderer. The portal must be inside the surface. */
export interface RendererEnvironment {
    surface: HTMLElement;
    portal: HTMLElement;
    scroll: HTMLElement;
    isAccountReady?: () => boolean;
    confirmStart?: () => Promise<boolean>;
    onCadenceDelay?: () => Promise<void>;
}

export const RendererEnvironmentContext = createContext<RendererEnvironment | null>(null);

export function RendererEnvironmentProvider({
    environment,
    children,
}: {
    environment?: RendererEnvironment;
    children?: ComponentChildren;
}) {
    return (
        <RendererEnvironmentContext.Provider value={environment ?? null}>
            {children}
        </RendererEnvironmentContext.Provider>
    );
}

export const useRendererEnvironment = () => useContext(RendererEnvironmentContext);

export function findRendererElement(environment: RendererEnvironment | null, id: string): HTMLElement | null {
    if (!environment) return document.getElementById(id);
    return (
        Array.from(environment.surface.querySelectorAll<HTMLElement>('[id]')).find((element) => element.id === id) ??
        null
    );
}

export function rendererActiveElement(environment: RendererEnvironment | null): Element | null {
    const root = environment?.surface.getRootNode();
    return root instanceof ShadowRoot ? root.activeElement : document.activeElement;
}
