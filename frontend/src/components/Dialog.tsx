import { useEffect, useId, useRef, type ReactNode } from 'react';

const FOCUSABLE = [
    'a[href]', 'button:not([disabled])', 'input:not([disabled])', 'select:not([disabled])',
    'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])',
].join(',');

interface DialogProps {
    title: string;
    onClose: () => void;
    children: ReactNode;
    widthClassName?: string;
}

/**
 * Modal dialog with the behaviour keyboard and screen-reader users expect
 * (WCAG 2.1.2, 2.4.3, 4.1.2): announced as a labelled modal dialog, focus
 * moves into it on open, Tab and Shift+Tab stay inside, Escape closes it, and
 * focus returns to the control that opened it.
 */
export default function Dialog({ title, onClose, children, widthClassName = 'max-w-md' }: DialogProps) {
    const titleId = useId();
    const panelRef = useRef<HTMLDivElement>(null);
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    useEffect(() => {
        const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const panel = panelRef.current;
        const focusables = () => panel
            ? Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => el.offsetParent !== null)
            : [];
        (focusables()[0] ?? panel)?.focus();

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                onCloseRef.current();
                return;
            }
            if (event.key !== 'Tab') return;
            const items = focusables();
            if (items.length === 0) {
                event.preventDefault();
                return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            const active = document.activeElement;
            if (event.shiftKey && (active === first || !panel?.contains(active))) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && (active === last || !panel?.contains(active))) {
                event.preventDefault();
                first.focus();
            }
        };
        document.addEventListener('keydown', onKeyDown);
        return () => {
            document.removeEventListener('keydown', onKeyDown);
            if (opener && document.contains(opener)) opener.focus();
        };
    }, []);

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-gray-900/50 p-4">
            <div ref={panelRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}
                className={`w-full ${widthClassName} max-h-[90vh] overflow-y-auto rounded-xl bg-white p-6 shadow-xl focus:outline-none`}>
                <h2 id={titleId} className="mb-4 text-lg font-bold text-gray-900">{title}</h2>
                {children}
            </div>
        </div>
    );
}
