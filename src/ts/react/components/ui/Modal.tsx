import { useRendererEnvironment, rendererActiveElement } from '@/contexts/RendererEnvironment';
import type { RendererEnvironment } from '@/contexts/RendererEnvironment';
import { useLayoutEffect, useCallback, useRef, useId, createPortal } from 'react';
import { rendererTranslator } from '../../../core/translations/renderer';
import { StrokeIcon, ICON_PATHS } from './StrokeIcon';
import type { ComponentChildren } from 'preact';

// The 5em gutter, measured inside the system bars (safe-area insets), so a tall modal stays
// clear of the Android status and navigation bars. The insets are non-zero only when Capacitor
// passes them through to env() (its default insetsHandling, WebView 140+); on older WebViews
// Capacitor pads the native view and 100vh already excludes the bars.
export const TALL_MODAL_BOX_HEIGHT = 'h-[calc(100vh-5em-env(safe-area-inset-top)-env(safe-area-inset-bottom))]';

// The elements Tab can land on inside the dialog.
const FOCUSABLE_SELECTOR =
    'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

// The open modals, outermost first. A modal can open from inside another (the
// photo chooser from a settings modal); only the topmost one answers Escape and
// Tab, and the page scroll lock outlives all but the last to close.
const modalStacks = new Map<HTMLElement, { entries: object[]; overflow: string }>();

const isTopmost = (scroll: HTMLElement, entry: object): boolean => {
    const entries = modalStacks.get(scroll)?.entries;
    return entries?.at(-1) === entry;
};

function useModalStack(isOpen: boolean, entry: object, scroll: HTMLElement) {
    useLayoutEffect(() => {
        if (!isOpen) return undefined;
        let stack = modalStacks.get(scroll);
        if (!stack) {
            stack = { entries: [], overflow: scroll.style.overflow };
            modalStacks.set(scroll, stack);
        }
        stack.entries.push(entry);
        scroll.style.overflow = 'hidden';
        return () => {
            stack.entries = stack.entries.filter((item) => item !== entry);
            if (stack.entries.length === 0) {
                scroll.style.overflow = stack.overflow;
                modalStacks.delete(scroll);
            }
        };
    }, [isOpen, entry, scroll]);
}

// Close-button label, read from the page translator rather than the
// useTranslation hook so this generic UI primitive stays usable outside a
// TranslationProvider.
const closeLabel = () => rendererTranslator.t('common.closeModal');

/**
 * Props of Modal. `onClose` is optional: without it Escape, the backdrop and
 * the close button do nothing (a modal that must not be dismissed).
 */
export interface ModalProps {
    isOpen: boolean;
    onClose?: () => void;
    title?: ComponentChildren;
    children?: ComponentChildren;
    size?: 'sm' | 'md' | 'lg' | 'xl' | '2xl';
    className?: string;
    showCloseButton?: boolean;
}

/**
 * DaisyUI modal with accessibility features: role=dialog / aria-modal, Escape
 * to close, a focus trap that keeps Tab / Shift+Tab cycling within the dialog,
 * and focus restoration to the triggering element when the modal closes. It is
 * portalled to the document body, so it stacks and sizes the same wherever it opens.
 */
