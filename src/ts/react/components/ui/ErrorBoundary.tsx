import { RendererEnvironmentContext } from '@/contexts/RendererEnvironment';
import type { RendererEnvironment } from '@/contexts/RendererEnvironment';
import { Component } from 'react';
import { rendererTranslator } from '../../../core/translations/renderer';
import * as ipc from '@/api/ipc';
import type { ComponentChildren, ErrorInfo } from 'preact';

/**
 * Translate through the page translator rather than the useTranslation hook:
 * ErrorBoundary is a class (no hooks) and, more importantly, an error boundary
 * must not depend on React context that may itself be part of what broke.
 */
const tr = rendererTranslator.t;

export type ErrorBoundaryProps = { children?: ComponentChildren };
export type ErrorBoundaryState = { error: Partial<Error> | null };

/**
 * Catches render/lifecycle errors from descendants and shows a recovery UI
 * instead of letting the React root unmount (which leaves a blank page).
 *
 * Must be a class component — error boundaries have no hook equivalent.
 *
 * `error` is whatever a descendant threw — usually an Error, read only for
 * its `message`/`stack`.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    static override contextType = RendererEnvironmentContext;
    declare context: RendererEnvironment | null;
    loggedErrorKey: string | null;

    constructor(props: ErrorBoundaryProps) {
        super(props);
        this.state = { error: null };
        // Dedupe key for componentDidCatch. If the user clicks Dismiss on a
        // persistent crash the child re-throws on the next render with a
        // fresh Error instance (so reference equality fails). Stack and
        // componentStack also vary between re-catches because Preact embeds
        // render-cycle bookkeeping in them, so we dedupe on the bare
        // message — stable across re-throws from the same site. Trade-off:
        // two genuinely-different errors that happen to share a message
        // (e.g. two unrelated "Cannot read properties of undefined" throws)
        // collapse into one log entry. Acceptable vs. the original flood.
        this.loggedErrorKey = null;
        this.handleDismiss = this.handleDismiss.bind(this);
        this.handleReload = this.handleReload.bind(this);
    }

    static override getDerivedStateFromError(error: Partial<Error>) {
        return { error };
    }

    override componentDidCatch(error: Partial<Error> | null | undefined, info: ErrorInfo | undefined) {
        const detail = error?.stack || error?.message || String(error);
        const componentStack = info?.componentStack || '';
        const dedupeKey = error?.message || String(error);
        if (this.loggedErrorKey === dedupeKey) return;
        this.loggedErrorKey = dedupeKey;
        // Fire-and-forget: the helper swallows a missing sink and a rejection,
        // so a logging failure during error handling can't surface as an
        // unhandled promise rejection on top of the original crash.
        void ipc.logRendererError(`React error boundary caught: ${detail}\nComponent stack:${componentStack}`);
    }

    handleDismiss() {
        // Intentionally do NOT reset loggedErrorKey. Dismiss often re-
        // triggers the same throw immediately (persistent crash); re-
        // logging on every dismiss click is exactly what this guards
        // against. The first log captured everything needed to
        // diagnose; later recurrences of the same signature are noise.
        this.setState({ error: null });
    }

    handleReload() {
        window.location.reload();
    }

    render() {
        const { error } = this.state;
        if (!error) return this.props.children;

        // The error's own text is for the log (componentDidCatch), not for the user: it is English, technical and
        // can carry paths or response data. The user gets what happened and what to do next.
        return (
            <div role="alert" className="alert alert-error shadow-lg my-4">
                <div className="flex-1">
                    <h3 className="font-bold">{tr('errors.boundaryTitle')}</h3>
                    <p className="text-sm">{tr('errors.boundaryBody')}</p>
                </div>
                <div className="flex gap-2 shrink-0">
                    <button
                        type="button"
                        className="btn btn-outline btn-sm max-sm:min-h-10"
                        onClick={this.handleDismiss}
                    >
                        {tr('errors.dismiss')}
                    </button>
                    {!this.context && (
                        <button
                            type="button"
                            className="btn btn-sm btn-neutral max-sm:min-h-10"
                            onClick={this.handleReload}
                        >
                            {tr('errors.reload')}
                        </button>
                    )}
                </div>
            </div>
        );
    }
}
