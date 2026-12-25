/**
 * Ponto de entrada do front: junta tudo.
 *
 * O caminho de uma fala:
 *   contexto mudou → regras deixam? → IA pensa → filtros → ele vem até o mouse
 *   → comenta → oferece (com o vídeo exato) → "Sim"? → faz e narra → volta
 */

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  aoMudarConfig,
  aoMudarNaoPerturbe,
  carregarConfig,
  definirNaoPerturbe,
  lerGostos,
  lerNaoPerturbe,
  salvarGostos,
  type Config,
} from "./config";
import { obterContexto, observarContexto, type Contexto } from "./contexto";
import { encaminharLogs } from "./depuracao";
import { Gostos } from "./gostos";
import { estadoIa, executarAcao, pensar, prepararVisao, procurarVideo, type Acao } from "./ia/cerebro";
import type { RespostaModelo } from "./ia/esquema";
import { artistaDe, filtrar } from "./ia/filtros";
import type { Mudanca } from "./ia/prompt";
import { iniciarClickThrough } from "./janela/clickThrough";
import { posicionarNoCanto } from "./janela/posicao";
import { Visita } from "./janela/visita";
import { Memoria } from "./memoria";
import { assuntoDe, Regras } from "./regras";
import { Balao } from "./ui/balao";
import { Personagem } from "./ui/personagem";

const personagem = new Personagem(document.querySelector<HTMLElement>("#buddy")!);
const balao = new Balao(document.querySelector<HTMLElement>("#balao")!);
const visita = new Visita();

/** Config atual. `let` porque é trocada quando você muda algo nas Configurações. */
let config: Config;

const regras = new Regras(() => ({
  intervaloEntreFalasMs: config.intervalo_entre_falas_seg * 1000,
  silencioAposRecusaMs: config.silencio_apos_recusa_min * 60_000,
}));

/** O que você fez nas últimas horas e o que ele já disse (só na RAM). */
const memoria = new Memoria();
/** O que ele aprendeu sobre você entre sessões (gostos.json). */
let gostos = new Gostos();

/**
 * Marcos de tempo: ao passar destes minutos seguidos no mesmo programa, o
 * Parça tem um motivo para puxar assunto mesmo sem nada mudar na tela.
 * (Ainda passa pelas regras: não perturbe, intervalo, "Agora não".)
 */
const MARCOS_MIN = [45, 90, 150, 240];
const marcosDisparados = new Set<string>();

/** Sem mexer em nada por este tempo (e sem mídia tocando) = você saiu. */
const AUSENTE_SEG = 5 * 60;
/** Só dá "bem de volta" se a saída foi longa de verdade. */
const RETORNO_MIN = 20;
let ausenteDesde: number | null = null;

/** Último contexto recebido (já sem a janela do próprio Parça). */
let contextoAtual: Contexto | null = null;
/**
 * A consulta em andamento (null = nenhuma). Nunca fazemos duas ao mesmo tempo, com
 * uma exceção: se ele estava pensando SOZINHO e você clicou, o seu clique ganha.
 */
let pensando: { manual: boolean } | null = null;
/** true do primeiro balão até a última narração: fala automática não interrompe. */
let conversando = false;
/** Contador de conversas: evita que o fim de uma conversa antiga bagunce a nova. */
let conversaAtual = 0;
let timerEstavel: number | undefined;

const esperar = (ms: number) => new Promise((ok) => window.setTimeout(ok, ms));
const sortear = (opcoes: string[]) => opcoes[Math.floor(Math.random() * opcoes.length)];
/** Tempo para ler com calma, depois que o texto terminou de ser digitado. */
const leitura = (texto: string) => 1_300 + texto.length * 32;

