/**
 * Janela de Configurações.
 *
 * Fluxo: cada mudança é salva NA HORA (sem botão "Salvar"). O Rust valida,
 * grava o config.toml e avisa todas as janelas com o evento "config-alterada";
 * o Parça aplica sem reiniciar.
 *
 * Esta janela tem permissões mínimas (capabilities/config.json): ela não
 * consegue mexer em janelas, nem fazer requisições de rede, nem nada além de
 * chamar os comandos do app, que validam tudo do lado do Rust.
 */

import { emit } from "@tauri-apps/api/event";
import {
  apagarChave,
  chavesConfiguradas,
  listarModelosNuvem,
  usoNuvem,
  salvarChave,
  abrirArquivoConfig,
  aoMudarConfig,
  aoMudarNaoPerturbe,
  carregarConfig,
  definirNaoPerturbe,
  lerNaoPerturbe,
  listasPrivacidade,
  recarregarConfig,
  salvarConfig,
  definirInicioComWindows,
  iniciaComWindows,
  lerGostos,
  salvarGostos,
  type Config,
  type Provedor,
} from "../config";
import { Gostos } from "../gostos";
import { estadoIa } from "../ia/cerebro";
import { encaminharLogs } from "../depuracao";

encaminharLogs("[config]");

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

let config: Config;

// ---------------------------------------------------------------- navegação

function irPara(tela: string): void {
  document.querySelectorAll<HTMLElement>(".tela").forEach((t) => {
    t.hidden = t.id !== `tela-${tela}`;
  });
  if (tela === "ia") for (const p of PROVEDORES) void carregarProvedor(p);
  if (tela === "memoria") void desenharGostos();
}

document.querySelectorAll<HTMLElement>("[data-ir]").forEach((b) =>
  b.addEventListener("click", () => irPara(b.dataset.ir!)),
);
document.querySelectorAll(".voltar").forEach((b) => b.addEventListener("click", () => irPara("inicio")));
// Esc volta para o início (atalho comum em telas de configuração).
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") irPara("inicio");
});

// ---------------------------------------------------------------- salvar

let timerToast: number | undefined;
function avisar(texto: string): void {
  const t = $("#toast");
  t.textContent = texto;
  t.classList.add("visivel");
  window.clearTimeout(timerToast);
  timerToast = window.setTimeout(() => t.classList.remove("visivel"), 1400);
}

/** Salva só o que mudou (o resto da config vai igual). */
async function salvar(mudanca: Partial<Config>): Promise<void> {
  try {
    config = await salvarConfig({ ...config, ...mudanca });
    desenhar();
    avisar("Salvo");
  } catch (erro) {
    console.warn("[config] erro ao salvar a config:", String(erro));
    avisar("Não consegui salvar 😕");
  }
}

// ---------------------------------------------------------------- desenhar

const PROVEDORES: Provedor[] = ["gemini", "groq"];
const NOMES_PROVEDOR: Record<Provedor, string> = { gemini: "Gemini", groq: "Groq" };
const NOMES_JEITO: Record<Config["personalidade"], string> = { amigo: "Amigo", zoeiro: "Zoeiro", calmo: "Calmo" };
const modeloDe = (p: Provedor) => (p === "gemini" ? config.modelo_gemini : config.modelo_groq);
/** Um pedaço do cartão de um provedor (Gemini ou Groq) na tela de IA. */
const parte = <T extends HTMLElement = HTMLElement>(p: Provedor, sel: string) =>
  $<T>(`[data-provedor="${p}"] ${sel}`);

const NOMES_DESTINO: Record<string, string> = {
  youtube_tocar: "Tocar no YouTube",
  youtube_busca: "Buscar no YouTube",
  web: "Buscar na web",
};

function formatarIntervalo(seg: number): string {
  if (seg < 60) return `${seg} s`;
  if (seg < 3600) return `a cada ${Math.round(seg / 60)} min`;
  return `a cada ${Math.round(seg / 3600)} h`;
}

