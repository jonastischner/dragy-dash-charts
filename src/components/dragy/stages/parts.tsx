import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, X } from "lucide-react";
import { Button } from "@/components/dragy/ui";
import { useStages } from "./context";

/** Dialog in der Seite (alert/confirm sind in eingebetteten Ansichten gesperrt). */
export function Dialog({
  title,
  onClose,
  children,
  wide,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    box.current?.focus();
    const key = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      before?.focus?.();
    };
  }, []);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-3 sm:items-center sm:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={box}
        tabIndex={-1}
        className={`max-h-[88dvh] w-full overflow-y-auto overscroll-contain rounded-2xl border border-border bg-card p-4 shadow-e3 outline-none ${wide ? "max-w-2xl" : "max-w-md"}`}
        style={{ paddingBottom: "calc(1rem + env(safe-area-inset-bottom))" }}
      >
        <div className="mb-3 flex items-center gap-2">
          <h3 className="min-w-0 flex-1 text-subtitle text-foreground">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Schließen"
            className="grid h-11 w-11 flex-none place-items-center rounded-md text-muted-foreground hover:bg-accent"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Confirm({
  title,
  text,
  action,
  danger,
  onConfirm,
  onClose,
}: {
  title: string;
  text: ReactNode;
  action: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog title={title} onClose={onClose}>
      <div className="text-body text-foreground">{text}</div>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button variant="secondary" onClick={onClose}>
          Abbrechen
        </Button>
        <Button
          variant={danger ? "danger" : "primary"}
          onClick={() => {
            onClose();
            onConfirm();
          }}
        >
          {action}
        </Button>
      </div>
    </Dialog>
  );
}

/** Kopfzeile einer Unterseite mit Rückweg. */
export function PageHead({
  title,
  sub,
  onBack,
  actions,
}: {
  title: ReactNode;
  sub?: ReactNode;
  onBack?: () => void;
  actions?: ReactNode;
}) {
  const { back } = useStages();
  return (
    <div className="mb-4 flex items-center gap-3">
      <button
        type="button"
        onClick={onBack ?? back}
        aria-label="Zurück"
        className="grid h-11 w-11 flex-none place-items-center rounded-md border border-border text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="h-5 w-5" aria-hidden="true" />
      </button>
      <div className="min-w-0 flex-1">
        <h2 className="text-subtitle text-foreground [overflow-wrap:anywhere]">{title}</h2>
        {sub && <p className="text-caption text-muted-foreground">{sub}</p>}
      </div>
      {actions}
    </div>
  );
}

export function Panel({
  title,
  children,
  actions,
  className = "",
}: {
  title?: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-lg border border-border bg-card p-4 ${className}`}>
      {(title || actions) && (
        <div className="mb-3 flex min-h-8 items-center justify-between gap-3">
          {title && <h3 className="min-w-0 text-body font-semibold text-foreground">{title}</h3>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <dt className="text-caption text-muted-foreground">{label}</dt>
      <dd className="text-subtitle tabular-nums text-foreground">{value}</dd>
      {note && <dd className="text-caption text-muted-foreground">{note}</dd>}
    </div>
  );
}

export function SimBadge() {
  return (
    <span className="inline-block flex-none rounded bg-warning/15 px-1.5 text-caption text-foreground">
      Simulation
    </span>
  );
}

/** Differenz: Vorzeichen trägt die Aussage, Farbe unterstützt nur. */
export function Delta({ ms, children }: { ms: number | null; children: ReactNode }) {
  const tone =
    ms === null || Math.abs(ms) < 5
      ? "text-muted-foreground"
      : ms < 0
        ? "text-success"
        : "text-destructive";
  return <span className={`tabular-nums ${tone}`}>{children}</span>;
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: string; disabled?: boolean }>;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex rounded-md bg-elevated p-1">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          disabled={o.disabled}
          onClick={() => onChange(o.value)}
          className={`min-h-11 min-w-0 flex-1 rounded-sm px-2 text-caption transition-ui disabled:opacity-40 ${
            value === o.value
              ? "bg-card font-semibold text-foreground shadow-e1 ring-1 ring-input"
              : "text-muted-foreground"
          }`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function FilePick({
  accept,
  onFile,
  children,
  busy,
  variant = "secondary",
  className,
}: {
  accept: string;
  onFile: (f: File) => void;
  children: ReactNode;
  busy?: boolean;
  variant?: "primary" | "secondary";
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        accept={accept}
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          // Dieselbe Datei erneut wählen können.
          e.target.value = "";
          if (f) onFile(f);
        }}
      />
      <Button
        type="button"
        variant={variant}
        loading={busy}
        className={className}
        onClick={() => input.current?.click()}
      >
        {children}
      </Button>
    </>
  );
}

export function ProgressBar({ value, label }: { value: number; label: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={pct}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div className="h-2 overflow-hidden rounded-pill bg-elevated ring-1 ring-border">
        <div className="h-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-caption text-muted-foreground tabular-nums">
        {label} {pct} %
      </p>
    </div>
  );
}

export interface ToastItem {
  id: number;
  text: string;
  tone: "ok" | "bad";
  action?: ToastAction;
}
export interface ToastAction {
  label: string;
  run: () => void;
}

export function useToasts() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const toast = useRef((text: string, tone: "ok" | "bad" = "ok", action?: ToastAction) => {
    const id = Date.now() + Math.random();
    setItems(() => [{ id, text, tone, action }]);
    setTimeout(
      () => setItems((l) => l.filter((x) => x.id !== id)),
      tone === "bad" || action ? 8000 : 4000,
    );
  }).current;
  const node = (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[60] flex flex-col items-center gap-2 px-4"
      style={{ paddingBottom: "calc(84px + env(safe-area-inset-bottom))" }}
    >
      {items.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto max-w-[min(28rem,100%)] rounded-lg [overflow-wrap:anywhere] px-4 py-3 text-body shadow-e3 ${
            t.tone === "bad"
              ? "bg-destructive text-destructive-foreground"
              : "bg-foreground text-background"
          }`}
        >
          <div className="flex items-center gap-4">
            <span className="min-w-0">{t.text}</span>
            {t.action && (
              <button
                type="button"
                onClick={() => {
                  setItems([]);
                  t.action?.run();
                }}
                className="-my-2 min-h-11 flex-none px-1 font-semibold underline underline-offset-4"
              >
                {t.action.label}
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
  return { toast, node };
}