async function iniciar(): Promise<void> {
  encaminharLogs("[buddy]");
  config = await carregarConfig();
  console.log("[buddy] config:", config);
  gostos = new Gostos(await lerGostos());

  await aoMudarConfig((nova) => {
    config = nova;
    void atualizarLed();
  });
  // "Não perturbe" mora no Rust (é o menu da bandeja). Lemos o estado atual e
  // escutamos as mudanças.
  aplicarNaoPerturbe(await lerNaoPerturbe());
  await aoMudarNaoPerturbe(aplicarNaoPerturbe);

  // Vindos da janela de Configurações → Memória.
  await listen("esquecer-memoria", () => {
    memoria.limpar();
    marcosDisparados.clear();
    console.log("[buddy] memória apagada a pedido");
  });
  await listen("gostos-editados", async () => {
    gostos = new Gostos(await lerGostos());
  });

  await posicionarNoCanto();

  await iniciarClickThrough({
    // O balão só é "sólido" enquanto aparece. Quando some, o clique passa por ali.
    solidos: () => (balao.visivel ? [personagem.el, balao.el] : [personagem.el]),
    aoMoverCursor: (x, y) => personagem.olharPara(x, y),
  });

  configurarCliqueEArraste();
  observarContexto({ intervaloMs: () => config.leitura_contexto_seg * 1000, aoLer, aoMudar });

  // Uma vez por minuto: marcos de tempo, gravar gostos novos e conferir o LED.
  window.setInterval(() => {
    verificarMarcos();
    gravarGostos();
    void atualizarLed();
  }, 60_000);

  // CSP (tauri.conf.json): se a política bloquear algo, fica registrado.
  document.addEventListener("securitypolicyviolation", (e) =>
    console.warn(`[buddy] CSP bloqueou ${e.violatedDirective}: ${e.blockedURI}`),
  );

  if (import.meta.env.DEV) {
    // Para depurar no console:  await buddyContexto()  ou  buddyMemoria()
    const w = window as unknown as Record<string, unknown>;
    w.buddyContexto = obterContexto;
    w.buddyMemoria = () => contextoAtual && memoria.resumo(contextoAtual, Date.now());
  }

  if ((await atualizarLed()) === "sem_chave") await pedirChave();
}

async function atualizarLed() {
  const estado = await estadoIa();
  personagem.definirEstado(estado);
  return estado;
}

// ---------------------------------------------------------------- percepção

let ultimaLeitura = 0;

/** A cada leitura (2 s): memória, tempo de música e se você está aí. */
function aoLer(c: Contexto): void {
  const agora = Date.now();
  const passou = Math.min(agora - ultimaLeitura, 60_000);
  const primeira = ultimaLeitura === 0;
  ultimaLeitura = agora;
  const tocando = c.midia?.tocando === true;
  personagem.ouvindo(tocando);

  // Mouse parado com vídeo rolando é você assistindo, não ausente.
  if (c.ocioso_seg >= AUSENTE_SEG && !tocando) {
    ausenteDesde ??= agora - c.ocioso_seg * 1000;
    return; // o tempo longe do PC não conta como "3 h no VS Code"
  }
  memoria.registrarContexto(c, agora);
  if (tocando && !primeira && !c.privado && config.aprender_gostos) gostos.ouviu(artistaDe(c.midia!), passou);

  if (ausenteDesde !== null) {
    const min = Math.round((agora - ausenteDesde) / 60_000);
    ausenteDesde = null;
    if (min >= RETORNO_MIN) {
      contextoAtual = c;
      void conversarAutomatico("retorno", min);
    }
  }
}

function aoMudar(novo: Contexto, anterior: Contexto | null): void {
  contextoAtual = novo;
  console.log("[buddy] contexto mudou:", JSON.stringify(novo));
  // A primeira leitura (ao abrir o app) não é "mudança".
  if (!anterior) return;

  // Cada mudança reinicia o relógio; só pensamos quando parar de mudar.
  window.clearTimeout(timerEstavel);
  // Janela privada (WhatsApp, banco, e-mail...): fica quieto. Nem a música vira
  // assunto enquanto isso.
  if (novo.privado) return;

  const foco = mesmaMidia(novo, anterior) ? "janela" : "midia";
  timerEstavel = window.setTimeout(() => void conversarAutomatico(foco), config.estabilizar_seg * 1000);
}

function mesmaMidia(a: Contexto, b: Contexto): boolean {
  const chave = (c: Contexto) => (c.midia ? `${c.midia.artista}|${c.midia.titulo}` : "");
  return chave(a) === chave(b);
}

