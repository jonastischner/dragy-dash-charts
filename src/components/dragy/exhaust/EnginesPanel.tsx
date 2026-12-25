import { useState } from "react";
import type { EngineDef } from "@/lib/dragy/types";
import { engineLabel } from "@/lib/dragy/exhaust/model";
import { Button, IconButton, TextInput } from "../ui";

/** Motoren des Fahrzeugs: laden, umbenennen, als verbaut markieren, löschen. */
export function EnginesPanel({
  engines,
  currentId,
  activeId,
  variantCount,
  onLoad,
  onRename,
  onSetCurrent,
  onDelete,
}: {
  engines: EngineDef[];
  currentId?: string;
  /** Motor, der gerade unverändert eingestellt ist. */
  activeId?: string;
  variantCount: (engineId: string) => number;
  onLoad: (e: EngineDef) => void;
  onRename: (id: string, name: string) => void;
  onSetCurrent: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  if (engines.length === 0) {
    return (
      <p className="text-caption text-muted-foreground">
        Noch kein Motor am Fahrzeug. Stelle ihn unten ein oder übernimm eine Vorlage und speichere
        ihn.
      </p>
    );
  }
  return (
    <ul className="divide-y divide-border">
      {engines.map((e) => {
        const n = variantCount(e.id);
        return (
          <li key={e.id} className="py-2">
            {editing?.id === e.id ? (
              <form
                className="flex gap-2"
                onSubmit={(ev) => {
                  ev.preventDefault();
                  if (editing.name.trim()) onRename(e.id, editing.name.trim());
                  setEditing(null);
                }}
              >
                <TextInput
                  autoFocus
                  maxLength={60}
                  aria-label="Name des Motors"
                  value={editing.name}
                  onChange={(ev) => setEditing({ id: e.id, name: ev.target.value })}
                />
                <Button variant="secondary">OK</Button>
              </form>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-body font-medium text-foreground">{e.name}</span>
                {e.id === currentId && (
                  <span className="rounded bg-primary px-1 text-caption text-primary-foreground">
                    verbaut
                  </span>
                )}
                {e.id === activeId && (
                  <span className="rounded bg-secondary px-1 text-caption text-muted-foreground">
                    eingestellt
                  </span>
                )}
              </div>
            )}
            <p className="mt-1 text-caption text-muted-foreground">
              {engineLabel(e.spec)} · {n === 1 ? "1 Variante" : `${n} Varianten`}
            </p>
            <div className="-ml-2 flex items-center">
              <Button
                variant="ghost"
                className="px-2! text-caption whitespace-nowrap"
                onClick={() => onLoad(e)}
              >
                Laden
              </Button>
              <Button
                variant="ghost"
                className="px-2! text-caption whitespace-nowrap"
                onClick={() => setEditing({ id: e.id, name: e.name })}
              >
                Umbenennen
              </Button>
              {e.id !== currentId && (
                <Button
                  variant="ghost"
                  className="px-2! text-caption whitespace-nowrap"
                  onClick={() => onSetCurrent(e.id)}
                >
                  Als verbaut
                </Button>
              )}
              <span className="ml-auto">
                <IconButton
                  label={`Motor ${e.name} löschen`}
                  onClick={() => {
                    const also = n > 0 ? ` Seine ${n} Variante(n) werden mitgelöscht.` : "";
                    if (confirm(`Motor „${e.name}“ löschen?${also}`)) onDelete(e.id);
                  }}
                />
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
