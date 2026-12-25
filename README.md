# Parça

> Nasceu como "Buddy". A pasta do projeto, o repositório e a pasta de dados
> (`com.buddy.desktop`) mantêm o nome antigo para ninguém perder chaves e configurações.

Um bichinho que mora na tela do Windows, percebe o que você está fazendo (janela
ativa + o que está tocando), vem até perto do seu mouse e puxa conversa. Ele
**nunca** faz nada sem o seu clique em "Sim".

- **Comenta e oferece:** "amo esse set" → "queria te mostrar outro, posso?" → mostra
  o vídeo exato → pausa o que toca → abre → "esse é bom demais"
- **Conversa:** dá para responder por texto e pedir coisas ("toca algo sem letra", "pausa aí")
- **Olha a tela quando você pede** e explica, por exemplo, um erro no código
- **Aprende seus gostos** de um dia para o outro, e você vê e apaga tudo
- Tauri v2 (Rust) + TypeScript/Vite, sem framework
- IA gratuita na nuvem: **Gemini** e **Groq**, um cobrindo o outro

---

## Requisitos (Windows)

| O quê | Para quê | Instalar |
|---|---|---|
| Node 20+ | front (Vite/TypeScript) | `winget install OpenJS.NodeJS.LTS` |
| Rust (MSVC) | backend do Tauri | `winget install Rustlang.Rustup` |
| VS Build Tools (C++) | linker que o Rust usa no Windows | `winget install Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"` |
| WebView2 | motor da janela | já vem no Windows 11 |
| Uma chave de IA (grátis) | pensar | [Gemini](https://aistudio.google.com/apikey) e/ou [Groq](https://console.groq.com/keys) |

Na primeira vez, o próprio Parça leva você até **Configurações → IA** para colar a
chave. Uma já basta; com as duas, se uma falhar a outra responde.

> **Controle Inteligente de Aplicativos (Smart App Control):** se estiver ligado,
> o Windows bloqueia os executáveis que o Rust gera ao compilar
> (`os error 4551`). É preciso desligá-lo em *Segurança do Windows → Controle de
> aplicativos e do navegador*.

## Como rodar

```powershell
npm install
npm run tauri dev
```

A primeira compilação leva uns 5 minutos; as seguintes, segundos. Em modo dev,
editar arquivos `.ts`/`.css` atualiza na hora e editar `.rs` recompila e reabre.

**Usando:**
- **Clique** no Parça: ele fala sobre o que você está fazendo.
- **Balãozinho 💬** no balão: escrever para ele. O **olho** manda junto um print da janela.
- **Segurar o clique** (~0,7 s, sem mexer): ele olha a tela e comenta (~3 s).
- **Duplo clique:** dorme (modo "não perturbe"). Outro duplo clique acorda.
- **Arrastar:** muda ele de lugar.
- **Fones:** aparecem quando tem algo tocando.
- **LED na bochecha:** laranja = tudo ok · pulsando = pensando ·
  vermelho = sem chave ou a IA não respondeu · apagado = dormindo.
- **Ícone na bandeja** (perto do relógio): **Configurações…**, não perturbe e **Sair**.

### Gerar o executável otimizado

```powershell
npm run tauri build
```

Saída: `src-tauri\target\release\parca.exe` e um instalador em
`src-tauri\target\release\bundle\nsis\` (na primeira vez o Tauri baixa o NSIS
para montar o instalador). Para gerar só o `.exe`, sem instalador:
`npx tauri build --no-bundle`. O executável não é assinado, então o Windows
(SmartScreen) vai avisar em outros PCs.

## A IA

| | Gemini (principal) | Groq (reserva) |
|---|---|---|
| Modelo padrão | `gemini-3.5-flash-lite` | `openai/gpt-oss-120b` (com imagem: `qwen/qwen3.8-27b`) |
| Tempo por resposta (medido, mediana) | ~2 s | ~0,6 s |
| Limite grátis visto na conta | ~500 pedidos/dia, 15/min | 1.000 pedidos/dia, 8 mil tokens/min |

O principal tem 2,5 s para responder. Passou disso, perguntamos também à reserva e
vale quem chegar primeiro. Quem responde "limite atingido" descansa pelo tempo que o
provedor pedir. Dá para inverter os papéis e trocar os modelos em Configurações → IA.

Os números acima saem de `scripts/avaliar-ia.mts`: 12 situações (música, código,
prompt injection, pedidos por texto...) com o prompt, a validação e os filtros do app.
Na última rodada completa o Gemini acertou 11 de 12 (a que faltou foi um erro 503 dele).
É uma amostra pequena: serve para comparar modelos, não é uma nota definitiva.

## Configuração

O jeito fácil é a janela **Configurações** (bandeja → Configurações…): o que eu
vejo, memória, IA, jeito dele, sugestões e frequência. Cada mudança vale na hora.

Por baixo, tudo fica em `%APPDATA%\com.buddy.desktop\config.toml` (com
comentários). Dá para editar à mão (opção avançada, no rodapé da janela).
Linha apagada = valor padrão. Valores inválidos são corrigidos pelo Rust, venham
da janela ou do arquivo.

| Chave | Padrão | O que faz |
|---|---|---|
| `provedor` | `gemini` | quem responde primeiro (`gemini` ou `groq`) |
| `modelo_gemini`, `modelo_groq` | ver acima | modelo de cada um |
| `visao_na_nuvem` | `false` | pode olhar a tela quando você pede |
| `personalidade` | `amigo` | `amigo`, `zoeiro` ou `calmo` |
| `perto_do_mouse` | `true` | vem até o mouse para falar |
| `aprender_gostos` | `true` | lembra seus gostos entre sessões (`gostos.json`) |
| `destino_sugestoes` | `youtube_tocar` | `youtube_tocar`, `youtube_busca` ou `web` |
| `buscador` | `https://www.google.com/search` | busca do "Sim" (precisa ser https; texto vai em `?q=`) |
| `intervalo_entre_falas_seg` | 180 | mínimo entre falas automáticas (mín. 30) |
| `silencio_apos_recusa_min` | 60 | após "Agora não", não volta ao mesmo assunto |
| `estabilizar_seg` | 4 | contexto precisa ficar parado antes de pensar |
| `leitura_contexto_seg` | 2 | frequência de leitura da janela/mídia |
| `balao_seg` | 12 | tempo do balão na tela (pausa com o mouse em cima) |
| `apps_ignorados` | `[]` | `.exe` extras que o Parça não deve ver |
| `titulos_ignorados` | `[]` | trechos de título extras (ex.: `"Projeto Secreto"`) |

### Privacidade

**O que sai do seu PC:** a cada fala, vão para o Gemini ou o Groq o título da janela
ativa, a mídia tocando, um resumo do seu uso recente (nomes de programas e minutos), a
conversa de vocês e o resumo dos gostos. No plano grátis do Gemini, o Google pode usar
esse conteúdo, com revisão humana. O **print** só vai quando você pede e se a opção
estiver ligada; é só da janela ativa, sem a barra de abas do navegador, e nunca é salvo.

**O que fica no PC:** as chaves, no cofre de senhas do Windows (nunca no config nem no
front), e os gostos, em `gostos.json`. Dá para ver e apagar item por item em
Configurações → Memória.

Além do que você puser na config, o Parça **sempre** ignora (lista embutida em
`src-tauri/src/privacidade.rs`, que a config não consegue remover):

- **Apps:** WhatsApp, Discord, Telegram, Signal, Messenger, Slack, Teams,
  Outlook/Email/Thunderbird, KeePass, 1Password, Bitwarden.
- **Títulos** (para o que roda no navegador): WhatsApp/Discord/Telegram Web,
  Gmail, Outlook, Hotmail, bancos e pagamentos (Nubank, Itaú, Bradesco, BB,
  Santander, Caixa, Inter, C6, PicPay, Mercado Pago, PayPal...), gov.br,
  Receita, INSS, gerenciadores de senha e **abas anônimas/InPrivate**.

Numa janela privada, o título é descartado **no Rust** (nem chega ao front ou ao
modelo) e o Parça não puxa assunto, nem sobre a música. Isso vale com ou sem
"não perturbe".

## Como testar

- **Console:** botão direito no Parça → Inspecionar → Console. Mostra contexto,
  resposta crua do modelo, rejeições do zod e o motivo de ele *não* falar.
  Para ler o contexto na hora, digite `await buddyContexto()`.
- **Testes:**
  ```powershell
  npm test
  ```
  ```powershell
  cargo test --manifest-path src-tauri/Cargo.toml
  ```

---

## Arquitetura

```
                  ┌────────────────────── TypeScript (decide) ──────────────────────┐
 a cada 2s ──────▶│ contexto.ts  → mudou de verdade? → espera 4s parado             │
                  │ regras.ts    → não perturbe? falou há pouco? "Agora não"?       │
                  │ ia/prompt.ts → contexto vira DADO dentro de <contexto>          │
                  │ ia/esquema.ts→ zod valida a resposta (inválida = ignorada)      │
                  │ ia/filtros.ts→ corrige repetição, oferta sem botão, mentira     │
                  │ ui/balao.ts  → comenta → pergunta + o que será feito → "Sim"?   │
                  └───────┬─────────────────────┬──────────────────────┬────────────┘
                   invoke │              invoke │               invoke │
                  ┌───────▼───────┐   ┌─────────▼────────┐   ┌─────────▼─────────┐
   Rust (executa) │ get_context   │   │ ask_llm          │   │ executar_acao     │
                  │ Win32 + GSMTC │   │ Gemini ⇄ Groq    │   │ enum fechado +    │
                  │ + privacidade │   │ (chave no cofre) │   │ URL montada aqui  │
                  └───────────────┘   └──────────────────┘   └───────────────────┘
                  config.rs (config.toml validado) · bandeja.rs (não perturbe, sair)
```

| Arquivo | Papel |
|---|---|
| `src/main.ts` | junta tudo: fluxo contexto → regras → modelo → balão → ação |
| `src/regras.ts` | "devo falar agora?" (puro, testável, sem Tauri) |
| `src/contexto.ts` | polling do contexto e detecção de mudança real |
| `src/ia/prompt.ts` | system prompt e montagem do contexto como dado |
| `src/ia/esquema.ts` | contrato da resposta (zod → também vira o JSON Schema da API) |
| `src/ia/filtros.ts` | o que o código corrige na resposta do modelo |
| `src/ia/cerebro.ts` | chama os comandos Rust de IA e ações |
| `src/memoria.ts` / `src/gostos.ts` | últimas horas (só RAM) / entre sessões (arquivo) |
| `src/ui/*` | personagem (SVG) e balão |
| `src/janela/*` | click-through, posição e a "visita" ao mouse |
| `src-tauri/src/contexto.rs` | janela ativa (Win32) + mídia (GSMTC) |
| `src-tauri/src/privacidade.rs` | o que o Parça nunca vê (apps e títulos) |
| `src-tauri/src/ia.rs` | quem responde: principal, reserva e print da tela |
| `src-tauri/src/nuvem.rs` | pedidos ao Gemini/Groq, chaves e uso |
| `src-tauri/src/captura.rs` | print da janela ativa e foco do teclado |
| `src-tauri/src/acoes.rs` | allowlist de ações |
| `src-tauri/src/config.rs` | arquivo de config |
| `src-tauri/src/bandeja.rs` | ícone da bandeja |

### Segurança (prompt injection)

Títulos de janela são controlados por qualquer site, então são tratados como
**dado hostil**. Camadas:

1. Contexto vai como JSON dentro de `<contexto>`, com aviso explícito no prompt;
   `<` vira `\u003c` para o título não conseguir "fechar" a tag.
2. A API recebe o JSON Schema da resposta (structured outputs).
3. zod valida tudo; qualquer desvio descarta a resposta inteira.
4. O Rust só aceita ações do `enum` e monta a URL ele mesmo (texto só no `?q=`).
   Vídeo, só um que o próprio Rust achou.
5. O balão mostra exatamente o que o "Sim" fará, e nada roda sem esse clique.

O que realmente garante a segurança são as camadas 3, 4 e 5. A 1 ajuda, mas
nenhum modelo é imune a injection.

### Como ele decide o que dizer

Além da janela e da mídia, a IA recebe:

- horário e período do dia, minutos no mesmo programa e faixas recentes;
- **o que ele já disse** e sua reação (aceitou, recusou, ignorou);
- **seus gostos**: quem você mais ouve, o que aceitou, o que recusou e o que você contou.
  Só entra como "contou" algo que veio de uma mensagem sua: um título de site não
  consegue plantar uma lembrança falsa.

**Quando ele fica quieto:** não perturbe, janela privada, tela cheia, você longe do PC,
falou há pouco, ou você recusou aquele assunto.

**Marcos de tempo:** aos 45, 90, 150 e 240 min seguidos no mesmo programa, ele
ganha um motivo para falar mesmo sem nada mudar na tela (ex.: sugerir pausa de
madrugada). Ainda passa pelas regras de frequência.

**O código corrige o que o modelo erra** (vistos em teste, não hipotéticos):
- sugestão repetida, recusada ou do mesmo artista que já toca → fica só o comentário;
- **oferta sem botão** ("quer ouvir...?") ou "pausado!" sem ter pausado → descartada;
- fala com caracteres chineses/japoneses → descartada;
- vídeo com menos de 1 min ou que não tem a ver com a busca → fora da escolha.

Debug no console (modo dev): `buddyMemoria()` mostra exatamente o que vai ao modelo.

---

## Pontos fracos conhecidos

**Desempenho**
- ~240 MB de RAM, quase tudo do WebView2 (o Rust usa ~6 MB). É o preço de UI web.
- CPU parado ~0,5–0,9%. Janela transparente + qualquer animação = recomposição
  pela GPU a cada quadro; por isso ele fica parado em repouso.
- Polling (contexto a cada 2s, cursor a cada 40–150 ms) em vez de eventos do
  Windows (`SetWinEventHook`, eventos do GSMTC). Barato, mas não elegante.

**Comportamento**
- A IA ainda erra: às vezes inventa um artista ou exagera num elogio. O balão mostra o
  título real do vídeo, então você confere antes do "Sim".
- Sem internet ele não pensa: não existe mais IA local (saiu na v0.2; travava a tela).
- A privacidade por título é por palavra-chave: um banco que não está na lista,
  ou um site que não põe o nome no título, passa. Revise a lista para o seu uso
  e acrescente em `titulos_ignorados`.

**Técnicos**
- "Tocar no YouTube" lê a página de resultados do YouTube (sem API, sem chave)
  e escolhe o mais assistido entre os 5 primeiros. Não é uma API oficial: se o
  YouTube mudar a página, ele cai no plano B (abre a busca). Só abre
  `youtube.com/watch?v=<id>` com id validado.
- Monitores com escalas diferentes podem desalinhar a área clicável ao arrastar.
- Executável não assinado.

## Próximos passos

- Assinar o executável (para o SmartScreen não reclamar em outros PCs).
- Trocar o polling por eventos do Windows (`SetWinEventHook` e os do GSMTC).
- Testar com monitores de escalas diferentes.