function verificarMarcos(): void {
  const c = contextoAtual;
  const app = memoria.minutosNoApp(Date.now());
  if (!c || c.privado || !app) return;

  // A chave inclui o INÍCIO da sessão: se você sair e voltar ao app, os marcos recomeçam.
  const sessao = `${app.processo}@${app.inicio}`;
  const cruzados = MARCOS_MIN.filter((m) => app.min >= m && !marcosDisparados.has(`${sessao}:${m}`));
  if (cruzados.length === 0) return;

  // Marca todos os cruzados (se o PC acordou depois de 3h, não dispara 4 vezes).
  for (const m of cruzados) marcosDisparados.add(`${sessao}:${m}`);
  console.log(`[buddy] marco de tempo: ${app.min} min em ${app.processo}`);
  void conversarAutomatico("tempo");
}

function aplicarNaoPerturbe(ligado: boolean): void {
  const mudou = regras.naoPerturbe !== ligado;
  regras.naoPerturbe = ligado;
  personagem.dormir(ligado);
  if (ligado) {
    window.clearTimeout(timerEstavel);
    conversaAtual++; // corta a conversa que estiver no meio
    conversando = false;
    balao.esconder();
    void visita.voltar();
  } else if (mudou) {
    personagem.humor("feliz", 1000); // acordou: pulinho
  }
  console.log(`[buddy] não perturbe: ${ligado ? "ligado" : "desligado"}`);
}

function gravarGostos(): void {
  if (!config.aprender_gostos || !gostos.mudou) return;
  gostos.mudou = false;
  salvarGostos(gostos.json()).catch((erro) => console.warn("[buddy] não consegui gravar os gostos:", erro));
}

// ---------------------------------------------------------------- conversa

/** Fala automática: passa pelas regras ANTES de gastar um pedido à IA. */
async function conversarAutomatico(foco: "janela" | "midia" | "tempo" | "retorno", minAusente?: number): Promise<void> {
  const c = contextoAtual;
  if (!c || c.privado || pensando || conversando || balao.visivel) return;

  const assunto = assuntoDe(c, foco);
  const motivo =
    ausenteDesde !== null ? "você não está aí"
    : c.tela_cheia ? "tela cheia"
    : regras.motivoParaNaoFalar(assunto, Date.now());
  if (motivo) {
    console.log(`[buddy] não vou falar sobre ${assunto}: ${motivo}`);
    return;
  }
  await conversar({ mudanca: foco, assunto, minAusente });
}

/** Clique (papo) ou segurar (olha a tela): ignora o intervalo, mas não o sono. */
async function conversarPorClique(olhar = false): Promise<void> {
  if (regras.naoPerturbe) {
    await balao.narrar("tô dormindo 😴 dois cliques em mim me acordam", 3_500);
    return;
  }
  if (balao.escrevendo) return;
  const c = contextoAtual;
  if (!c) return;
  await conversar({ mudanca: "clique", assunto: assuntoDe(c, c.midia?.tocando ? "midia" : "janela"), olhar });
}

interface Motivo {
  mudanca: Mudanca;
  assunto: string;
  olhar?: boolean;
  mensagem?: string;
  minAusente?: number;
}

