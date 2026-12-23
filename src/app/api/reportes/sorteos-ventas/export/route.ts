import { NextResponse } from "next/server";
import * as XLSX from "xlsx";
import { getSorteosVentasReporte } from "@/lib/sorteos/ventas-kpis";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const r = await getSorteosVentasReporte();
    const k = r.kpis;
    const resumen: (string | number)[][] = [
      ["Período", "Boletos", "Monto (Gs.)"],
      ["Hoy", k.boletosHoy, k.montoHoy],
      ["Semana en curso (lunes a hoy)", k.boletosSemana, k.montoSemana],
      ["Últimos 7 días", k.boletosUltimos7, k.montoUltimos7],
      ["Mes", k.boletosMes, k.montoMes],
    ];
    const detalle: (string | number)[][] = [["Fecha", "Compras", "Boletos", "Monto (Gs.)"]];
    for (const d of r.dias) detalle.push([d.fecha.split("-").reverse().join("/"), d.compras, d.boletos, d.monto]);
    detalle.push([
      "TOTAL",
      r.dias.reduce((a, d) => a + d.compras, 0),
      r.dias.reduce((a, d) => a + d.boletos, 0),
      r.dias.reduce((a, d) => a + d.monto, 0),
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(resumen), "Resumen");
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(detalle), "Detalle por día");
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="ventas_sorteos_${r.generadoEn.slice(0, 10)}.xlsx"`,
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "Error" }, { status: 500 });
  }
}
