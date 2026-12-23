/**
 * Bloqueo de participantes: comparación de números y candado de compra.
 *
 * Lo que importa: el mismo número escrito de tres formas distintas tiene que resolver al mismo
 * bloqueo. Meta manda `595981224749`, el ERP lo carga a mano como `0981224749` y el vendedor a
 * veces escribe `981224749`. Si la comparación fuera literal, bloquear una forma dejaría las
 * otras dos libres y la persona seguiría comprando.
 *
 * Correr con: npx tsx --conditions=react-server scripts/qa-participante-bloqueo.ts
 */
import {
  normalizeWaPhone,
  paraguayNationalSignificantDigits,
  paraguayPhoneMatchVariants,
} from "@/lib/chat/wa-phone";
import { isParticipanteBloqueado } from "@/lib/sorteos/participante-bloqueo";

let fallas = 0;
const chequear = (n: string, ok: boolean, d?: unknown) => {
  if (ok) console.log("  ok   " + n);
  else {
    fallas++;
    console.log("  FALLA " + n, d ?? "");
  }
};

const FORMAS = ["595981224749", "0981224749", "981224749", "+595 981 224-749"];

console.log("\nEl mismo número, escrito de cualquier forma");
{
  const nacionales = FORMAS.map((f) => paraguayNationalSignificantDigits(f));
  chequear("todas resuelven al mismo número", new Set(nacionales).size === 1, nacionales);
  chequear("y ese número es el nacional sin 595 ni 0", nacionales[0] === "981224749", nacionales[0]);

  for (const f of FORMAS) {
    const v = paraguayPhoneMatchVariants(f);
    chequear(
      `«${f}» busca también las otras formas`,
      v.includes("981224749") && v.includes("0981224749") && v.includes("595981224749"),
      v
    );
  }
}

console.log("\nNúmeros que no sirven");
{
  chequear("vacío", paraguayPhoneMatchVariants("").length === 0);
  chequear("solo letras", paraguayPhoneMatchVariants("hola").length === 0);
  chequear("solo el código de país", paraguayPhoneMatchVariants("595").length === 0);
  chequear("solo ceros", paraguayPhoneMatchVariants("000").length === 0);
  chequear("deja solo dígitos", normalizeWaPhone("+595 (981) 224-749") === "595981224749");
}

console.log("\nUn extranjero no se confunde con un paraguayo");
{
  const arg = paraguayNationalSignificantDigits("5491123456789");
  chequear("el argentino queda como está", arg === "5491123456789", arg);
  chequear(
    "y no coincide con el paraguayo",
    !paraguayPhoneMatchVariants("5491123456789").includes("981224749")
  );
}

async function main() {
  console.log("\nEl candado falla abierto: sin base, nadie queda trabado");
  {
    /** Sin pool ni Supabase configurados, consultar la tabla falla: no puede frenar una venta. */
    const bloqueado = await isParticipanteBloqueado(
      "3648b53f-eb6e-413a-994a-a86d7d306aa9",
      "mggroup",
      "595981224749"
    );
    chequear("una compra legítima no se frena por un error de infraestructura", bloqueado === false);

    chequear(
      "un número inválido tampoco bloquea",
      (await isParticipanteBloqueado("3648b53f-eb6e-413a-994a-a86d7d306aa9", "mggroup", "")) === false
    );
  }

  console.log(fallas === 0 ? "\nTodo bien.\n" : `\n${fallas} falla(s).\n`);
}

void main().then(() => process.exit(fallas === 0 ? 0 : 1));
