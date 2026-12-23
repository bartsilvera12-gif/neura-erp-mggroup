"use server";

import { getUserAndEmpresa } from "@/lib/middleware/auth";
import { fetchDataSchemaForEmpresaId } from "@/lib/supabase/empresa-data-schema";
import { getChatServiceClientForEmpresa } from "@/lib/supabase/chat-service-role-empresa";
import {
  asuncionDayBoundsUtc,
  asuncionMonthBoundsUtc,
  asuncionWeekBoundsUtc,
  asuncionLast7BoundsUtc,
} from "@/lib/sorteos/kpis-time-bounds";
import { ymdEnParaguay } from "@/lib/fecha-paraguay";
import type { Pool } from "pg";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { assertAllowedChatDataSchema } from "@/lib/supabase/chat-data-schema";

/**
 * KPIs de ventas de sorteos (página principal, solo lectura).
 *
 * Columnas (ver `20250326000003_modulo_sorteos.sql` y migraciones posteriores):
 * - `sorteo_entradas`: empresa_id, sorteo_id, cantidad_boletos, monto_total, estado_pago, created_at
 * - `sorteo_cupones`: entrada_id, empresa_id, sorteo_id (1 fila por número de cupón)
 *
 * Boletos: COUNT de `sorteo_cupones` unido a `sorteo_entradas` creadas en la ventana (misma lógica que
 * "un boleto = un cupón"). Montos: SUM(monto_total) en `sorteo_entradas` en la ventana.
 * Excluye `estado_pago = 'rechazado'`. Sin columna de anulación en entradas: no se filtra otra.
 * Calendario: America/Asuncion (ver `kpis-time-bounds.ts`).
 */
export type SorteosVentasKpis = {
  boletosHoy: number;
  boletosMes: number;
  montoHoy: number;
  montoMes: number;
  /** Semana en curso (lunes a hoy). */
  boletosSemana: number;
  montoSemana: number;
  /** Hoy y los 6 días anteriores. */
  boletosUltimos7: number;
  montoUltimos7: number;
};

const LOG_ERR = "[sorteos][dashboard-summary][error]";
const LOG_DBG = "[sorteos][dashboard-summary][debug]";

function logDashboardError(empresaId: string, schema: string, err: unknown) {
  const message =
    err instanceof Error
      ? err.message.slice(0, 200)
      : String(err).slice(0, 200);
  console.error(LOG_ERR, { empresa_id: empresaId, schema, message });
}

function sumRows(
  rows: Array<{ cantidad_boletos?: number | null; monto_total?: number | string | null; estado_pago?: string | null }>
): { boletos: number; monto: number } {
  let boletos = 0;
  let monto = 0;
  for (const r of rows) {
    if ((r.estado_pago ?? "").trim() === "rechazado") continue;
    boletos += Number(r.cantidad_boletos) || 0;
    monto += Number(r.monto_total) || 0;
  }
  return { boletos, monto };
}

async function logDashboardDebug(
  pool: Pool | null,
  schema: string,
  empresaId: string,
  day: { start: string; end: string },
  month: { start: string; end: string },
  source: "pg" | "postgrest",
  kpis: SorteosVentasKpis
): Promise<void> {
  if (process.env.SORTEOS_KPIS_DEBUG?.trim() !== "1") return;
  let entradasHoy = 0;
  let entradasMes = 0;
  let cuponesHoy = 0;
  let cuponesMes = 0;
  if (pool) {
    try {
      const sch = assertAllowedChatDataSchema(schema);
      const tent = quoteSchemaTable(sch, "sorteo_entradas");
      const tcup = quoteSchemaTable(sch, "sorteo_cupones");
      const [eh, em, ch, cm] = await Promise.all([
        pool.query(
          `SELECT COUNT(*)::bigint AS n FROM ${tent} e
           WHERE e.empresa_id = $1::uuid AND e.created_at >= $2::timestamptz AND e.created_at <= $3::timestamptz
           AND e.estado_pago <> 'rechazado'`,
          [empresaId, day.start, day.end]
        ),
        pool.query(
          `SELECT COUNT(*)::bigint AS n FROM ${tent} e
           WHERE e.empresa_id = $1::uuid AND e.created_at >= $2::timestamptz AND e.created_at <= $3::timestamptz
           AND e.estado_pago <> 'rechazado'`,
          [empresaId, month.start, month.end]
        ),
        pool.query(
          `SELECT COUNT(c.id)::bigint AS n FROM ${tcup} c
           INNER JOIN ${tent} e ON e.id = c.entrada_id
           WHERE e.empresa_id = $1::uuid AND e.created_at >= $2::timestamptz AND e.created_at <= $3::timestamptz
           AND e.estado_pago <> 'rechazado'`,
          [empresaId, day.start, day.end]
        ),
        pool.query(
          `SELECT COUNT(c.id)::bigint AS n FROM ${tcup} c
           INNER JOIN ${tent} e ON e.id = c.entrada_id
           WHERE e.empresa_id = $1::uuid AND e.created_at >= $2::timestamptz AND e.created_at <= $3::timestamptz
           AND e.estado_pago <> 'rechazado'`,
          [empresaId, month.start, month.end]
        ),
      ]);
      entradasHoy = Number((eh.rows?.[0] as { n?: string } | undefined)?.n) || 0;
      entradasMes = Number((em.rows?.[0] as { n?: string } | undefined)?.n) || 0;
      cuponesHoy = Number((ch.rows?.[0] as { n?: string } | undefined)?.n) || 0;
      cuponesMes = Number((cm.rows?.[0] as { n?: string } | undefined)?.n) || 0;
    } catch {
      /* no ensuciar: el error ya va por LOG_ERR si la query principal falló */
    }
  }
  console.info(LOG_DBG, {
    empresa_id: empresaId,
    schema,
    source,
    day_from: day.start,
    day_to: day.end,
    month_from: month.start,
    month_to: month.end,
    entradas_hoy_count: entradasHoy,
    entradas_mes_count: entradasMes,
    cupones_hoy_count: cuponesHoy,
    cupones_mes_count: cuponesMes,
    monto_hoy: kpis.montoHoy,
    monto_mes: kpis.montoMes,
    boletos_hoy: kpis.boletosHoy,
    boletos_mes: kpis.boletosMes,
  });
}

