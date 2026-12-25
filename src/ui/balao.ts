import { invoke } from "@tauri-apps/api/core";

/**
 * Balão de fala.
 *
 * A API é baseada em Promise para o fluxo ficar legível nas próximas fases:
 *
 *   const resposta = await balao.perguntar("Quer algo parecido?");
 *   if (resposta === "sim") executarAcao(...);
 *
 * Ou seja: a ação SÓ acontece depois de um clique explícito em "Sim".
 * "timeout" (sumiu sozinho) e "nao" nunca disparam ação.
 */

/** `{ disse }` = você escreveu uma resposta em vez de clicar num botão. */
export type Resposta = "sim" | "nao" | "timeout" | { disse: string; olhar: boolean };

export interface OpcoesBalao {
  /** Mostra os botões Sim / Agora não. */
  pergunta: boolean;
  /** Tempo até o balão sumir sozinho. Pausa enquanto o mouse está em cima. */
  duracaoMs: number;
  /** Linha pequena abaixo da fala, ex.: "🔎 artistas parecidos com X". */
  detalhe?: string;
  /** Sem nenhum botão (narração: "beleza, um segundo…"). Some sozinho. */
  semBotoes?: boolean;
}

/** Velocidade da digitação. ~80 caracteres ≈ 1,3 s, ritmo de chat. */
const MS_POR_LETRA = 16;

const PADRAO: OpcoesBalao = { pergunta: true, duracaoMs: 12_000 };

export class Balao {
  readonly el: HTMLElement;
  private texto: HTMLElement;
  private detalhe: HTMLElement;
  private btnSim: HTMLButtonElement;
  private btnNao: HTMLButtonElement;
  private barra: HTMLElement;
  private botoes: HTMLElement;
  private btnResponder: HTMLButtonElement;
  private form: HTMLFormElement;
  private campo: HTMLInputElement;
  private btnOlhar: HTMLButtonElement;
  /** Muda a cada balão novo: a digitação de um balão antigo para sozinha. */
  private geracao = 0;

  /** Função que finaliza a pergunta atual (resolve a Promise pendente). */
  private finalizar: ((r: Resposta) => void) | null = null;

