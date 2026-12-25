/**
 * O "contrato" da resposta do modelo, escrito com zod.
 *
 * zod descreve o formato esperado e valida dados em tempo de execução.
 * O TypeScript sozinho NÃO faz isso: os tipos somem quando o código vira JS,
 * então `JSON.parse(texto) as RespostaModelo` seria só uma promessa sem garantia.
 * Saída de modelo de IA é o exemplo perfeito de dado em que não se confia.
 *
 * Este mesmo esquema é convertido em JSON Schema e mandado para a API, que o usa
 * para forçar o formato na geração. Uma fonte de verdade, dois usos.
 *
 * A ORDEM dos campos importa: o modelo escreve de cima para baixo, então ele
 * comenta (fala), decide o que oferecer (acao) e só então escreve a pergunta.
 */

import { z } from "zod";

/** As únicas ações que o modelo pode PEDIR. Qualquer outro "tipo" falha na validação. */
const TIPOS = ["nenhuma", "abrir_busca", "pausar_midia", "continuar_midia", "proxima_faixa"] as const;

/**
 * Formato "achatado" (sem união de objetos): modelos pequenos erram menos assim,
 * e nem toda API aceita `anyOf` no esquema.
 */
const Bruta = z.object({
  falar: z.boolean(),
  fala: z.string().trim().max(400),
  acao: z.enum(TIPOS),
  /** Só para "abrir_busca". */
  consulta: z.string().trim().max(100),
  /** A oferta, que aparece com os botões. Só existe se houver ação. */
  pergunta: z.string().trim().max(200),
  /** O que dizer depois que a sugestão abrir ("esse aqui é clássico"). */
  depois: z.string().trim().max(140),
  /** Um fato que você CONTOU e vale lembrar ("prefere jogar à noite"). */
  lembrar: z.string().trim().max(140),
});

export type AcaoModelo =
  | { tipo: "abrir_busca"; consulta: string }
  | { tipo: "pausar_midia" }
  | { tipo: "continuar_midia" }
  | { tipo: "proxima_faixa" };

export interface RespostaModelo {
  falar: boolean;
  fala: string;
  /** null quando não há nada a oferecer (e aí `pergunta` também é vazia). */
  acao: AcaoModelo | null;
  pergunta: string;
  depois: string;
  lembrar: string;
}

/** JSON Schema mandado para a API. */
export const formatoResposta = z.toJSONSchema(Bruta);

/**
 * Converte o texto cru do modelo em uma resposta válida, ou `null`.
 * Regra do projeto: resposta inválida é ignorada EM SILÊNCIO (só log no console).
 */
export function interpretarResposta(texto: string): RespostaModelo | null {
  let json: unknown;
  try {
    // Alguns modelos embrulham o JSON em ```json ... ``` mesmo pedindo para não.
    json = JSON.parse(texto.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    console.warn("[buddy] modelo devolveu algo que não é JSON:", texto);
    return null;
  }

  // Campo de texto ausente ou null conta como vazio: não vale jogar fora uma fala
  // boa só porque o modelo pulou o "lembrar". `falar` e `fala` continuam obrigatórios.
  if (json && typeof json === "object" && !Array.isArray(json)) {
    const o = json as Record<string, unknown>;
    o.acao ??= "nenhuma";
    for (const campo of ["consulta", "pergunta", "depois", "lembrar"]) o[campo] ??= "";
  }

  const r = Bruta.safeParse(json);
  if (!r.success) {
    console.warn("[buddy] JSON do modelo fora do formato:", z.prettifyError(r.error), json);
    return null;
  }
  const { falar, fala, consulta, pergunta, depois, lembrar } = r.data;
  if (falar && !fala) return null;

  let acao: AcaoModelo | null = null;
  if (falar && r.data.acao === "abrir_busca") {
    acao = consulta.length >= 2 ? { tipo: "abrir_busca", consulta } : null;
  } else if (falar && r.data.acao !== "nenhuma" && r.data.acao !== "abrir_busca") {
    acao = { tipo: r.data.acao };
  }
  // Pergunta sem ação não teria o que fazer no "sim": some com ela.
  // Ação sem pergunta também não vale: você precisa ser perguntado.
  if (!pergunta) acao = null;
  return { falar, fala, acao, pergunta: acao ? pergunta : "", depois: acao ? depois : "", lembrar };
}