async function conversar(m: Motivo): Promise<void> {
  const c = contextoAtual;
  /** Você pediu (clicou, segurou ou escreveu)? Então merece resposta até para os erros. */
  const manual = m.mudanca === "clique" || m.mudanca === "mensagem";
  if (!c || (pensando && (pensando.manual || !manual))) return;

  if (m.olhar && !config.visao_na_nuvem) {
    await oferecerConfiguracoes("pra eu olhar tua tela, liga isso em Configurações → IA. te levo lá?");
    return;
  }

  const eu = { manual };
  pensando = eu;
  const liberar = () => {
    if (pensando === eu) pensando = null;
  };
  if (manual) conversaAtual++; // substitui o que estiver na tela
  const id = conversaAtual;
  regras.registrarConsulta(Date.now());
  personagem.humor(m.olhar ? "olhando" : "pensando");
  if (manual) balao.pensando();

  try {
    let viu = false;
    if (m.olhar) {
      viu = await prepararVisao();
      if (!viu && !m.mensagem) {
        await balao.dizer("essa janela eu não consigo (ou não devo) olhar 🙈", { duracaoMs: 4_000 });
        return;
      }
    }
    if (m.mensagem) memoria.registrarMensagem("pessoa", m.mensagem, Date.now());

    const tentar = async (comImagem: boolean): Promise<RespostaModelo | null> => {
      const bruta = await pensar(
        {
          contexto: c,
          mudanca: m.mudanca,
          memoria: { ...memoria.resumo(c, Date.now()), min_ausente: m.minAusente },
          gostos: config.aprender_gostos ? gostos.resumo(Date.now()) : null,
          comImagem,
          mensagem: m.mensagem,
        },
        config.personalidade,
      );
      if (!bruta) return null;
      const r = filtrar(bruta, {
        mudanca: m.mudanca,
        midia: c.midia,
        jaRecusou: (consulta) => memoria.jaRecusou(consulta, Date.now()),
      });
      if (typeof r !== "string") return r;
      console.log(`[buddy] descartei (${r}): "${bruta.fala}"`);
      return null;
    };

    let r = await tentar(viu);
    // Você está esperando: se a resposta caiu num filtro, tenta mais uma vez.
    // Na fala automática não: ficar quieto é ótimo.
    if (manual && !r?.falar) r = await tentar(false);

    // Nesses segundos você pode ter ligado o "não perturbe" ou começado outra coisa.
    if (regras.naoPerturbe || id !== conversaAtual) return;
    if (!r?.falar) {
      if (manual) await balao.dizer("hmm… me deu um branco, tenta de novo?", { duracaoMs: 4_000 });
      return;
    }
    regras.registrarFala(Date.now());
    if (m.mensagem) memoria.registrarMensagem("parça", r.fala, Date.now());
    liberar(); // já pensou: daqui em diante é só conversa
    await falar(r, m.assunto, manual);
  } catch (erro) {
    console.warn("[buddy] falha ao consultar a IA:", erro);
    if (manual) await explicarErro(String(erro)); // sozinho, ele só fica quieto
  } finally {
    liberar();
    // Se ninguém tomou o lugar desta conversa, arruma a casa.
    if (id === conversaAtual) {
      balao.esconder();
      personagem.humor("normal");
    }
    void atualizarLed();
  }
}

async function explicarErro(erro: string): Promise<void> {
  if (erro.includes("sem_chave")) return pedirChave();
  personagem.humor("triste");
  await balao.dizer(
    erro.includes("limite")
      ? "gastei minha cota grátis por agora 😅 me chama daqui a um minutinho"
      : "não consegui falar com a IA agora… tua internet tá ok?",
    { duracaoMs: 5_000 },
  );
}

function pedirChave(): Promise<void> {
  return oferecerConfiguracoes("pra eu pensar, preciso de uma chave de IA (é grátis). te mostro onde coloca?");
}

async function oferecerConfiguracoes(texto: string): Promise<void> {
  const r = await balao.perguntar(texto, { detalhe: "⚙ abro as Configurações", duracaoMs: 15_000 });
  if (r === "sim") await invoke("mostrar_configuracoes");
}

// Narrações fixas: aparecem NA HORA do "sim", sem esperar a IA.
const NARRA_PAUSANDO = ["beleza, um segundo, deixa eu pausar isso", "fechou! só vou pausar aqui", "boa, pausando rapidinho"];
const NARRA_ABRINDO = ["bora!", "fechou, já abro", "beleza, um segundo"];
const NARRA_DEPOIS = ["olha esse, acho que vai curtir", "confia, esse é bom", "pronto, aproveita 🎧"];

/**
 * A conversa em si. A ação SÓ roda se a resposta for exatamente "sim", que só
 * existe quando você clica no botão. E a ação executada é a MESMA que estava
 * escrita no balão (fica guardada aqui, não é pedida de novo ao modelo).
 */
