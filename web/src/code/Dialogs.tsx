import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ConfirmRequest, PushPreview } from '../../../shared/git';
import { count } from '../lib/format';

/** A window over the page. It takes focus, closes on Escape, and keeps the Tab key inside it. */
export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = box.current?.querySelector<HTMLElement>('input, textarea, select, button:not([data-close])') ?? box.current;
    first?.focus();
    return () => previous?.focus?.();
  }, []);
  const onKey = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
    }
    if (event.key !== 'Tab' || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex="0"]')];
    if (!items.length) return;
    const [head, tail] = [items[0], items[items.length - 1]];
    if (event.shiftKey && document.activeElement === head) (event.preventDefault(), tail.focus());
    else if (!event.shiftKey && document.activeElement === tail) (event.preventDefault(), head.focus());
  };
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className={wide ? 'dialog dialog--wide' : 'dialog'} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onKeyDown={onKey}>
        <h2 className="dialog-title">{title}</h2>
        {children}
      </div>
    </div>
  );
}

/** What a push would send and start, in words. */
export function PushPreviewView({ preview }: { preview: PushPreview }) {
  const shown = preview.commits.slice(0, 8);
  return (
    <div className="preview">
      <p className="preview-line">
        {count(preview.commits.length, 'commit')} from <span className="measured">{preview.branch}</span> to <span className="measured">{preview.remote ?? 'a remote'}</span>, changing {count(preview.files.length, 'file')}.
      </p>
      {shown.length > 0 && (
        <ul className="preview-commits">
          {shown.map((c) => (
            <li key={c.sha}>
              <span className="measured">{c.short}</span> {c.subject}
            </li>
          ))}
          {preview.commits.length > shown.length && <li className="faint">and {preview.commits.length - shown.length} more</li>}
        </ul>
      )}
      {preview.workflows.length > 0 && (
        <>
          <p className="preview-head">{preview.workflows.length === 1 ? 'This workflow would start' : 'These workflows would start'}</p>
          <ul className="preview-workflows">
            {preview.workflows.map((w) => (
              <li key={w.file}>
                <span className="preview-name">{w.name}</span>
                <span className="tag">{w.certainty === 'will' ? 'Will start' : 'May start'}</span>
                {w.looksLikeDeploy && <span className="tag tag--bad">Looks like a deploy</span>}
                <span className="faint preview-why">{w.file}. {w.why}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {preview.notes.map((n) => (
        <p key={n} className="faint preview-note">
          {n}
        </p>
      ))}
    </div>
  );
}

/** The server asked for a yes. Some actions need the branch name typed as well. */
export function ConfirmDialog({ request, onAnswer }: { request: ConfirmRequest; onAnswer: (answer: { typed?: string } | null) => void }) {
  const [typed, setTyped] = useState('');
  const ready = request.typed === null || typed === request.typed;
  const workflows = request.preview?.workflows.length ?? 0;
  return (
    <Dialog title={request.title} onClose={() => onAnswer(null)} wide={!!request.preview}>
      {request.detail && <p className="dialog-body">{request.detail}</p>}
      {request.preview && <PushPreviewView preview={request.preview} />}
      {request.typed !== null && (
        <div className="field">
          <label htmlFor="confirm-typed">
            Type <strong>{request.typed}</strong> to confirm
          </label>
          <input id="confirm-typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
        </div>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn--quiet" data-close onClick={() => onAnswer(null)}>
          Cancel
        </button>
        <button type="button" className={request.preview && workflows > 0 ? 'btn btn--primary' : 'btn btn--danger'} disabled={!ready} onClick={() => onAnswer(request.typed === null ? {} : { typed })}>
          {request.preview ? (workflows > 0 ? `Push and start ${count(workflows, 'workflow')}` : 'Push') : 'Go ahead'}
        </button>
      </div>
    </Dialog>
  );
}

/** A small form in a dialog: ask for one or two values, then call back. */
export function PromptDialog({ title, fields, submit, onClose, onSubmit }: { title: string; fields: { name: string; label: string; initial?: string; multiline?: boolean; optional?: boolean; placeholder?: string }[]; submit: string; onClose: () => void; onSubmit: (values: Record<string, string>) => void }) {
  const [values, setValues] = useState(() => Object.fromEntries(fields.map((f) => [f.name, f.initial ?? ''])));
  const ok = fields.every((f) => f.optional || values[f.name].trim());
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (ok) onSubmit(values);
        }}
      >
        {fields.map((f) => (
          <div className="field" key={f.name}>
            <label htmlFor={`prompt-${f.name}`}>{f.label}</label>
            {f.multiline ? (
              <textarea id={`prompt-${f.name}`} rows={4} value={values[f.name]} placeholder={f.placeholder} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} />
            ) : (
              <input id={`prompt-${f.name}`} value={values[f.name]} placeholder={f.placeholder} onChange={(e) => setValues({ ...values, [f.name]: e.target.value })} autoComplete="off" spellCheck={false} />
            )}
          </div>
        ))}
        <div className="dialog-actions">
          <button type="button" className="btn btn--quiet" data-close onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={!ok}>
            {submit}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
