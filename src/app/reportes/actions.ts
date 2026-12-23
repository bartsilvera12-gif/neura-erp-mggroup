"use server";

import { getSorteosVentasReporte, type SorteosVentasReporte } from "@/lib/sorteos/ventas-kpis";

export async function refrescarReporteSorteos(): Promise<SorteosVentasReporte> {
  return getSorteosVentasReporte();
}
