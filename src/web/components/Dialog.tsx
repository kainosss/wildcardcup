import { useEffect, useRef, useState, type ReactNode } from 'react';

/** Accessible confirmation dialog for consequential actions. */
export function ConfirmDialog(props: {
  title: string;
  children?: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  /** When set, the organiser must type this exact text to enable the confirm button. */
  typeToConfirm?: string;
  error?: string | null;
  onConfirm: (typed?: string) => void;
  onCancel: () => void;
}) {
  const [typed, setTyped] = useState('');
  const ref = useRef<HTMLDivElement>(null);
  // Latest props for the key handler, so focus is set once on open rather than on every render.
  const latest = useRef(props);
  latest.current = props;
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('input, button')?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !latest.current.busy && latest.current.onCancel();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const blocked = props.typeToConfirm !== undefined && typed.trim() !== props.typeToConfirm;
  return (
    <div className="dialog-backdrop" onClick={(e) => e.target === e.currentTarget && !props.busy && props.onCancel()}>
      <div className="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" ref={ref}>
        <h2 id="dlg-title">{props.title}</h2>
        {props.children}
        {props.typeToConfirm !== undefined && (
          <div className="field">
            <label htmlFor="dlg-type">Type “{props.typeToConfirm}” to confirm</label>
            <input id="dlg-type" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
          </div>
        )}
        {props.error && (
          <p className="field-error" role="alert">
            {props.error}
          </p>
        )}
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn quiet grow" onClick={props.onCancel} disabled={props.busy}>
            Cancel
          </button>
          <button className={`btn grow ${props.danger ? 'danger solid' : 'primary'}`} onClick={() => props.onConfirm(props.typeToConfirm !== undefined ? typed.trim() : undefined)} disabled={props.busy || blocked}>
            {props.busy ? 'Working…' : props.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