type PgKpiRow = { boletos: string | number | null; monto: string | number | null };

async function fetchKpiWindowFromPg(
  pool: Pool,
  schema: string,
  empresaId: string,
  start: string,
  end: string,
  soloBot = false
): Promise<{ boletos: number; monto: number }> {
  const botSql = soloBot ? " AND e.venta_origen IS NULL AND e.revendedor_id IS NULL" : "";
  const sch = assertAllowedChatDataSchema(schema);
  const tent = quoteSchemaTable(sch, "sorteo_entradas");
  const tcup = quoteSchemaTable(sch, "sorteo_cupones");

  const [bRes, mRes] = await Promise.all([
    pool.query(
      `SELECT COUNT(c.id) AS boletos
       FROM ${tcup} c
       INNER JOIN ${tent} e ON e.id = c.entrada_id
       WHERE e.empresa_id = $1::uuid
         AND e.created_at >= $2::timestamptz AND e.created_at <= $3::timestamptz
         AND e.estado_pago <> 'rechazado'${botSql}`,
      [empresaId, start, end]
    ),
    pool.query(
      `SELECT COALESCE(SUM(e.monto_total), 0) AS monto
       FROM ${tent} e
       WHERE e.empresa_id = $1::uuid
         AND e.created_at >= $2::timestamptz AND e.created_at <= $3::timestamptz
         AND e.estado_pago <> 'rechazado'${botSql}`,
      [empresaId, start, end]
    ),
  ]);

  const bRow = bRes.rows?.[0] as PgKpiRow | undefined;
  const mRow = mRes.rows?.[0] as PgKpiRow | undefined;
  const boletos = Number(bRow?.boletos) || 0;
  const monto = Number(mRow?.monto) || 0;
  return { boletos, monto };
}

export type SorteosVentasDia = { fecha: string; compras: number; boletos: number; monto: number };

export type SorteosVentasReporte = {
  kpis: SorteosVentasKpis;
  dias: SorteosVentasDia[];
  generadoEn: string;
};

/** Reporte para el módulo Reportes: KPIs (hoy, semana, últimos 7, mes) + detalle por día (desde el 1° del mes o 6 días atrás, lo que sea anterior). */
export async function getSorteosVentasReporte(): Promise<SorteosVentasReporte> {
  const kpis = await getSorteosVentasKpis({ soloBot: true });
  const out: SorteosVentasReporte = { kpis, dias: [], generadoEn: new Date().toISOString() };
  const auth = await getUserAndEmpresa(null);
  if (!auth?.empresa_id) return out;
  const empresaId = auth.empresa_id;
  const schema = await fetchDataSchemaForEmpresaId(empresaId);
  const month = asuncionMonthBoundsUtc();
  const last7 = asuncionLast7BoundsUtc();
  const start = month.start < last7.start ? month.start : last7.start;
  const end = month.end;
  const hoy = ymdEnParaguay(new Date());

  const map = new Map<string, SorteosVentasDia>();
  const add = (fecha: string, boletos: number, monto: number) => {
    const d = map.get(fecha) ?? { fecha, compras: 0, boletos: 0, monto: 0 };
    d.compras += 1;
    d.boletos += boletos;
    d.monto += monto;
    map.set(fecha, d);
  };

  try {
    const supabase = await getChatServiceClientForEmpresa(empresaId);
    const pageSize = 1000;
    for (let from = 0; from < 50000; from += pageSize) {
      const { data, error } = await supabase
        .from("sorteo_entradas")
        .select("cantidad_boletos, monto_total, estado_pago, created_at")
        .eq("empresa_id", empresaId)
        .is("venta_origen", null)
        .is("revendedor_id", null)
        .gte("created_at", start)
        .lte("created_at", end)
        .order("created_at", { ascending: true })
        .range(from, from + pageSize - 1);
      if (error) {
        logDashboardError(empresaId, schema, error);
        break;
      }
      for (const r of data ?? []) {
        if ((r.estado_pago ?? "").trim() === "rechazado") continue;
        add(ymdEnParaguay(new Date(r.created_at as string)), Number(r.cantidad_boletos) || 0, Number(r.monto_total) || 0);
      }
      if ((data?.length ?? 0) < pageSize) break;
    }
  } catch (e) {
    logDashboardError(empresaId, schema, e);
  }
  if (!map.has(hoy)) map.set(hoy, { fecha: hoy, compras: 0, boletos: 0, monto: 0 });
  out.dias = [...map.values()].sort((a, b) => (a.fecha < b.fecha ? 1 : -1));
  return out;
}

