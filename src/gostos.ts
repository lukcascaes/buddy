/**
 * O que o Parça aprende sobre você, de uma sessão para outra.
 *
 * É a diferença entre "uma IA qualquer" e "o MEU buddy": sem isto, todo dia ele
 * começava do zero e sugeria no chute. Fica em gostos.json, no seu PC, mas
 * atenção: um RESUMO vai junto em cada pergunta à IA (senão não serviria).
 *
 * O que NÃO entra: títulos de janela, prints, nada de janela privada.
 * Você vê, apaga item por item ou desliga tudo em Configurações → Memória.
 *
 * Classe pura: quem lê e grava o arquivo é o main.ts.
 */

import { z } from "zod";
import { termos } from "./memoria";

// O arquivo é editável à mão, então também passa por validação ao ser lido.
const Sugestao = z.object({ consulta: z.string().max(100), quando: z.number() });
const Dados = z.object({
  /** artista → minutos ouvidos */
  artistas: z.record(z.string().max(100), z.number().nonnegative()).default({}),
  aceitou: z.array(Sugestao).default([]),
  recusou: z.array(Sugestao).default([]),
  fatos: z.array(z.string().max(140)).default([]),
});
export type DadosGostos = z.infer<typeof Dados>;

export interface ResumoGostos {
  mais_ouve?: string[];
  aceitou?: string[];
  recusou?: string[];
  contou?: string[];
}

const MAX_ARTISTAS = 60;
const MAX_SUGESTOES = 30;
const MAX_FATOS = 20;
/** Um "não" de dois meses atrás não precisa valer para sempre. */
const RECUSA_VALE_MS = 45 * 24 * 60 * 60_000;
/** Menos que isso é música que tocou de passagem, não gosto. */
const MIN_MINUTOS = 5;

export class Gostos {
  dados: DadosGostos;
  /** Há algo novo para gravar? */
  mudou = false;

  constructor(json = "") {
    this.dados = Gostos.ler(json);
  }

  /** Arquivo vazio, corrompido ou mexido errado → começa do zero, sem quebrar. */
  private static ler(json: string): DadosGostos {
    try {
      return Dados.parse(JSON.parse(json || "{}"));
    } catch {
      console.warn("[buddy] gostos.json inválido, começando do zero");
      return Dados.parse({});
    }
  }

  ouviu(artista: string, ms: number): void {
    const nome = artista.trim().slice(0, 100);
    if (!nome || ms <= 0) return;
    this.dados.artistas[nome] = (this.dados.artistas[nome] ?? 0) + ms / 60_000;
    this.mudou = true;
    const nomes = Object.entries(this.dados.artistas);
    if (nomes.length > MAX_ARTISTAS) {
      // Sai o menos ouvido, mas nunca o que acabou de entrar.
      const menor = nomes.filter(([n]) => n !== nome).sort((a, b) => a[1] - b[1])[0][0];
      delete this.dados.artistas[menor];
    }
  }

  reagiu(consulta: string, aceitou: boolean, agora: number): void {
    const [entra, sai] = aceitou ? (["aceitou", "recusou"] as const) : (["recusou", "aceitou"] as const);
    // Mudou de ideia? Vale a última: tira a mesma sugestão da outra lista.
    const novos = termos(consulta);
    const mesma = (s: { consulta: string }) => [...termos(s.consulta)].some((t) => novos.has(t));
    this.dados[sai] = this.dados[sai].filter((s) => !mesma(s));
    this.dados[entra] = [...this.dados[entra].filter((s) => !mesma(s)), { consulta, quando: agora }].slice(-MAX_SUGESTOES);
    this.mudou = true;
  }

  lembrar(fato: string): void {
    const f = fato.trim();
    if (!f || this.dados.fatos.some((x) => x.toLowerCase() === f.toLowerCase())) return;
    this.dados.fatos = [...this.dados.fatos, f].slice(-MAX_FATOS);
    this.mudou = true;
  }

  /** O pedacinho que vai no prompt. null se ainda não aprendeu nada. */
  resumo(agora: number): ResumoGostos | null {
    const r: ResumoGostos = {};
    const ouve = Object.entries(this.dados.artistas)
      .filter(([, min]) => min >= MIN_MINUTOS)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10)
      .map(([nome]) => nome);
    const recusou = this.dados.recusou.filter((s) => agora - s.quando < RECUSA_VALE_MS);
    if (ouve.length) r.mais_ouve = ouve;
    if (this.dados.aceitou.length) r.aceitou = this.dados.aceitou.slice(-8).map((s) => s.consulta);
    if (recusou.length) r.recusou = recusou.slice(-8).map((s) => s.consulta);
    if (this.dados.fatos.length) r.contou = this.dados.fatos;
    return Object.keys(r).length ? r : null;
  }

  json(): string {
    return JSON.stringify(this.dados, null, 2);
  }
}