async function falar(r: RespostaModelo, assunto: string, manual: boolean): Promise<void> {
  const id = ++conversaAtual;
  const acabou = () => id !== conversaAtual;
  conversando = true;
  const oferta = r.acao?.tipo === "abrir_busca" ? r.acao.consulta : undefined;
  const idFala = memoria.registrarFala(r.pergunta ? `${r.fala} · ${r.pergunta}` : r.fala, Date.now(), oferta);
  const anotou = r.lembrar && config.aprender_gostos;
  if (anotou) {
    gostos.lembrar(r.lembrar);
    gravarGostos();
  }

  try {
    personagem.humor("falando");
    // Começa a achar o vídeo já, enquanto ele anda e comenta: na hora da
    // pergunta o título costuma estar pronto e ninguém espera nada.
    const procura = r.acao ? prepararAcao(r.acao) : null;
    if (!manual && config.perto_do_mouse) await visita.ir();
    if (acabou()) return;

    if (!procura) {
      const duracaoMs = Math.max(config.balao_seg * 1000, leitura(r.fala));
      const fim = await balao.dizer(r.fala, { duracaoMs, detalhe: anotou ? `📝 anotei: ${r.lembrar}` : undefined });
      if (!acabou() && typeof fim === "object") await responder(fim, assunto);
      return;
    }

    // Duas batidas, como gente: primeiro comenta, depois oferece.
    await balao.narrar(r.fala, leitura(r.fala));
    const { acao, oQue } = await procura;
    if (acabou()) return;

    // Abrir vídeo com música tocando = dois sons juntos, então o "sim" pausa antes.
    // O balão AVISA: seu "sim" vale para exatamente o que está escrito.
    const abre = acao.tipo === "abrir_video" || acao.tipo === "abrir_busca";
    const pausar = abre && contextoAtual?.midia?.tocando === true;
    const resposta = await balao.perguntar(r.pergunta, {
      detalhe: pausar ? `⏸ pauso isso e ${oQue}` : oQue,
      duracaoMs: config.balao_seg * 1000,
    });
    console.log("[buddy] sua resposta:", resposta, acao);

    const reacao = resposta === "sim" ? "aceitou" : resposta === "nao" ? "recusou" : resposta === "timeout" ? "ignorou" : "so_falou";
    memoria.registrarReacao(idFala, reacao);
    if (oferta && config.aprender_gostos && (resposta === "sim" || resposta === "nao")) {
      gostos.reagiu(oferta, resposta === "sim", Date.now());
      gravarGostos();
    }
    if (acabou()) return;

    if (typeof resposta === "object") {
      await responder(resposta, assunto);
    } else if (resposta === "sim") {
      personagem.humor("falando");
      if (abre) void balao.narrar(sortear(pausar ? NARRA_PAUSANDO : NARRA_ABRINDO), 4_000);
      try {
        await executarAcao(acao, pausar);
      } catch (erro) {
        console.warn("[buddy] ação falhou:", erro);
        personagem.humor("triste");
        await balao.dizer("ops, não consegui fazer isso 😕", { duracaoMs: 4_000 });
        return;
      }
      personagem.humor("feliz", 1_200);
      if (!abre) return;
      await esperar(2_800); // o navegador abre e o vídeo aparece
      if (!acabou()) await balao.narrar(r.depois || sortear(NARRA_DEPOIS), 3_500);
    } else if (resposta === "nao") {
      // Respeita o "Agora não": este assunto fica bloqueado por um bom tempo.
      regras.registrarRecusa(assunto, Date.now());
      personagem.humor("triste");
      await balao.narrar("de boa 👍", 1_200);
    }
  } finally {
    if (!acabou()) {
      conversando = false;
      personagem.humor("normal");
      void visita.voltar();
    }
  }
}

/** Você escreveu de volta: continua a conversa, de onde ele estiver. */
function responder(r: { disse: string; olhar: boolean }, assunto: string): Promise<void> {
  return conversar({ mudanca: "mensagem", assunto, mensagem: r.disse, olhar: r.olhar });
}