/** Atualiza a tela inteira a partir de `config`. */
function desenhar(): void {
  const extras = config.apps_ignorados.length + config.titulos_ignorados.length;
  $("#valor-visao").textContent = extras ? `${extras} escondido${extras > 1 ? "s" : ""} por você` : "Padrão";
  $("#valor-ia").textContent = NOMES_PROVEDOR[config.provedor];
  $("#valor-jeito").textContent = NOMES_JEITO[config.personalidade];
  $("#valor-memoria").textContent = config.aprender_gostos ? "Aprendendo" : "Só de hoje";
  for (const p of PROVEDORES) {
    const principal = p === config.provedor;
    parte(p, "[data-selo]").textContent = principal ? "responde primeiro" : "reserva";
    parte(p, "[data-selo]").classList.toggle("principal", principal);
    parte(p, "[data-principal]").hidden = principal;
  }
  $<HTMLSelectElement>("#personalidade").value = config.personalidade;
  $<HTMLInputElement>("#perto").checked = config.perto_do_mouse;
  $<HTMLInputElement>("#aprender").checked = config.aprender_gostos;
  $("#valor-frequencia").textContent = formatarIntervalo(config.intervalo_entre_falas_seg);
  $("#valor-sugestoes").textContent = NOMES_DESTINO[config.destino_sugestoes] ?? "";
  $<HTMLSelectElement>("#destino").value = config.destino_sugestoes;
  $<HTMLInputElement>("#visao").checked = config.visao_na_nuvem;

  desenharLista("#lista-apps", config.apps_ignorados, (resto) => salvar({ apps_ignorados: resto }));
  desenharLista("#lista-titulos", config.titulos_ignorados, (resto) => salvar({ titulos_ignorados: resto }));

  selecionar("#intervalo", config.intervalo_entre_falas_seg);
  selecionar("#silencio", config.silencio_apos_recusa_min);
  selecionar("#balao", config.balao_seg);
}

/**
 * Coloca o valor no <select>. Se o valor veio do arquivo e não é uma das
 * opções (ex.: você pôs 240 no .toml), criamos a opção, para não mentir na tela.
 */
function selecionar(sel: string, valor: number): void {
  const s = $<HTMLSelectElement>(sel);
  if (![...s.options].some((o) => o.value === String(valor))) {
    s.add(new Option(`${valor} (do arquivo)`, String(valor)));
  }
  s.value = String(valor);
}

/** Chips com "×" para remover. textContent: o nome vem de você, mas nunca vira HTML. */
function desenharLista(sel: string, itens: string[], aoRemover: (resto: string[]) => void): void {
  const ul = $(sel);
  ul.replaceChildren();
  if (itens.length === 0) {
    const li = document.createElement("li");
    li.className = "vazio";
    li.textContent = "Nenhum.";
    ul.append(li);
    return;
  }
  for (const item of itens) {
    const li = document.createElement("li");
    li.textContent = item;
    const x = document.createElement("button");
    x.type = "button";
    x.textContent = "×";
    x.title = `Remover ${item}`;
    x.addEventListener("click", () => aoRemover(itens.filter((i) => i !== item)));
    li.append(x);
    ul.append(li);
  }
}

function chips(sel: string, itens: string[]): void {
  const ul = $(sel);
  ul.replaceChildren(
    ...itens.map((i) => {
      const li = document.createElement("li");
      li.textContent = i;
      return li;
    }),
  );
}

// ---------------------------------------------------------------- formulários

function ligarFormulario(sel: string, campo: "apps_ignorados" | "titulos_ignorados"): void {
  const form = $<HTMLFormElement>(sel);
  form.addEventListener("submit", (e) => {
    e.preventDefault(); // sem isso o form recarregaria a página
    const input = form.elements.namedItem("item") as HTMLInputElement;
    const valor = input.value.trim();
    if (!valor) return;
    input.value = "";
    void salvar({ [campo]: [...config[campo], valor] });
  });
}

ligarFormulario("#form-apps", "apps_ignorados");
ligarFormulario("#form-titulos", "titulos_ignorados");

for (const [sel, campo] of [
  ["#intervalo", "intervalo_entre_falas_seg"],
  ["#silencio", "silencio_apos_recusa_min"],
  ["#balao", "balao_seg"],
] as const) {
  $<HTMLSelectElement>(sel).addEventListener("change", (e) =>
    salvar({ [campo]: Number((e.target as HTMLSelectElement).value) }),
  );
}

$<HTMLSelectElement>("#destino").addEventListener("change", (e) =>
  salvar({ destino_sugestoes: (e.target as HTMLSelectElement).value as Config["destino_sugestoes"] }),
);

