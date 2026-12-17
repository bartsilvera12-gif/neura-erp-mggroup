import { cookies } from "next/headers";
import { getChatPostgresPool, quoteSchemaTable } from "@/lib/supabase/chat-pg-pool";
import { empresaConAccesoBloqueado } from "@/lib/empresas/acceso-bloqueado";
import { getSingleClientSchemaOrNull } from "@/lib/instance/single-client";
import { looksLikeRevendedorAccessToken } from "@/lib/sorteos/revendedor-access";

/**
 * Sesión del revendedor (POS por link mágico). La cookie httpOnly guarda el propio
 * `access_token`; se revalida contra la BD en cada request, por lo que revocar el
 * link surte efecto inmediato. Ligado a modo single_client (empresa/schema fijos).
 */

export const REVENDEDOR_COOKIE = "neura_rv";
export const REVENDEDOR_COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 días

export type RevendedorPosContext = {
  revendedorId: string;
  empresaId: string;
  /** Sorteo que vende: el suyo si lo tiene asignado, o el activo de la empresa. */
  sorteoId: string;
  nombre: string;
  /** Correlativo por empresa; sale impreso en el ticket. Null en altas viejas sin migrar. */
  numeroVendedor: number | null;
  /** Tiene PIN configurado: el POS debe pedirlo antes de dejar vender. */
  exigePin: boolean;
  /** Entra en la firma del desbloqueo: al rotar el PIN caducan las sesiones abiertas. */
  pinActualizadoAt: string | null;
  cupoBoletos: number | null;
  sorteo: { nombre: string; precioPorBoleto: number; estado: string };
};

function schemaAndPool(): { schema: string; pool: NonNullable<ReturnType<typeof getChatPostgresPool>> } | null {
  let schema: string | null = null;
  try {
    schema = getSingleClientSchemaOrNull();
  } catch {
    schema = null;
  }
  const pool = getChatPostgresPool();
  if (!schema || !pool) return null;
  return { schema, pool };
}

export async function resolveRevendedorByAccessToken(
  tokenRaw: string
): Promise<RevendedorPosContext | null> {
  const token = (tokenRaw || "").trim();
  if (!looksLikeRevendedorAccessToken(token)) return null;
  const sp = schemaAndPool();
  if (!sp) return null;
  const qtRev = quoteSchemaTable(sp.schema, "sorteo_revendedores");
  const qtSor = quoteSchemaTable(sp.schema, "sorteos");
  /**
   * `sorteo_id` es opcional desde que los vendedores son un módulo de la empresa: NULL
   * significa «vende el sorteo activo». Por eso el sorteo se resuelve con LATERAL en vez de
   * un JOIN directo — con JOIN, un vendedor de empresa no resolvía sesión y su link daba
   * inválido. Las filas viejas, atadas a un sorteo, siguen resolviendo ese mismo sorteo.
   */
  const r = await sp.pool.query(
    `SELECT rv.id, rv.empresa_id, rv.nombre, rv.cupo_boletos,
            rv.numero_vendedor, rv.pin_hash, rv.pin_actualizado_at,
            s.id AS sorteo_id, s.nombre AS sorteo_nombre, s.precio_por_boleto, s.estado
       FROM ${qtRev} rv
       CROSS JOIN LATERAL (
         SELECT so.id, so.nombre, so.precio_por_boleto, so.estado
           FROM ${qtSor} so
          WHERE so.empresa_id = rv.empresa_id
            AND (
              (rv.sorteo_id IS NOT NULL AND so.id = rv.sorteo_id)
              OR (rv.sorteo_id IS NULL AND so.estado = 'activo')
            )
          ORDER BY so.created_at DESC
          LIMIT 1
       ) s
      WHERE rv.access_token = $1 AND rv.access_revoked_at IS NULL AND rv.activo = true
      LIMIT 1`,
    [token]
  );
  const row = r.rows?.[0] as
    | {
        id: string;
        empresa_id: string;
        sorteo_id: string;
        nombre: string | null;
        cupo_boletos: number | null;
        numero_vendedor: number | null;
        pin_hash: string | null;
        pin_actualizado_at: string | Date | null;
        sorteo_nombre: string | null;
        precio_por_boleto: string | number | null;
        estado: string | null;
      }
    | undefined;
  if (!row) return null;
  return {
    revendedorId: String(row.id),
    empresaId: String(row.empresa_id),
    sorteoId: String(row.sorteo_id),
    nombre: String(row.nombre ?? ""),
    numeroVendedor: row.numero_vendedor == null ? null : Number(row.numero_vendedor),
    exigePin: Boolean((row.pin_hash ?? "").trim()),
    pinActualizadoAt:
      row.pin_actualizado_at == null
        ? null
        : row.pin_actualizado_at instanceof Date
          ? row.pin_actualizado_at.toISOString()
          : String(row.pin_actualizado_at),
    cupoBoletos: row.cupo_boletos == null ? null : Number(row.cupo_boletos),
    sorteo: {
      nombre: String(row.sorteo_nombre ?? ""),
      precioPorBoleto: Number(row.precio_por_boleto ?? 0) || 0,
      estado: String(row.estado ?? ""),
    },
  };
}

