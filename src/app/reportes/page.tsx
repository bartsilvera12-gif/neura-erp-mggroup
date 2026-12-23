import ReportesClient from "./ReportesClient";
import { getSorteosVentasReporte } from "@/lib/sorteos/ventas-kpis";

export const dynamic = "force-dynamic";
export const revalidate = 0;

export default async function ReportesPage() {
  let inicial = null;
  try {
    inicial = await getSorteosVentasReporte();
  } catch {
    /* el cliente reintenta solo */
  }
  return <ReportesClient inicial={inicial} />;
}