for (const [sel, campo] of [
  ["#visao", "visao_na_nuvem"],
  ["#perto", "perto_do_mouse"],
  ["#aprender", "aprender_gostos"],
] as const) {
  $<HTMLInputElement>(sel).addEventListener("change", (e) =>
    salvar({ [campo]: (e.target as HTMLInputElement).checked }),
  );
}

$<HTMLSelectElement>("#personalidade").addEventListener("change", (e) =>
  salvar({ personalidade: (e.target as HTMLSelectElement).value as Config["personalidade"] }),
);

const autoinicio = $<HTMLInputElement>("#autoinicio");
autoinicio.addEventListener("change", async () => {
  try {
    await definirInicioComWindows(autoinicio.checked);
    avisar("Salvo");
  } catch (erro) {
    autoinicio.checked = !autoinicio.checked; // não mente na tela
    avisar(String(erro));
  }
});

// Modo silencioso = o mesmo "não perturbe" da bandeja e do duplo clique.
const silencioso = $<HTMLInputElement>("#silencioso");
silencioso.addEventListener("change", () => void definirNaoPerturbe(silencioso.checked));

$("#esquecer").addEventListener("click", async () => {
  // A memória mora na janela do Parça; mandamos um evento para ela.
  await emit("esquecer-memoria");
  await guardarGostos(new Gostos());
  $("#aviso-memoria").hidden = false;
});

$("#abrir-arquivo").addEventListener("click", () => void abrirArquivoConfig());
$("#recarregar-arquivo").addEventListener("click", async () => {
  config = await recarregarConfig();
  desenhar();
  avisar("Recarregado do arquivo");
});

// ---------------------------------------------------------------- gostos

/** Grava e avisa o Parça, que está em outra janela, para reler o arquivo. */
async function guardarGostos(g: Gostos): Promise<void> {
  await salvarGostos(g.json());
  await emit("gostos-editados");
  await desenharGostos();
}

async function desenharGostos(): Promise<void> {
  const g = new Gostos(await lerGostos());
  const d = g.dados;
  desenharLista("#gostos-fatos", d.fatos, (resto) => {
    d.fatos = resto;
    void guardarGostos(g);
  });
  const artistas = Object.entries(d.artistas).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([nome]) => nome);
  desenharLista("#gostos-artistas", artistas, (resto) => {
    for (const nome of artistas) if (!resto.includes(nome)) delete d.artistas[nome];
    void guardarGostos(g);
  });
  for (const lista of ["aceitou", "recusou"] as const) {
    desenharLista(`#gostos-${lista}`, d[lista].map((s) => s.consulta), (resto) => {
      d[lista] = d[lista].filter((s) => resto.includes(s.consulta));
      void guardarGostos(g);
    });
  }
}

// ---------------------------------------------------------------- IA

for (const p of PROVEDORES) {
  parte(p, "[data-principal]").addEventListener("click", () => void salvar({ provedor: p }));

  parte<HTMLSelectElement>(p, "[data-modelo]").addEventListener("change", (e) => {
    const v = (e.target as HTMLSelectElement).value;
    void salvar(p === "gemini" ? { modelo_gemini: v } : { modelo_groq: v });
  });

  parte(p, "[data-remover]").addEventListener("click", async () => {
    await apagarChave(p);
    avisar("Chave removida");
    void carregarProvedor(p);
  });

  const form = parte<HTMLFormElement>(p, "[data-form]");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const input = form.elements.namedItem("chave") as HTMLInputElement;
    if (!input.value.trim()) return;
    try {
      await salvarChave(p, input.value);
      avisar("Chave guardada no cofre do Windows");
    } catch (erro) {
      console.warn(`[config] falha ao salvar a chave do ${p}:`, String(erro));
      avisar(String(erro));
    }
    input.value = ""; // não deixa a chave parada no campo
    void carregarProvedor(p);
    void atualizarEstado();
  });
}

const mil = (n: number) => n.toLocaleString("pt-BR");
/**
 * Pedidos grátis por dia do Gemini 3.5 Flash-Lite (visto no AI Studio em nov/2026).
 * A API dele não informa o limite, então é uma referência, e só para este modelo.
 */
const GEMINI_LITE_DIA = 500;