/** Lee la sesión del revendedor desde la cookie (revalida contra BD). */
/**
 * Sesión del punto de venta. Con el servicio cortado por falta de pago devuelve null: el
 * vendedor no puede cargar ventas ni consultar su saldo.
 */
export async function readRevendedorSession(): Promise<RevendedorPosContext | null> {
  const jar = await cookies();
  const token = jar.get(REVENDEDOR_COOKIE)?.value;
  if (!token) return null;
  const ctx = await resolveRevendedorByAccessToken(token);
  if (ctx && (await empresaConAccesoBloqueado(ctx.empresaId))) return null;
  return ctx;
}

export type RevendedorSaldo = {
  boletosVendidos: number;
  cupoRestante: number | null;
  saldoARendir: number;
  /** Cantidad de ventas (órdenes) del vendedor, sin las rechazadas. */
  totalVentas: number;
  /** Plata total vendida (efectivo y transferencia), sin las rechazadas. */
  montoVendido: number;
  /** Ventas, boletos y monto del día de hoy (sin rechazadas). */
  ventasHoy: number;
  boletosHoy: number;
  montoHoy: number;
};

/**
 * Agregados del revendedor: boletos vendidos (para cupo) y saldo a rendir
 * (ventas efectivo atribuidas - rendiciones registradas).
 */
export type VentaReciente = {
  entradaId: string;
  numeroOrden: number | null;
  cliente: string;
  cupones: string[];
  monto: number;
  creadaIso: string;
};

/**
 * Últimas ventas del vendedor, para poder reimprimirlas.
 *
 * El POS solo mostraba el botón de imprimir en la pantalla que aparece justo después de
 * vender, y eso vive en memoria: al volver atrás, recargar o reabrir el link se perdía y no
 * quedaba ninguna forma de reimprimir. La única manera de recuperar el botón era volver a
 * cargar la venta — y ahí salía duplicada.
 *
 * Se excluyen las anuladas: reimprimir una venta dada de baja es entregar un boleto que ya no
 * vale.
 */
