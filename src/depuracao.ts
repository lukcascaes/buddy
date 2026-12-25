/**
 * Depuração (só em modo dev): manda as linhas de log e os ERROS de JavaScript
 * de uma janela para o terminal do `npm run tauri dev`, via comando log_front.
 *
 * Por quê: o console de cada janela do Tauri só aparece com o DevTools aberto.
 * Foi assim (lendo o terminal) que achamos o bug do "me deu um branco", e a
 * janela de Configurações precisou do mesmo quando "salvar a chave" falhava
 * sem mostrar nada.
 */

import { invoke } from "@tauri-apps/api/core";

export function encaminharLogs(prefixo: string): void {
  if (!import.meta.env.DEV) return;

  const enviar = (linha: string) => void invoke("log_front", { linha }).catch(() => {});
  const texto = (args: unknown[]) =>
    args.map((a) => (typeof a === "string" ? a : a instanceof Error ? a.message : JSON.stringify(a))).join(" ");

  for (const nivel of ["log", "warn", "error"] as const) {
    const original = console[nivel].bind(console);
    console[nivel] = (...args: unknown[]) => {
      original(...args);
      if (typeof args[0] === "string" && args[0].startsWith(prefixo)) enviar(texto(args));
    };
  }
  // Erros que ninguém tratou (exceções e Promises rejeitadas).
  window.addEventListener("error", (e) => enviar(`${prefixo} ERRO: ${e.message} (${e.filename}:${e.lineno})`));
  window.addEventListener("unhandledrejection", (e) => enviar(`${prefixo} ERRO (promise): ${String(e.reason)}`));
}
