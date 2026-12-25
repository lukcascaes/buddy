/**
 * Ponte com os comandos Rust de IA e de ações.
 * Aqui não há regra de "quando falar" (isso fica no main.ts):
 * só "pergunte ao modelo e me devolva algo VALIDADO".
 */

import { invoke } from "@tauri-apps/api/core";
import { formatoResposta, interpretarResposta, type RespostaModelo } from "./esquema";
import { montarPrompt, montarSistema, type Pedido, type Personalidade } from "./prompt";

/**
 * Pergunta ao modelo o que dizer.
 * - Erro de rede/limite/chave → lança exceção (quem chamou decide se avisa você).
 * - Resposta fora do formato → devolve null (ignorada em silêncio, com log).
 */
export async function pensar(pedido: Pedido, personalidade: Personalidade): Promise<RespostaModelo | null> {
  const inicio = performance.now();
  const texto = await invoke<string>("ask_llm", {
    sistema: montarSistema(personalidade),
    prompt: montarPrompt(pedido),
    formato: formatoResposta,
    usarImagem: pedido.comImagem ?? false,
  });
  console.log(`[buddy] modelo respondeu em ${Math.round(performance.now() - inicio)} ms:`, texto);
  return interpretarResposta(texto);
}

/** O que o Rust sabe executar (enum fechado em acoes.rs, validado de novo lá). */
export type Acao =
  | { tipo: "abrir_busca"; consulta: string }
  | { tipo: "abrir_video"; id: string }
  | { tipo: "pausar_midia" }
  | { tipo: "continuar_midia" }
  | { tipo: "proxima_faixa" };

export function executarAcao(acao: Acao, pausar: boolean): Promise<void> {
  return invoke("executar_acao", { acao, pausar });
}

export interface Video {
  id: string;
  titulo: string;
  duracao: string;
  views: number;
}

/** O melhor vídeo para a busca, ou null (sem internet, nada parecido...). Nunca lança. */
export async function procurarVideo(consulta: string): Promise<Video | null> {
  try {
    return await invoke<Video | null>("procurar_video", { consulta });
  } catch (erro) {
    console.warn("[buddy] não consegui procurar o vídeo:", erro);
    return null;
  }
}

/** "ok" | "sem_chave" | "falhou" (não faz pedido nenhum, ver ia.rs). */
export function estadoIa(): Promise<"ok" | "sem_chave" | "falhou"> {
  return invoke("estado_ia");
}

/**
 * Visão: pede ao Rust um print da janela em que você está. A imagem fica
 * guardada NO RUST para o próximo pensar(); aqui só sabemos se deu certo (não dá
 * se a janela for privada, estiver minimizada ou a visão estiver desligada).
 */
export async function prepararVisao(): Promise<boolean> {
  try {
    return await invoke<boolean>("preparar_visao");
  } catch (erro) {
    console.warn("[buddy] visão falhou:", erro);
    return false;
  }
}
