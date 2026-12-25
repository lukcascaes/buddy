/**
 * "Visita": na hora de falar, o Parça vem até perto do seu mouse e depois volta
 * para o lugar dele. É o que dá a sensação do vídeo de referência, de alguém
 * apontando para a MESMA coisa que você está olhando.
 *
 * Por que ir uma vez, e não seguir o mouse o tempo todo?
 * Os botões fugiriam do clique, e mover uma janela transparente sem parar custa
 * GPU. Ele vai, fala parado e volta.
 */

import { cursorPosition, getCurrentWindow, monitorFromPoint, PhysicalPosition } from "@tauri-apps/api/window";

export interface Retangulo {
  x: number;
  y: number;
  largura: number;
  altura: number;
}

const DURACAO_MS = 380;
/** Espaço entre o mouse e o Parça, em px lógicos: perto, mas sem cobrir o que você olha. */
const FOLGA = 36;
/** O personagem fica no canto de baixo da janela, com ~60 px do centro até a borda. */
const CENTRO_DO_CORPO = 60;

/**
 * Onde a janela deve ficar para o personagem parar à ESQUERDA do mouse, na mesma
 * altura. Sem espaço à esquerda, ele fica acima ou abaixo. Função pura (testada).
 */
export function destinoPertoDoMouse(
  mouse: { x: number; y: number },
  janela: { largura: number; altura: number },
  area: Retangulo,
  escala: number,
): { x: number; y: number } {
  const folga = FOLGA * escala;
  const limitar = (v: number, min: number, max: number) => Math.round(Math.max(min, Math.min(v, max)));
  const maxX = area.x + area.largura - janela.largura;
  const maxY = area.y + area.altura - janela.altura;

  const x = mouse.x - folga - janela.largura;
  let y = mouse.y + CENTRO_DO_CORPO * escala - janela.altura;
  if (x < area.x) {
    // Não coube à esquerda: acima do mouse, ou abaixo se ele estiver no topo.
    const acima = mouse.y - folga - janela.altura;
    y = acima >= area.y ? acima : mouse.y + folga;
  }
  return { x: limitar(x, area.x, maxX), y: limitar(y, area.y, maxY) };
}

export class Visita {
  /** Para onde voltar. null = está em casa. */
  private casa: PhysicalPosition | null = null;
  /** Muda a cada movimento novo: a animação antiga para sozinha. */
  private geracao = 0;

  get fora(): boolean {
    return this.casa !== null;
  }

  async ir(): Promise<void> {
    try {
      const janela = getCurrentWindow();
      const mouse = await cursorPosition();
      const monitor = await monitorFromPoint(mouse.x, mouse.y);
      if (!monitor) return;
      const [pos, tam] = [await janela.outerPosition(), await janela.outerSize()];
      const { position, size } = monitor.workArea;
      const destino = destinoPertoDoMouse(
        mouse,
        { largura: tam.width, altura: tam.height },
        { x: position.x, y: position.y, largura: size.width, altura: size.height },
        monitor.scaleFactor,
      );
      // Já está do lado? Então nem se mexe.
      if (Math.hypot(destino.x - pos.x, destino.y - pos.y) < 260 * monitor.scaleFactor) return;
      this.casa ??= pos;
      await this.mover(pos, destino);
    } catch (erro) {
      console.warn("[buddy] não consegui ir até o mouse:", erro);
    }
  }

  async voltar(): Promise<void> {
    const casa = this.casa;
    if (!casa) return;
    try {
      const terminou = await this.mover(await getCurrentWindow().outerPosition(), casa);
      if (terminou) this.casa = null;
    } catch (erro) {
      console.warn("[buddy] não consegui voltar para o canto:", erro);
    }
  }

  /** Você arrastou ele durante a visita: o lugar novo passa a ser a casa. */
  ficarAqui(): void {
    this.geracao++;
    this.casa = null;
  }

  private async mover(de: { x: number; y: number }, para: { x: number; y: number }): Promise<boolean> {
    const minha = ++this.geracao;
    const janela = getCurrentWindow();
    const ir = (x: number, y: number) => janela.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const inicio = performance.now();
      for (;;) {
        const t = (performance.now() - inicio) / DURACAO_MS;
        if (t >= 1) break;
        const s = 1 - (1 - t) ** 3; // sai rápido e chega freando
        const pulo = Math.sin(Math.PI * t) * 26; // um arco, como um pulinho
        await ir(de.x + (para.x - de.x) * s, de.y + (para.y - de.y) * s - pulo);
        if (minha !== this.geracao) return false;
        await new Promise((ok) => requestAnimationFrame(ok));
      }
    }
    await ir(para.x, para.y);
    return minha === this.geracao;
  }
}