/** Do pedido do modelo para a ação concreta, com o texto exato que vai no balão. */
async function prepararAcao(pedida: NonNullable<RespostaModelo["acao"]>): Promise<{ acao: Acao; oQue: string }> {
  switch (pedida.tipo) {
    case "pausar_midia":
      return { acao: pedida, oQue: "⏸ pauso o que está tocando" };
    case "continuar_midia":
      return { acao: pedida, oQue: "▶ volto a tocar" };
    case "proxima_faixa":
      return { acao: pedida, oQue: "⏭ pulo para a próxima" };
    case "abrir_busca": {
      if (config.destino_sugestoes === "youtube_tocar") {
        const video = await procurarVideo(pedida.consulta);
        if (video) {
          const titulo = video.titulo.length > 60 ? `${video.titulo.slice(0, 59)}…` : video.titulo;
          return {
            acao: { tipo: "abrir_video", id: video.id },
            oQue: `▶ abro "${titulo}"${video.duracao ? ` (${video.duracao})` : ""}`,
          };
        }
      }
      const onde = config.destino_sugestoes === "web" ? "" : " no YouTube";
      return { acao: pedida, oQue: `🔎 busco "${pedida.consulta}"${onde}` };
    }
  }
}

// ---------------------------------------------------------------- gestos

/**
 * Clique e arraste no mesmo elemento: se o mouse andar mais de 4px com o botão
 * apertado, é arraste (move a janela); se soltar antes disso, é clique.
 */
function configurarCliqueEArraste(): void {
  const LIMIAR = 4;
  /** Segurar parado por este tempo = "olha minha tela". */
  const SEGURAR_MS = 700;
  /**
   * Enquanto segura, a mão treme: com 4 px, uma tremidinha virava "arrastar" e
   * cancelava o "olhar" (achado nos logs: o gesto nunca chegava a disparar).
   * Durante a espera do "segurar" toleramos 10 px; depois, arrasto normal.
   */
  const LIMIAR_SEGURANDO = 10;
  let inicio: { x: number; y: number } | null = null;
  let timerSegurar: number | undefined;

  personagem.el.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    inicio = { x: e.screenX, y: e.screenY };
    // Se ficar parado segurando, é o gesto de "olhar a tela". Mexer o mouse
    // (arrastar) ou soltar antes cancela.
    window.clearTimeout(timerSegurar);
    timerSegurar = window.setTimeout(() => {
      timerSegurar = undefined;
      inicio = null; // o mouseup que vier depois não conta como clique
      console.log("[buddy] gesto: segurou → olhar a tela");
      void conversarPorClique(true);
    }, SEGURAR_MS);
  });

  window.addEventListener("mousemove", (e) => {
    if (!inicio) return;
    const limiar = timerSegurar !== undefined ? LIMIAR_SEGURANDO : LIMIAR;
    if (Math.hypot(e.screenX - inicio.x, e.screenY - inicio.y) > limiar) {
      inicio = null;
      window.clearTimeout(timerSegurar);
      timerSegurar = undefined;
      console.log("[buddy] gesto: arrastar");
      // Entrega o arraste para o Windows. Depois disso a página não recebe o
      // mouseup (o sistema "engole"), por isso zeramos `inicio` antes.
      visita.ficarAqui(); // onde você soltar passa a ser o lugar dele
      void getCurrentWindow().startDragging();
    }
  });

  // Clique simples x duplo: o clique simples espera um pouquinho para ver se
  // vem um segundo. Sem essa espera, todo duplo clique também dispararia uma
  // conversa (e uma chamada ao modelo) logo antes de dormir.
  const JANELA_DUPLO_MS = 280;
  let timerClique: number | undefined;

  window.addEventListener("mouseup", () => {
    window.clearTimeout(timerSegurar);
    timerSegurar = undefined;
    if (!inicio) return;
    inicio = null;

    if (timerClique !== undefined) {
      // Segundo clique dentro do prazo: é duplo clique → dorme/acorda.
      window.clearTimeout(timerClique);
      timerClique = undefined;
      void definirNaoPerturbe(!regras.naoPerturbe);
      return;
    }
    timerClique = window.setTimeout(() => {
      timerClique = undefined;
      void conversarPorClique();
    }, JANELA_DUPLO_MS);
  });
}

void iniciar();