export async function getRevendedorUltimasVentas(
  ctx: RevendedorPosContext,
  limite = 10
): Promise<VentaReciente[]> {
  const sp = schemaAndPool();
  if (!sp) return [];
  const qtEnt = quoteSchemaTable(sp.schema, "sorteo_entradas");
  const qtCup = quoteSchemaTable(sp.schema, "sorteo_cupones");
  try {
    const r = await sp.pool.query(
      `SELECT e.id::text AS id, e.numero_orden, e.nombre_participante, e.monto_total,
              e.created_at,
              COALESCE(
                (SELECT array_agg(c.numero_cupon ORDER BY c.numero_cupon)
                   FROM ${qtCup} c WHERE c.entrada_id = e.id),
                ARRAY[]::text[]
              ) AS cupones
         FROM ${qtEnt} e
        WHERE e.revendedor_id = $1::uuid
          AND e.estado_pago <> 'rechazado'
        ORDER BY e.created_at DESC
        LIMIT $2::int`,
      [ctx.revendedorId, Math.min(50, Math.max(1, limite))]
    );
    return (r.rows ?? []).map((raw) => {
      const row = raw as Record<string, unknown>;
      return {
        entradaId: String(row.id),
        numeroOrden: typeof row.numero_orden === "number" ? row.numero_orden : null,
        cliente: String(row.nombre_participante ?? "").trim(),
        cupones: Array.isArray(row.cupones) ? (row.cupones as unknown[]).map(String) : [],
        monto: Number(row.monto_total ?? 0) || 0,
        creadaIso:
          row.created_at instanceof Date
            ? row.created_at.toISOString()
            : String(row.created_at ?? ""),
      };
    });
  } catch {
    /** Sin la lista el POS sigue vendiendo: es una ayuda, no parte de la venta. */
    return [];
  }
}

/**
 * Todas las ventas del vendedor de un día (hora de Paraguay), con búsqueda opcional por
 * comprador, documento, teléfono, número de orden o de boleta. Devuelve `limite` + 1 filas
 * como máximo para que la pantalla sepa si hay más ("Ver más").
 */
export async function getRevendedorVentasDelDia(
  ctx: RevendedorPosContext,
  opts: { fechaYmd: string; q?: string; limite: number }
): Promise<{ ventas: VentaReciente[]; hayMas: boolean; total: number }> {
  const sp = schemaAndPool();
  if (!sp) return { ventas: [], hayMas: false, total: 0 };
  const qtEnt = quoteSchemaTable(sp.schema, "sorteo_entradas");
  const qtCup = quoteSchemaTable(sp.schema, "sorteo_cupones");
  const limite = Math.min(1000, Math.max(1, opts.limite));
  const q = (opts.q ?? "").trim();
  const like = q ? `%${q.replace(/[%_\\]/g, "\\$&")}%` : null;
  try {
    const where = `e.revendedor_id = $1::uuid
          AND e.estado_pago <> 'rechazado'
          AND (e.created_at AT TIME ZONE 'America/Asuncion')::date = $2::date
          AND ($3::text IS NULL OR e.nombre_participante ILIKE $3::text
               OR e.numero_orden::text ILIKE $3::text
               OR COALESCE(e.documento, '') ILIKE $3::text
               OR COALESCE(e.whatsapp_numero, '') ILIKE $3::text
               OR COALESCE(e.telefono_contacto, '') ILIKE $3::text
               OR EXISTS (SELECT 1 FROM ${qtCup} c2
                           WHERE c2.entrada_id = e.id AND c2.numero_cupon::text ILIKE $3::text))`;
    const r = await sp.pool.query(
      `SELECT e.id::text AS id, e.numero_orden, e.nombre_participante, e.monto_total,
              e.created_at,
              COALESCE(
                (SELECT array_agg(c.numero_cupon ORDER BY c.numero_cupon)
                   FROM ${qtCup} c WHERE c.entrada_id = e.id),
                ARRAY[]::text[]
              ) AS cupones,
              COUNT(*) OVER()::int AS total
         FROM ${qtEnt} e
        WHERE ${where}
        ORDER BY e.created_at DESC
        LIMIT $4::int`,
      [ctx.revendedorId, opts.fechaYmd, like, limite]
    );
    const rows = r.rows ?? [];
    const total = Number((rows[0] as Record<string, unknown> | undefined)?.total ?? 0) || 0;
    const ventas = rows.map((raw) => {
      const row = raw as Record<string, unknown>;
      return {
        entradaId: String(row.id),
        numeroOrden: typeof row.numero_orden === "number" ? row.numero_orden : null,
        cliente: String(row.nombre_participante ?? "").trim(),
        cupones: Array.isArray(row.cupones) ? (row.cupones as unknown[]).map(String) : [],
        monto: Number(row.monto_total ?? 0) || 0,
        creadaIso:
          row.created_at instanceof Date
            ? row.created_at.toISOString()
            : String(row.created_at ?? ""),
      };
    });
    return { ventas, hayMas: total > ventas.length, total };
  } catch {
    return { ventas: [], hayMas: false, total: 0 };
  }
}