/** "Uso hoje": o que o Parça contou + o limite que o provedor informa. */
async function desenharUso(p: Provedor): Promise<void> {
  const u = (await usoNuvem())[p];
  const l = u.limites;
  const linhas = [`Hoje: ${mil(u.pedidos)} pedidos · ${mil(u.tokens_entrada + u.tokens_saida)} tokens`];
  let gasto: number | null = null; // 0 a 1
  if (l?.pedidos_limite && l.pedidos_restantes != null) {
    gasto = 1 - l.pedidos_restantes / l.pedidos_limite;
    linhas.push(`Restam ${mil(l.pedidos_restantes)} de ${mil(l.pedidos_limite)} pedidos (no último uso)`);
  } else if (p === "gemini" && config.modelo_gemini === "gemini-3.5-flash-lite") {
    gasto = u.pedidos / GEMINI_LITE_DIA;
    linhas.push(`O grátis dá uns ${GEMINI_LITE_DIA} por dia neste modelo (o Google não informa o restante)`);
  }
  if (u.limites_atingidos > 0) linhas.push(`Bateu no limite ${u.limites_atingidos}× hoje`);

  const caixa = parte(p, "[data-uso]");
  caixa.replaceChildren(
    ...linhas.map((t) => {
      const el = document.createElement("p");
      el.textContent = t;
      return el;
    }),
  );
  if (gasto !== null) {
    const barra = document.createElement("progress");
    barra.max = 1;
    barra.value = Math.min(gasto, 1);
    barra.title = `${Math.round(gasto * 100)}% usado`;
    caixa.append(barra);
  }
}

/** Mostra se tem chave e, se tiver, os modelos da conta e o uso. */
async function carregarProvedor(p: Provedor): Promise<void> {
  const tem = (await chavesConfiguradas())[p];
  parte(p, "[data-form]").hidden = tem;
  parte(p, "[data-com-chave]").hidden = !tem;
  if (!tem) return;
  void desenharUso(p);

  const select = parte<HTMLSelectElement>(p, "[data-modelo]");
  const atual = modeloDe(p);
  select.replaceChildren(new Option(atual, atual));
  try {
    const modelos = (await listarModelosNuvem(p)).filter(serveParaConversa);
    const todos = modelos.includes(atual) ? modelos : [atual, ...modelos];
    select.replaceChildren(...todos.map((m) => new Option(modelos.includes(m) ? m : `${m} (não encontrado)`, m)));
    select.value = atual;
  } catch (erro) {
    console.warn(`[config] não consegui listar os modelos do ${p}:`, String(erro));
  }
}

/** A conta lista também modelos de voz, imagem, vídeo... que não servem para conversar. */
function serveParaConversa(m: string): boolean {
  return !/tts|image|live|embedding|transcribe|whisper|orpheus|guard|banana|lyria|genie|omni|robotics|audio|computer-use|deep-research|decision|aqa|antigravity/.test(m);
}

async function atualizarEstado(): Promise<void> {
  const estado = await estadoIa();
  const ok = estado === "ok";
  $("#bolinha").className = `bolinha ${ok ? "ok" : "erro"}`;
  $("#estado-texto").textContent = {
    ok: `Online · ${NOMES_PROVEDOR[config.provedor]}`,
    sem_chave: "Falta uma chave de IA (é grátis)",
    falhou: "A IA não respondeu na última vez",
  }[estado];
  $("#mini-led").setAttribute("fill", ok ? "#FF7849" : "#EF4444");
}

// ---------------------------------------------------------------- início

async function iniciar(): Promise<void> {
  console.log("[config] janela aberta");
  config = await carregarConfig();
  desenhar();

  silencioso.checked = await lerNaoPerturbe();
  await aoMudarNaoPerturbe((ligado) => (silencioso.checked = ligado));
  // Se a config mudar por outro caminho (arquivo recarregado), a tela acompanha.
  await aoMudarConfig((nova) => {
    config = nova;
    desenhar();
  });

  const fixos = await listasPrivacidade();
  chips("#fixos-apps", fixos.apps);
  chips("#fixos-titulos", fixos.titulos);
  $("#resumo-fixos").textContent =
    `Sempre escondidos (${fixos.apps.length} programas, ${fixos.titulos.length} sites/títulos)`;

  autoinicio.checked = await iniciaComWindows();
  await atualizarEstado();
  // Chegou aqui sem chave? Então é isso que você veio fazer.
  if ((await estadoIa()) === "sem_chave") irPara("ia");
  window.setInterval(() => void atualizarEstado(), 10_000);
}

void iniciar();
