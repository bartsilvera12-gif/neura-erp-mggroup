import { redirect } from "next/navigation";
import {
  readRevendedorSession,
  getRevendedorVentasDelDia,
} from "@/lib/sorteos/revendedor-session";
import { posDesbloqueado } from "@/lib/sorteos/revendedor-pin-session";
import { ymdEnParaguay } from "@/lib/fecha-paraguay";

export const dynamic = "force-dynamic";

const PYG = new Intl.NumberFormat("es-PY");
const PAGINA = 50;

function hora(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString("es-PY", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Asuncion",
  });
}

/** "Mis ventas": todas las boletas del vendedor, por día, con búsqueda y "Ver más". */
export default async function RevendedorMisVentasPage({
  searchParams,
}: {
  searchParams: Promise<{ fecha?: string; q?: string; max?: string }>;
}) {
  const ctx = await readRevendedorSession();
  if (!ctx) redirect("/rv/invalido");
  if (ctx.exigePin && !(await posDesbloqueado(ctx.revendedorId, ctx.pinActualizadoAt))) {
    redirect("/rv");
  }

  const sp = await searchParams;
  const hoy = ymdEnParaguay(new Date());
  const fecha = /^\d{4}-\d{2}-\d{2}$/.test(sp.fecha ?? "") ? (sp.fecha as string) : hoy;
  const q = (sp.q ?? "").trim().slice(0, 60);
  const maxN = Math.min(1000, Math.max(PAGINA, parseInt(sp.max ?? "", 10) || PAGINA));

  const { ventas, hayMas, total } = await getRevendedorVentasDelDia(ctx, {
    fechaYmd: fecha,
    q,
    limite: maxN,
  });

  const masHref = `/rv/ventas?fecha=${encodeURIComponent(fecha)}&q=${encodeURIComponent(q)}&max=${maxN + PAGINA}`;

  return (
    <div className="min-h-svh bg-slate-100">
      <div className="mx-auto max-w-md px-4 py-4 space-y-3">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-extrabold text-slate-900">Mis ventas</h1>
          <a href="/rv" className="text-sm font-semibold text-slate-600 underline">
            ← Volver
          </a>
        </div>

        <form method="get" className="rounded-2xl bg-white p-3 shadow-sm space-y-2">
          <label className="block text-[11px] font-semibold uppercase text-slate-400">
            Fecha
            <input
              type="date"
              name="fecha"
              defaultValue={fecha}
              max={hoy}
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-800"
            />
          </label>
          <label className="block text-[11px] font-semibold uppercase text-slate-400">
            Buscar
            <input
              type="search"
              name="q"
              defaultValue={q}
              placeholder="Nombre, documento, teléfono o N° de boleta"
              className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-800"
            />
          </label>
          <button
            type="submit"
            className="w-full rounded-xl bg-slate-900 py-2.5 text-sm font-bold text-white"
          >
            Ver ventas
          </button>
        </form>

        <div className="text-xs font-semibold text-slate-500">
          {total} {total === 1 ? "venta" : "ventas"} el {fecha.split("-").reverse().join("/")}
          {ventas.length < total ? ` (mostrando ${ventas.length})` : ""}
        </div>

        <div className="rounded-2xl bg-white p-3 shadow-sm">
          {ventas.length === 0 ? (
            <p className="py-4 text-center text-sm text-slate-500">No hay ventas para mostrar.</p>
          ) : (
            <div className="divide-y divide-slate-100">
              {ventas.map((v) => (
                <div key={v.entradaId} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold text-slate-800">
                      {v.cliente || "Sin nombre"}
                    </div>
                    <div className="truncate font-mono text-[11px] text-slate-500">
                      {v.cupones.join("  ") || "—"}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {hora(v.creadaIso)} · Orden {v.numeroOrden ?? "—"} · ₲ {PYG.format(Math.round(v.monto))}
                    </div>
                  </div>
                  <a
                    href={`/ticket/${v.entradaId}`}
                    className="shrink-0 rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold text-slate-700"
                  >
                    🖨 Ver / Imprimir
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>

        {hayMas ? (
          <a
            href={masHref}
            className="block w-full rounded-xl border border-slate-300 bg-white py-3 text-center text-sm font-bold text-slate-700"
          >
            Ver más
          </a>
        ) : null}
      </div>
    </div>
  );
}
