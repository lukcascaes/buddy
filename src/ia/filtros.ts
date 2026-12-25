/**
 * Correções que o CÓDIGO faz na resposta do modelo (já validada pelo zod), para
 * coisas que vimos modelos errarem mesmo com o prompt pedindo o contrário.
 *
 * Função pura (sem Tauri, sem DOM): dá para testar tudo em filtros.test.ts.
 */

import type { Midia } from "../contexto";
import { termos } from "../memoria";
import type { RespostaModelo } from "./esquema";
import type { Mudanca } from "./prompt";

export interface Situacao {
  mudanca: Mudanca;
  midia: Midia | null;
  /** Já recusou/ignorou algo parecido há pouco? */
  jaRecusou: (consulta: string) => boolean;
}

const semAcao = (r: RespostaModelo): RespostaModelo => ({ ...r, acao: null, pergunta: "", depois: "" });

const OFERTA =
  /\b(quer|bora|posso|que tal) (ouvir|escutar|conhecer|ver|explorar|descobrir|testar|que eu|assistir|conferir|colocar|tocar)\b/i;

/** Devolve a resposta corrigida, ou o motivo (texto) de ela ser descartada. */
export function filtrar(r: RespostaModelo, s: Situacao): RespostaModelo | string {
  if (!r.falar) return r;

  // Alguns modelos (qwen) "escorregam" para o chinês no meio da frase.
  if (/[぀-ヿ㐀-鿿가-힯]/.test(r.fala + r.pergunta)) return "outro idioma";

  // Só vale lembrar o que VOCÊ contou. Sem mensagem sua, a única fonte seria o
  // contexto, e aí um título de site poderia plantar uma "memória" falsa.
  if (s.mudanca !== "mensagem") r = { ...r, lembrar: "" };

  // "pausado!" sem ação nenhuma: ele estaria dizendo que fez algo que não fez.
  if (!r.acao && /^(já )?(pausad[oa]|pausei|pulad[oa]|pulei|abert[oa]|abri|coloquei)\b/i.test(r.fala)) return "disse que fez sem fazer";

  // Marco de tempo e "voltei" são para comentar, não para vender vídeo.
  if (s.mudanca === "tempo" || s.mudanca === "retorno") r = semAcao(r);

  // Se você PEDIU ("toca mais Madeon"), as regras de repetição não se aplicam.
  const pediu = s.mudanca === "mensagem";
  if (r.acao?.tipo === "abrir_busca" && !pediu) {
    const { consulta } = r.acao;
    // A fala é só um comentário, então ela continua valendo sem a oferta.
    if (s.midia && mesmoArtista(consulta, s.midia)) r = semAcao(r);
    else if (s.jaRecusou(consulta)) r = semAcao(r);
  }
  // Controlar mídia sem mídia não faz sentido; pular a faixa sem ninguém pedir, também não.
  if (r.acao && r.acao.tipo !== "abrir_busca" && (!s.midia || !pediu)) r = semAcao(r);

  // "Quer ouvir X?" dentro da fala e sem botão: você não teria como aceitar.
  // (Numa conversa dá para responder por texto, então ali é só papo.)
  if (!r.acao && !pediu && OFERTA.test(r.fala)) return "oferta sem ação";
  return r;
}

/**
 * Quem é o artista de verdade? No YouTube o campo "artista" é o CANAL
 * ("Goyo Club"), e o nome certo costuma estar no título: "MADEON - electric mix".
 * Só vale no formato "Artista - Música", com um nome curto antes do traço.
 */
export function artistaDe(m: Pick<Midia, "titulo" | "artista">): string {
  const antes = m.titulo.split(/\s[-–—]\s/)[0].trim();
  const formatoMusica = antes !== m.titulo.trim() && antes.split(/\s+/).length <= 4;
  return formatoMusica ? antes : m.artista;
}

/** A sugestão é do artista que já está tocando? (Descobrir coisa nova é a graça.) */
export function mesmoArtista(consulta: string, m: Pick<Midia, "titulo" | "artista">): boolean {
  const nova = termos(consulta);
  return [m.artista, artistaDe(m)].some((n) => [...termos(n)].some((t) => nova.has(t)));
}