export function Modal({
    isOpen,
    onClose,
    title,
    children,
    size = 'md',
    className = '',
    showCloseButton = true,
}: ModalProps) {
    const environment: RendererEnvironment | null = useRendererEnvironment();
    const scroll = environment?.scroll ?? document.body;
    const eventTarget = environment?.surface ?? document;
    // DaisyUI's .modal-box is `width: 91.666667%` capped by its max-width, so a
    // larger cap here fills more of a desktop window without hurting phones —
    // the percentage keeps the gutter on narrow viewports either way.
    const sizeClass =
        {
            sm: 'max-w-sm',
            md: 'max-w-lg',
            lg: 'max-w-2xl',
            xl: 'max-w-4xl',
            '2xl': 'max-w-6xl',
        }[size] || 'max-w-lg';

    // Per-instance id so aria-labelledby is unique even when two titled modals
    // are mounted at once (a hardcoded id would make a screen reader announce
    // the wrong dialog title).
    const titleId = useId();
    const modalBoxRef = useRef<HTMLDivElement | null>(null);
    // Read at Escape time, so a parent passing a new onClose each render does not
    // re-run the open effect (which would pull focus back to the first control).
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;
    // The element focused before the modal opened, restored on close.
    const previouslyFocusedRef = useRef<(Element & Partial<HTMLOrSVGElement>) | null>(null);

    // Only called while the dialog is mounted and open (the open effect and the
    // keydown listener it owns), so the box ref is always attached here.
    const getFocusable = useCallback(
        () => Array.from((modalBoxRef.current as HTMLDivElement).querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)),
        [],
    );

    const handleKeyDown = useCallback(
        (e: Event) => {
            if (!(e instanceof KeyboardEvent)) return;
            if (!isTopmost(scroll, modalBoxRef)) return;
            if (e.key === 'Escape') {
                onCloseRef.current?.();
                return;
            }
            if (e.key !== 'Tab') return;

            // Focus trap: keep Tab cycling within the dialog. With nothing
            // focusable, pin focus on the box itself.
            const focusable = getFocusable();
            const box = modalBoxRef.current;
            if (focusable.length === 0) {
                e.preventDefault();
                box?.focus();
                return;
            }
            const first = focusable[0];
            const last = focusable[focusable.length - 1];
            const active = rendererActiveElement(environment);
            const inside = box?.contains(active);
            if (e.shiftKey && (active === first || !inside)) {
                e.preventDefault();
                last.focus();
            } else if (!e.shiftKey && (active === last || !inside)) {
                e.preventDefault();
                first.focus();
            }
        },
        [getFocusable, scroll, environment],
    );

    useLayoutEffect(() => {
        if (!isOpen) return undefined;

        // Remember the trigger so focus can return to it on close.
        previouslyFocusedRef.current = rendererActiveElement(environment);
        eventTarget.addEventListener('keydown', handleKeyDown);
        // Move focus into the dialog (first focusable element, else the box).
        const focusable = getFocusable();
        (focusable[0] || modalBoxRef.current)?.focus();

        return () => {
            eventTarget.removeEventListener('keydown', handleKeyDown);
            const prev = previouslyFocusedRef.current;
            if (prev && typeof prev.focus === 'function') prev.focus();
        };
    }, [isOpen, handleKeyDown, getFocusable, eventTarget, environment]);

    useModalStack(isOpen, modalBoxRef, scroll);

    if (!isOpen) {
        return null;
    }

    // Rendered into the body: DaisyUI's open .modal-box carries translate/scale, which
    // makes it the containing block of any position:fixed descendant, so a modal
    // opened from inside another would be sized and clipped by the outer box.
    return createPortal(
        <div
            className="modal modal-open z-50 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
            role="dialog"
            aria-modal="true"
            aria-labelledby={title ? titleId : undefined}
        >
            {/* Backdrop: fixed to the viewport so it also dims and catches taps in the
                overlay's safe-area padding. */}
            <div className="modal-backdrop fixed inset-0 bg-black/50" onClick={onClose} aria-hidden="true" />

            {/* Modal box */}
            <div
                ref={modalBoxRef}
                tabIndex={-1}
                className={`modal-box max-h-[calc(100vh-env(safe-area-inset-top)-env(safe-area-inset-bottom))] ${sizeClass} ${className}`}
            >
                {/* Header with title and close button */}
                {(title || showCloseButton) && (
                    <div className="flex items-center justify-between mb-4">
                        {title && (
                            <h3 id={titleId} className="text-lg font-bold">
                                {title}
                            </h3>
                        )}
                        {showCloseButton && (
                            <button
                                className="btn btn-sm btn-square btn-outline max-sm:min-h-10 max-sm:min-w-10"
                                onClick={onClose}
                                aria-label={closeLabel()}
                            >
                                <StrokeIcon className="w-4 h-4" d={ICON_PATHS.close} />
                            </button>
                        )}
                    </div>
                )}

                {/* Content */}
                {children}
            </div>
        </div>,
        environment?.portal ?? document.body,
    );
}

/**
 * Modal action buttons container
 */
export function ModalActions({ children, className = '' }: { children?: ComponentChildren; className?: string }) {
    return <div className={`modal-action flex-wrap ${className}`}>{children}</div>;
}
