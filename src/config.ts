/**
 * Config lida pelo Rust (src-tauri/src/config.rs) a partir de
 * %APPDATA%\com.buddy.desktop\config.toml. O front só LÊ.
 *
 * As chaves ficam em snake_case porque é assim que o Rust/serde as manda.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type Provedor = "groq" | "gemini";

export interface Config {
  /** Quem responde primeiro; o outro cobre. */
  provedor: Provedor;
  modelo_groq: string;
  modelo_gemini: string;
  /** Pode olhar a tela (print) quando você pede. */
  visao_na_nuvem: boolean;
  personalidade: "amigo" | "zoeiro" | "calmo";
  perto_do_mouse: boolean;
  aprender_gostos: boolean;
  buscador: string;
  /** O que o "Sim" faz com a sugestão. */
  destino_sugestoes: "youtube_tocar" | "youtube_busca" | "web";
  intervalo_entre_falas_seg: number;
  silencio_apos_recusa_min: number;
  estabilizar_seg: number;
  leitura_contexto_seg: number;
  balao_seg: number;
  /** ALÉM da lista embutida no Rust (privacidade.rs), que não pode ser removida. */
  apps_ignorados: string[];
  titulos_ignorados: string[];
}

export function carregarConfig(): Promise<Config> {
  return invoke<Config>("get_config");
}

/** Chamado sempre que a config muda (salva pela janela ou recarregada do arquivo). */
export function aoMudarConfig(cb: (c: Config) => void): Promise<() => void> {
  return listen<Config>("config-alterada", (e) => cb(e.payload));
}

export function lerNaoPerturbe(): Promise<boolean> {
  return invoke<boolean>("get_nao_perturbe");
}

/**
 * Liga/desliga o "não perturbe" (usado pelo duplo clique). O Rust atualiza o
 * menu da bandeja e devolve o evento "nao-perturbe", então quem reage é sempre
 * o mesmo código, venha a mudança do menu ou do duplo clique.
 */
export function definirNaoPerturbe(ligado: boolean): Promise<void> {
  return invoke("set_nao_perturbe", { ligado });
}

export function aoMudarNaoPerturbe(cb: (ligado: boolean) => void): Promise<() => void> {
  return listen<boolean>("nao-perturbe", (e) => cb(e.payload));
}

// ---- Usado pela janela de Configurações ----

/** Salva e devolve a config COMO FICOU (o Rust pode ter corrigido valores). */
export function salvarConfig(nova: Config): Promise<Config> {
  return invoke<Config>("salvar_config", { nova });
}

export function recarregarConfig(): Promise<Config> {
  return invoke<Config>("recarregar_config");
}

export function abrirArquivoConfig(): Promise<void> {
  return invoke("abrir_arquivo_config");
}

export interface ListasFixas {
  apps: string[];
  titulos: string[];
}

/** O que o Parça ignora SEMPRE (embutido no Rust, só leitura). */
export function listasPrivacidade(): Promise<ListasFixas> {
  return invoke<ListasFixas>("listas_privacidade");
}

// ---- IA na nuvem ----

/** Guarda a chave no cofre do Windows. A chave nunca volta para o front. */
export function salvarChave(provedor: Provedor, chave: string): Promise<void> {
  return invoke("salvar_chave", { provedor, chave });
}

export function apagarChave(provedor: Provedor): Promise<void> {
  return invoke("apagar_chave", { provedor });
}

/** Só SE existe chave para cada provedor (nunca o valor). */
export function chavesConfiguradas(): Promise<{ groq: boolean; gemini: boolean }> {
  return invoke("chaves_configuradas");
}

export function listarModelosNuvem(provedor: Provedor): Promise<string[]> {
  return invoke<string[]>("listar_modelos_nuvem", { provedor });
}

export interface Limites {
  pedidos_restantes: number | null;
  pedidos_limite: number | null;
  tokens_restantes: number | null;
  tokens_limite: number | null;
  renova_pedidos: string | null;
  renova_tokens: string | null;
}
export interface UsoProvedor {
  dia: string;
  pedidos: number;
  tokens_entrada: number;
  tokens_saida: number;
  limites_atingidos: number;
  limites: Limites | null;
}

/** Uso de hoje (contado pelo Parça) e o último limite informado (só o Groq informa). */
export function usoNuvem(): Promise<{ groq: UsoProvedor; gemini: UsoProvedor }> {
  return invoke("uso_nuvem");
}

// ---- Gostos (gostos.json) e início com o Windows ----

export function lerGostos(): Promise<string> {
  return invoke<string>("ler_gostos");
}

export function salvarGostos(json: string): Promise<void> {
  return invoke("salvar_gostos", { json });
}

export function iniciaComWindows(): Promise<boolean> {
  return invoke<boolean>("inicia_com_windows");
}

export function definirInicioComWindows(ligado: boolean): Promise<void> {
  return invoke("definir_inicio_com_windows", { ligado });
}
