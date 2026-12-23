"use client";

import { useCallback, useEffect, useState } from "react";
import type { SorteosVentasReporte } from "@/lib/sorteos/ventas-kpis";
import { refrescarReporteSorteos } from "./actions";

const REFRESH_MS = 30_000;
const gs = (n: number) => `Gs. ${Math.round(n).toLocaleString("es-PY")}`;

function Tarjeta({ titulo, boletos, monto, nota }: { titulo: string; boletos: number; monto: number; nota: string }) {
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <p className="text-sm font-medium text-gray-500">{titulo}</p>
      <p className="mt-1 text-2xl font-bold text-gray-900">{gs(monto)}</p>
      <p className="text-sm text-gray-700">{boletos.toLocaleString("es-PY")} boletos</p>
      <p className="mt-1 text-xs text-gray-400">{nota}</p>
    </div>
  );
}

export default function ReportesClient({ inicial }: { inicial: SorteosVentasReporte | null }) {
  const [data, setData] = useState<SorteosVentasReporte | null>(inicial);
  const [error, setError] = useState(false);

  const refrescar = useCallback(async () => {
    try {
      setData(await refrescarReporteSorteos());
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    const t = setInterval(refrescar, REFRESH_MS);
    return () => clearInterval(t);
  }, [refrescar]);

  const k = data?.kpis;
  const totalCompras = (data?.dias ?? []).reduce((a, d) => a + d.compras, 0);

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Reportes</h1>
          <h2 className="text-lg text-gray-600">Ventas de sorteos</h2>
          <p className="text-xs text-gray-500">Solo ventas del bot (sin ventas manuales de calle)</p>
          <p className="text-xs text-gray-400">
            Se actualiza solo cada 30 segundos
            {data ? ` · Última actualización ${new Date(data.generadoEn).toLocaleTimeString("es-PY")}` : ""}
            {error ? " · No se pudo actualizar, reintentando…" : ""}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={refrescar} className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
            Actualizar ahora
          </button>
          <a
            href="/api/reportes/sorteos-ventas/export"
            className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white"
          >
            Descargar Excel
          </a>
        </div>
      </div>

      {k ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Tarjeta titulo="Hoy" boletos={k.boletosHoy} monto={k.montoHoy} nota="Día calendario (Asunción)" />
          <Tarjeta titulo="Semana en curso" boletos={k.boletosSemana} monto={k.montoSemana} nota="Lunes a hoy" />
          <Tarjeta titulo="Últimos 7 días" boletos={k.boletosUltimos7} monto={k.montoUltimos7} nota="Hoy y los 6 días anteriores" />
          <Tarjeta titulo="Mes" boletos={k.boletosMes} monto={k.montoMes} nota="Mes calendario" />
        </div>
      ) : (
        <p className="text-sm text-gray-500">Cargando…</p>
      )}

      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
        <h3 className="border-b border-gray-200 px-4 py-3 font-semibold text-gray-800">Detalle por día</h3>
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-gray-600">
            <tr>
              <th className="px-4 py-2">Fecha</th>
              <th className="px-4 py-2 text-right">Compras</th>
              <th className="px-4 py-2 text-right">Boletos</th>
              <th className="px-4 py-2 text-right">Monto</th>
            </tr>
          </thead>
          <tbody>
            {(data?.dias ?? []).map((d) => (
              <tr key={d.fecha} className="border-t border-gray-100">
                <td className="px-4 py-2">{d.fecha.split("-").reverse().join("/")}</td>
                <td className="px-4 py-2 text-right">{d.compras}</td>
                <td className="px-4 py-2 text-right">{d.boletos}</td>
                <td className="px-4 py-2 text-right">{gs(d.monto)}</td>
              </tr>
            ))}
            {data && (
              <tr className="border-t border-gray-200 bg-gray-50 font-semibold">
                <td className="px-4 py-2">Total del detalle</td>
                <td className="px-4 py-2 text-right">{totalCompras}</td>
                <td className="px-4 py-2 text-right">{data.dias.reduce((a, d) => a + d.boletos, 0)}</td>
                <td className="px-4 py-2 text-right">{gs(data.dias.reduce((a, d) => a + d.monto, 0))}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