export async function getSorteosVentasKpis(opts?: { soloBot?: boolean }): Promise<SorteosVentasKpis> {
  const soloBot = opts?.soloBot === true;
  const empty: SorteosVentasKpis = {
    boletosHoy: 0,
    boletosMes: 0,
    montoHoy: 0,
    montoMes: 0,
    boletosSemana: 0,
    montoSemana: 0,
    boletosUltimos7: 0,
    montoUltimos7: 0,
  };

  /** Misma resolución que `/api/sorteos`: `auth_user_id`, variantes de email, `ilike` (no solo `eq` email). */
  const auth = await getUserAndEmpresa(null);
  if (!auth?.empresa_id) {
    return empty;
  }

  const empresaId = auth.empresa_id;
  const schema = await fetchDataSchemaForEmpresaId(empresaId);

  const day = asuncionDayBoundsUtc();
  const month = asuncionMonthBoundsUtc();
  const week = asuncionWeekBoundsUtc();
  const last7 = asuncionLast7BoundsUtc();

  const pool = getChatPostgresPool();
  if (pool) {
    try {
      const [d, m, w, l7] = await Promise.all([
        fetchKpiWindowFromPg(pool, schema, empresaId, day.start, day.end, soloBot),
        fetchKpiWindowFromPg(pool, schema, empresaId, month.start, month.end, soloBot),
        fetchKpiWindowFromPg(pool, schema, empresaId, week.start, week.end, soloBot),
        fetchKpiWindowFromPg(pool, schema, empresaId, last7.start, last7.end, soloBot),
      ]);
      const out: SorteosVentasKpis = {
        boletosHoy: d.boletos,
        montoHoy: d.monto,
        boletosMes: m.boletos,
        montoMes: m.monto,
        boletosSemana: w.boletos,
        montoSemana: w.monto,
        boletosUltimos7: l7.boletos,
        montoUltimos7: l7.monto,
      };
      void logDashboardDebug(pool, schema, empresaId, day, month, "pg", out);
      return out;
    } catch (e) {
      logDashboardError(empresaId, schema, e);
    }
  }

  try {
    const supabase = await getChatServiceClientForEmpresa(empresaId);

    const q = (w: { start: string; end: string }) => {
      let qq = supabase
        .from("sorteo_entradas")
        .select("cantidad_boletos, monto_total, estado_pago")
        .eq("empresa_id", empresaId)
        .gte("created_at", w.start)
        .lte("created_at", w.end);
      if (soloBot) qq = qq.is("venta_origen", null).is("revendedor_id", null);
      return qq;
    };
    const [dayRes, monthRes, weekRes, last7Res] = await Promise.all([q(day), q(month), q(week), q(last7)]);

    const qErr = dayRes.error ?? monthRes.error ?? weekRes.error ?? last7Res.error;
    if (qErr) {
      logDashboardError(empresaId, schema, qErr);
      return empty;
    }

    const sD = sumRows(dayRes.data ?? []);
    const sM = sumRows(monthRes.data ?? []);
    const sW = sumRows(weekRes.data ?? []);
    const sL = sumRows(last7Res.data ?? []);
    const out: SorteosVentasKpis = {
      boletosHoy: sD.boletos,
      montoHoy: sD.monto,
      boletosMes: sM.boletos,
      montoMes: sM.monto,
      boletosSemana: sW.boletos,
      montoSemana: sW.monto,
      boletosUltimos7: sL.boletos,
      montoUltimos7: sL.monto,
    };
    void logDashboardDebug(pool, schema, empresaId, day, month, "postgrest", out);
    return out;
  } catch (e) {
    logDashboardError(empresaId, schema, e);
    return empty;
  }
}