  constructor(el: HTMLElement) {
    this.el = el;
    this.texto = el.querySelector("#balao-texto")!;
    this.detalhe = el.querySelector("#balao-detalhe")!;
    this.btnSim = el.querySelector("#btn-sim")!;
    this.btnNao = el.querySelector("#btn-nao")!;
    this.barra = el.querySelector("#balao-barra")!;
    this.botoes = el.querySelector(".balao-botoes")!;

    this.btnResponder = el.querySelector("#btn-responder")!;
    this.form = el.querySelector("#balao-form")!;
    this.campo = el.querySelector("#balao-campo")!;
    this.btnOlhar = el.querySelector("#btn-olhar")!;

    this.btnResponder.addEventListener("click", () => this.abrirTeclado());
    this.form.addEventListener("submit", (e) => {
      e.preventDefault();
      const disse = this.campo.value.trim();
      const olhar = this.btnOlhar.getAttribute("aria-pressed") === "true";
      // Só com o olho ligado e nada escrito: "o que você acha disto?"
      if (disse || olhar) this.finalizar?.({ disse: disse || "o que você acha disso na minha tela?", olhar });
    });
    this.btnOlhar.addEventListener("click", () => {
      const ligado = this.btnOlhar.getAttribute("aria-pressed") === "true";
      this.btnOlhar.setAttribute("aria-pressed", String(!ligado));
      this.campo.focus();
    });
    this.campo.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.finalizar?.("timeout");
    });
    // Clicou fora sem ter escrito nada: desistiu. Se escreveu, o texto espera.
    window.addEventListener("blur", () => {
      if (this.escrevendo && !this.campo.value.trim()) this.finalizar?.("timeout");
    });

    this.btnSim.addEventListener("click", () => this.finalizar?.("sim"));
    this.btnNao.addEventListener("click", () => this.finalizar?.("nao"));
    // Quando a animação da barrinha termina, o tempo acabou.
    this.barra.addEventListener("animationend", () => this.finalizar?.("timeout"));
  }

  get visivel(): boolean {
    return this.el.classList.contains("visivel");
  }

  get escrevendo(): boolean {
    return !this.form.hidden;
  }

  /** Três pontinhos pulando: resposta IMEDIATA ao clique, enquanto a IA pensa. */
  pensando(): void {
    void this.mostrar("", { pergunta: false, semBotoes: true, duracaoMs: 45_000 });
    this.el.classList.add("pontinhos");
  }

  /** A caixinha de escrever. O relógio de sumir para enquanto ela está aberta. */
  private abrirTeclado(): void {
    this.el.classList.remove("contando");
    this.botoes.hidden = true;
    this.form.hidden = false;
    this.campo.value = "";
    this.btnOlhar.setAttribute("aria-pressed", "false");
    // A janela do Parça normalmente não aceita foco (ver captura.rs::teclado).
    void invoke("teclado", { ligado: true })
      .catch((erro) => console.warn("[buddy] não consegui ligar o teclado:", erro))
      .then(() => this.campo.focus());
  }

  private fecharTeclado(): void {
    if (!this.escrevendo) return;
    this.form.hidden = true;
    this.campo.blur();
    void invoke("teclado", { ligado: false }).catch(() => {});
  }

  /** Mostra uma pergunta com Sim / Agora não e espera a resposta. */
  perguntar(texto: string, opcoes: Partial<OpcoesBalao> = {}): Promise<Resposta> {
    return this.mostrar(texto, { ...PADRAO, ...opcoes, pergunta: true });
  }

  /** Narração curta, sem botões (ex.: "beleza, vou pausar isso"). */
  narrar(texto: string, duracaoMs = 3_500): Promise<Resposta> {
    return this.mostrar(texto, { ...PADRAO, duracaoMs, pergunta: false, semBotoes: true });
  }

  /** Mostra uma fala simples, só com o botão de responder. */
  dizer(texto: string, opcoes: Partial<OpcoesBalao> = {}): Promise<Resposta> {
    return this.mostrar(texto, { ...PADRAO, duracaoMs: 7_000, ...opcoes, pergunta: false });
  }

  /** Esconde o balão (conta como "timeout" se havia uma pergunta pendente). */
  esconder(): void {
    this.finalizar?.("timeout");
  }

  private mostrar(texto: string, op: OpcoesBalao): Promise<Resposta> {
    // Se já havia algo na tela, encerra a pergunta anterior sem ação.
    this.finalizar?.("timeout");
    const minha = ++this.geracao;

    // Começa vazio: o texto vai sendo "digitado". Botões e detalhe só aparecem
    // no fim, para ninguém clicar em "sim" antes de ler a pergunta inteira.
    this.texto.textContent = "";
    this.detalhe.textContent = op.detalhe ?? "";
    this.detalhe.hidden = true;
    this.botoes.hidden = true;
    this.btnSim.hidden = !op.pergunta;
    this.btnNao.textContent = "agora não";
    this.btnNao.hidden = !op.pergunta;

    this.el.style.setProperty("--duracao", `${op.duracaoMs}ms`);
    this.el.classList.remove("contando", "pontinhos");
    this.el.classList.toggle("narrando", !!op.semBotoes);
    this.el.classList.add("visivel");
    this.el.setAttribute("aria-hidden", "false");

    const promessa = new Promise<Resposta>((resolve) => {
      this.finalizar = (r) => {
        this.finalizar = null;
        this.geracao++; // interrompe a digitação, se ainda estiver rolando
        this.fecharTeclado();
        this.el.classList.remove("visivel", "contando");
        this.el.setAttribute("aria-hidden", "true");
        // Num balão sem pergunta não existe "sim" a nenhuma ação.
        resolve(op.pergunta || typeof r === "object" ? r : "timeout");
      };
    });

    void this.digitar(texto, minha).then((terminou) => {
      if (!terminou) return;
      this.detalhe.hidden = !op.detalhe;
      this.botoes.hidden = !!op.semBotoes;
      // Só agora o relógio de sumir começa: o tempo de leitura não conta a digitação.
      // (remover, forçar o navegador a perceber com offsetWidth e pôr de novo
      // reinicia a animação da barra)
      void this.el.offsetWidth;
      this.el.classList.add("contando");
    });

    return promessa;
  }

  /**
   * Escreve o texto aos poucos. Devolve false se outro balão tomou o lugar no meio.
   * SEGURANÇA: textContent, NUNCA innerHTML. O texto vem do modelo de IA, que lê
   * títulos de janela (que qualquer site pode controlar). Com innerHTML, um título
   * tipo "<img src=x onerror=...>" viraria código rodando aqui.
   */
  private async digitar(texto: string, minha: number): Promise<boolean> {
    // Quem desativou animações no Windows vê o texto inteiro de uma vez.
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      this.texto.textContent = texto;
      return minha === this.geracao;
    }
    // Array.from separa por caractere de verdade (um emoji não vira 2 pedaços).
    const letras = Array.from(texto);
    for (let i = 1; i <= letras.length; i++) {
      if (minha !== this.geracao) return false;
      this.texto.textContent = letras.slice(0, i).join("");
      await new Promise((ok) => window.setTimeout(ok, MS_POR_LETRA));
    }
    return minha === this.geracao;
  }
}
