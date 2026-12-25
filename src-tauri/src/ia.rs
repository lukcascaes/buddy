//! A ponte entre o front e a IA na nuvem.
//!
//! Por que pelo Rust e não com `fetch` no TypeScript?
//! - a CHAVE de API nunca passa pelo front (ver nuvem.rs);
//! - o PRINT da tela também não: ele nasce e morre aqui no Rust;
//! - o front não precisa de permissão de rede nenhuma (a CSP bloqueia tudo).
//!
//! Aqui mora a REGRA de quem responde: um provedor é o principal e o outro cobre.
//! A conversa HTTP em si fica em nuvem.rs.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::config::{Config, EstadoConfig};
use crate::nuvem::{self, Provedor};

/// Se o principal não respondeu neste tempo, perguntamos TAMBÉM ao outro e vale
/// quem chegar primeiro. Custa um pedido a mais de vez em quando, mas evita ficar
/// esperando 15 s num dia em que um provedor está lento. (Medido: o Gemini responde
/// em ~2 s na mediana, e o Groq em ~0,6 s.)
const ESPERA_TEXTO: Duration = Duration::from_millis(2_500);
const ESPERA_IMAGEM: Duration = Duration::from_millis(7_000);

/// O print preparado por `preparar_visao`, esperando o próximo `ask_llm`.
/// Fica AQUI (no Rust) de propósito: a imagem nunca vai para o front.
/// `take()` no uso garante que cada print é usado uma vez só e depois some.
static PRINT_PENDENTE: Mutex<Option<String>> = Mutex::new(None);

/// A última pergunta deu certo? (para o LED de status)
static ULTIMA_FALHOU: Mutex<bool> = Mutex::new(false);

/// Tira o print da janela em que o usuário estava e guarda para o próximo
/// `ask_llm`. Devolve true se conseguiu (false: janela privada, minimizada,
/// visão desligada na config...). O front usa isso para avisar o modelo.
#[tauri::command]
pub async fn preparar_visao(estado: tauri::State<'_, EstadoConfig>) -> Result<bool, String> {
    let cfg = estado.ler();
    if !cfg.visao_na_nuvem {
        println!("[buddy] visão: desligada nas Configurações");
        return Ok(false);
    }
    // GDI é bloqueante: fora da thread da janela.
    let print = tauri::async_runtime::spawn_blocking(move || {
        crate::captura::capturar(&cfg.apps_ignorados, &cfg.titulos_ignorados)
    })
    .await
    .map_err(|e| e.to_string())?;
    let conseguiu = print.is_some();
    if let Ok(mut pendente) = PRINT_PENDENTE.lock() {
        *pendente = print;
    }
    Ok(conseguiu)
}

/// Quem pode responder agora, em ordem: principal primeiro, reserva depois.
/// Fica de fora quem não tem chave e quem acabou de dizer "limite atingido".
fn candidatos(cfg: &Config, com_imagem: bool) -> Result<Vec<(Provedor, String)>, String> {
    let principal = Provedor::de(&cfg.provedor).unwrap_or(Provedor::Gemini);
    let com_chave: Vec<Provedor> = [principal, principal.outro()]
        .into_iter()
        .filter(|p| nuvem::ler_chave(*p).is_some())
        .collect();
    if com_chave.is_empty() {
        return Err("sem_chave".into());
    }
    let livres: Vec<_> = com_chave
        .into_iter()
        .filter(|p| !nuvem::descansando(*p))
        .map(|p| (p, cfg.modelo_de(p, com_imagem).to_string()))
        .collect();
    if livres.is_empty() {
        return Err("limite".into());
    }
    Ok(livres)
}

