"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { fetchWithSupabaseSession } from "@/lib/api/fetch-with-supabase-session";
import { paraguayNationalSignificantDigits } from "@/lib/chat/wa-phone";

/**
 * Bloquear a una persona para que no vuelva a comprar.
 *
 * El bloqueo es por número de WhatsApp y vale para todas las vías: el bot, el punto de venta
 * del vendedor, la carga manual del ERP y n8n. No borra nada de lo que ya compró, y se puede
 * deshacer cuando se quiera.
 *
 * Pide el motivo: estos bloqueos se revisan después, y uno sin explicación no se distingue de
 * un error de alguien que apretó mal.
 */
export default function SorteoParticipanteBloqueoCell({
  telefono,
  cliente,
  bloqueadosDigits,
}: {
  telefono: string;
  cliente: string;
  /** Dígitos nacionales de los ya bloqueados; evita una consulta por fila. */
  bloqueadosDigits: string[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [motivo, setMotivo] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const digits = paraguayNationalSignificantDigits(telefono);
  /** Optimista: al bloquear o desbloquear se actualiza antes de que recargue la lista. */
  const [bloqueado, setBloqueado] = useState(
    () => digits.length > 0 && bloqueadosDigits.includes(digits)
  );

  if (!digits) return <span className="text-xs text-slate-400">—</span>;

  async function aplicar(accion: "bloquear" | "desbloquear") {
    if (accion === "bloquear" && motivo.trim().length < 3) {
      setErr("Escribí el motivo.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const res = await fetchWithSupabaseSession("/api/sorteos/participantes/bloqueo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ whatsapp: telefono, accion, motivo: motivo.trim() }),
      });
      const json = (await res.json()) as { success?: boolean; error?: string };
      if (!res.ok || !json.success) {
        setErr(json.error || `No se pudo (${res.status})`);
        return;
      }
      setBloqueado(accion === "bloquear");
      setOpen(false);
      setMotivo("");
      router.refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  if (bloqueado) {
    return (
      <div className="flex flex-col items-start gap-1">
        <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
          Bloqueado
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void aplicar("desbloquear")}
          className="text-[11px] font-semibold text-slate-600 hover:text-[#3F8E91] hover:underline disabled:opacity-50"
        >
          {busy ? "…" : "Desbloquear"}
        </button>
        {err ? <span className="text-[11px] text-rose-600">{err}</span> : null}
      </div>
    );
  }

  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          setOpen(true);
          setErr(null);
        }}
        className="inline-flex items-center rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 transition-colors hover:bg-rose-50 disabled:opacity-50"
      >
        Bloquear
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-[105] flex items-center justify-center bg-black/40 p-4"
          role="presentation"
          onClick={() => setOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-sm font-semibold text-slate-900">Bloquear participante</p>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              {cliente || telefono} no va a poder comprar más: ni por WhatsApp, ni con un vendedor,
              ni cargándole la venta a mano. Las boletas que ya tiene no se tocan y seguís viendo
              todo su historial. Lo podés desbloquear cuando quieras.
            </p>
            <label className="mt-4 block text-xs font-semibold text-slate-700">
              Motivo (queda registrado)
              <input
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                placeholder="Ej.: manda comprobantes falsos"
                className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal outline-none focus:border-[#4FAEB2]"
                autoFocus
              />
            </label>
            {err ? <p className="mt-2 text-xs text-rose-600">{err}</p> : null}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void aplicar("bloquear")}
                className="rounded-lg bg-rose-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
              >
                {busy ? "Bloqueando…" : "Sí, bloquear"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
