import { NextRequest, NextResponse } from "next/server";
import { getTenantSupabaseFromAuth } from "@/lib/supabase/tenant-api";
import { errorResponse } from "@/lib/api/response";
import { API_ERRORS } from "@/lib/api/errors";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { getSingleClientSchemaOrNull } from "@/lib/instance/single-client";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";
import {
  asuncionDayBoundsUtc,
  asuncionLast7BoundsUtc,
  asuncionMonthBoundsUtc,
  asuncionWeekBoundsUtc,
} from "@/lib/sorteos/kpis-time-bounds";
import { ymdEnParaguay } from "@/lib/fecha-paraguay";

export const dynamic = "force-dynamic";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function csvCell(v: string | number): string {
  const s = String(v);
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * GET /api/sorteos/ventas-reporte[?sorteo_id=…]
 *
 * CSV (se abre en Excel) con totales de Hoy / Semana / Últimos 7 días / Mes y el detalle por día
 * del mes en curso. Excluye pagos rechazados; calendario America/Asuncion.
 */
export async function GET(request: NextRequest) {
  try {
    const ctx = await getTenantSupabaseFromAuth(request);
    if (!ctx) return NextResponse.json(errorResponse(API_ERRORS.UNAUTHORIZED), { status: 401 });

    const pool = getChatPostgresPool();
    const schemaRaw = getSingleClientSchemaOrNull();
    if (!pool || !schemaRaw) {
      return NextResponse.json(errorResponse("Servidor sin conexión directa a Postgres."), { status: 503 });
    }
    const sch = assertAllowedChatDataSchema(schemaRaw);
    const empresaId = ctx.auth.empresa_id;
    const sorteoParam = (request.nextUrl.searchParams.get("sorteo_id") ?? "").trim();
    const sorteoId = UUID_RE.test(sorteoParam) ? sorteoParam : null;

    const tent = quoteSchemaTable(sch, "sorteo_entradas");
    const tcup = quoteSchemaTable(sch, "sorteo_cupones");

    const month = asuncionMonthBoundsUtc();
    // Detalle diario: desde el inicio de lo más antiguo entre mes y semana (la semana puede empezar en el mes anterior).
    const week = asuncionWeekBoundsUtc();
    const day = asuncionDayBoundsUtc();
    const last7 = asuncionLast7BoundsUtc();
    const desde = [month.start, week.start, last7.start].sort()[0];
    const hasta = month.end > day.end ? month.end : day.end;

    const baseWhere = `e.empresa_id = $1::uuid AND e.estado_pago <> 'rechazado'
         AND ($2::uuid IS NULL OR e.sorteo_id = $2::uuid)`;

    const dias = await pool.query(
      `SELECT to_char(e.created_at AT TIME ZONE 'America/Asuncion', 'YYYY-MM-DD') AS fecha,
              COUNT(*)::int AS compras,
              COALESCE(SUM(e.monto_total), 0) AS monto,
              COALESCE(SUM((SELECT COUNT(*) FROM ${tcup} c WHERE c.entrada_id = e.id)), 0) AS boletos
       FROM ${tent} e
       WHERE ${baseWhere} AND e.created_at >= $3::timestamptz AND e.created_at <= $4::timestamptz
       GROUP BY 1 ORDER BY 1`,
      [empresaId, sorteoId, desde, hasta]
    );
    const filas = (dias.rows as Array<{ fecha: string; compras: number; monto: string; boletos: string }>).map(
      (r) => ({
        fecha: r.fecha,
        compras: Number(r.compras) || 0,
        boletos: Number(r.boletos) || 0,
        monto: Number(r.monto) || 0,
      })
    );

    const suma = (w: { start: string; end: string }) => {
      const a = ymdEnParaguay(new Date(w.start));
      const b = ymdEnParaguay(new Date(w.end));
      return filas
        .filter((f) => f.fecha >= a && f.fecha <= b)
        .reduce(
          (acc, f) => ({
            compras: acc.compras + f.compras,
            boletos: acc.boletos + f.boletos,
            monto: acc.monto + f.monto,
          }),
          { compras: 0, boletos: 0, monto: 0 }
        );
    };

    let sorteoNombre = "Todos los sorteos";
    if (sorteoId) {
      const s = await pool.query(`SELECT nombre FROM ${quoteSchemaTable(sch, "sorteos")} WHERE id = $1::uuid`, [
        sorteoId,
      ]);
      sorteoNombre = String((s.rows?.[0] as { nombre?: string } | undefined)?.nombre ?? sorteoNombre);
    }

    const hoy = ymdEnParaguay(new Date());
    const lines: string[] = [];
    const push = (...c: Array<string | number>) => lines.push(c.map(csvCell).join(";"));
    push("Reporte de ventas de sorteos");
    push("Sorteo", sorteoNombre);
    push("Generado (Asunción)", hoy);
    push("");
    push("Totales", "Compras", "Boletos", "Monto (Gs.)");
    const tot: Array<[string, { start: string; end: string }]> = [
      ["Hoy", day],
      ["Semana en curso (lunes a hoy)", week],
      ["Últimos 7 días", last7],
      ["Mes", month],
    ];
    for (const [n, w] of tot) {
      const t = suma(w);
      push(n, t.compras, t.boletos, Math.round(t.monto));
    }
    push("");
    push("Detalle por día");
    push("Fecha", "Compras", "Boletos", "Monto (Gs.)");
    for (const f of filas) push(f.fecha, f.compras, f.boletos, Math.round(f.monto));

    return new NextResponse("﻿" + lines.join("\r\n") + "\r\n", {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="ventas-sorteos-${hoy}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error("[sorteos][ventas-reporte]", e instanceof Error ? e.message.slice(0, 200) : e);
    return NextResponse.json(errorResponse("No se pudo generar el reporte."), { status: 500 });
  }
}