/// Comando chamado pelo front: `invoke("ask_llm", { sistema, prompt, formato, usarImagem })`.
///
/// Devolve o TEXTO CRU que o modelo gerou. Quem interpreta e valida é o TypeScript
/// (com zod), porque as regras de "o que é uma resposta aceitável" ficam lá.
///
/// Erros que o front reconhece pelo começo do texto: "sem_chave", "limite", "falhou".
#[tauri::command]
pub async fn ask_llm(
    // `State` é injetado pelo Tauri (não vem do front). O `'_` é um "lifetime":
    // diz ao Rust que essa referência só vale durante esta chamada.
    estado: tauri::State<'_, EstadoConfig>,
    sistema: String,
    prompt: String,
    formato: serde_json::Value,
    // true = anexar o print preparado por `preparar_visao` (se houver).
    usar_imagem: bool,
) -> Result<String, String> {
    // Sempre "consome" o print pendente: se esta chamada não for usá-lo, ele
    // é descartado em vez de ficar na memória esperando.
    let imagem = PRINT_PENDENTE.lock().ok().and_then(|mut p| p.take());
    let cfg = estado.ler();
    // Confere a permissão DE NOVO: ela pode ter sido desligada entre o print e aqui.
    let imagem = if usar_imagem && cfg.visao_na_nuvem { imagem } else { None };

    let resultado = perguntar(&cfg, &sistema, &prompt, &formato, imagem.as_deref()).await;
    if let Ok(mut f) = ULTIMA_FALHOU.lock() {
        *f = resultado.is_err();
    }
    resultado
}

pub async fn perguntar(
    cfg: &Config,
    sistema: &str,
    prompt: &str,
    formato: &serde_json::Value,
    imagem: Option<&str>,
) -> Result<String, String> {
    let lista = candidatos(cfg, imagem.is_some())?;
    let consultar = |i: usize| {
        let (p, modelo) = lista[i].clone();
        async move {
            let inicio = Instant::now();
            let r = nuvem::conversar(p, &modelo, sistema, prompt, formato, imagem).await;
            let ms = inicio.elapsed().as_millis();
            match &r {
                Ok(_) => println!("[buddy] ia: {} respondeu em {ms} ms", p.nome()),
                Err(e) => println!("[buddy] ia: {} falhou em {ms} ms ({e})", p.nome()),
            }
            r.map_err(|e| e.codigo())
        }
    };

    if lista.len() == 1 {
        return consultar(0).await;
    }

    let espera = if imagem.is_some() { ESPERA_IMAGEM } else { ESPERA_TEXTO };
    // `pin!` fixa a tarefa na memória para podermos esperá-la em dois momentos.
    let mut principal = std::pin::pin!(consultar(0));
    tokio::select! {
        r = &mut principal => match r {
            Ok(t) => return Ok(t),
            Err(_) => return consultar(1).await, // falhou rápido: vai direto ao outro
        },
        _ = tokio::time::sleep(espera) => {}
    }

    println!("[buddy] ia: {} está demorando, chamando {} também", lista[0].0.nome(), lista[1].0.nome());
    let mut reserva = std::pin::pin!(consultar(1));
    // Quem responder CERTO primeiro ganha; se um falhar, esperamos o outro.
    // O que sobrar é cancelado sozinho ao sair da função.
    tokio::select! {
        r = &mut principal => match r { Ok(t) => Ok(t), Err(_) => reserva.await },
        r = &mut reserva => match r { Ok(t) => Ok(t), Err(_) => principal.await },
    }
}

/// Situação da IA, para o LED e as Configurações: "ok" | "sem_chave" | "falhou".
///
/// Não faz pedido nenhum: olha se existe chave e como foi a última conversa.
/// (Um "ping" por minuto gastaria a cota grátis à toa.)
#[tauri::command]
pub fn estado_ia() -> &'static str {
    let tem_chave = [Provedor::Gemini, Provedor::Groq].iter().any(|p| nuvem::ler_chave(*p).is_some());
    if !tem_chave {
        "sem_chave"
    } else if ULTIMA_FALHOU.lock().map(|f| *f).unwrap_or(false) {
        "falhou"
    } else {
        "ok"
    }
}

/// Só para DEPURAR: o front manda suas linhas de log "[buddy] ..." para cá e
/// elas aparecem no terminal do `npm run tauri dev`. Útil porque o console do
/// WebView2 só é visível com o DevTools aberto.
/// (Em release não há terminal, então isso não aparece em lugar nenhum.)
#[tauri::command]
pub fn log_front(linha: String) {
    let linha: String = linha.chars().take(2000).collect();
    println!("[front] {linha}");
}

#[cfg(test)]
mod testes {
    /// Regressão do "me deu um branco": a ordem das chaves do esquema TEM que
    /// chegar ao modelo como o front mandou (falar → fala → acao).
    #[test]
    fn esquema_mantem_ordem_das_chaves() {
        let original = r#"{"properties":{"falar":1,"fala":2,"acao":3}}"#;
        let valor: serde_json::Value = serde_json::from_str(original).unwrap();
        assert_eq!(serde_json::to_string(&valor).unwrap(), original);
    }
}