export async function getRevendedorSaldo(ctx: RevendedorPosContext): Promise<RevendedorSaldo> {
  const sp = schemaAndPool();
  if (!sp) {
    return {
      boletosVendidos: 0,
      cupoRestante: ctx.cupoBoletos,
      saldoARendir: 0,
      totalVentas: 0,
      montoVendido: 0,
      ventasHoy: 0,
      boletosHoy: 0,
      montoHoy: 0,
    };
  }
  const qtEnt = quoteSchemaTable(sp.schema, "sorteo_entradas");
  const qtRen = quoteSchemaTable(sp.schema, "sorteo_revendedor_rendiciones");

  /**
   * Se descarta por 'rechazado', no por 'cancelado'.
   *
   * Ese estado no existe: la tabla solo admite pendiente, pendiente_revision, confirmado y
   * rechazado. El filtro anterior no descartaba nada, asi que una venta anulada le seguia
   * contando al vendedor en la rendicion y en el cupo.
   */
  const vend = await sp.pool.query(
    `SELECT COALESCE(SUM(cantidad_boletos),0)::int AS boletos,
            COUNT(*)::int AS ventas,
            COALESCE(SUM(monto_total),0)::numeric AS monto,
            COALESCE(SUM(monto_total) FILTER (WHERE pago_metodo = 'efectivo'),0)::numeric AS efectivo
       FROM ${qtEnt}
      WHERE revendedor_id = $1::uuid AND estado_pago <> 'rechazado'`,
    [ctx.revendedorId]
  );
  const rend = await sp.pool.query(
    `SELECT COALESCE(SUM(monto),0)::numeric AS rendido FROM ${qtRen} WHERE revendedor_id = $1::uuid`,
    [ctx.revendedorId]
  );
  /** Solo el día de hoy (hora de Paraguay), para el resumen del Punto de venta. */
  const hoy = await sp.pool.query(
    `SELECT COALESCE(SUM(cantidad_boletos),0)::int AS boletos,
            COUNT(*)::int AS ventas,
            COALESCE(SUM(monto_total),0)::numeric AS monto
       FROM ${qtEnt}
      WHERE revendedor_id = $1::uuid AND estado_pago <> 'rechazado'
        AND (created_at AT TIME ZONE 'America/Asuncion')::date
            = (now() AT TIME ZONE 'America/Asuncion')::date`,
    [ctx.revendedorId]
  );
  const boletos = Number(vend.rows?.[0]?.boletos ?? 0) || 0;
  const efectivo = Number(vend.rows?.[0]?.efectivo ?? 0) || 0;
  const rendido = Number(rend.rows?.[0]?.rendido ?? 0) || 0;
  return {
    boletosVendidos: boletos,
    cupoRestante: ctx.cupoBoletos == null ? null : Math.max(0, ctx.cupoBoletos - boletos),
    saldoARendir: Math.max(0, efectivo - rendido),
    totalVentas: Number(vend.rows?.[0]?.ventas ?? 0) || 0,
    montoVendido: Number(vend.rows?.[0]?.monto ?? 0) || 0,
    ventasHoy: Number(hoy.rows?.[0]?.ventas ?? 0) || 0,
    boletosHoy: Number(hoy.rows?.[0]?.boletos ?? 0) || 0,
    montoHoy: Number(hoy.rows?.[0]?.monto ?? 0) || 0,
  };
}
