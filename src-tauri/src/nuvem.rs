//! IA na nuvem: Gemini e Groq, os dois no plano gratuito.
//! (Quem é o principal e quem cobre quem fica decidido em ia.rs.)
//!
//! Decisões de segurança:
//! - ENDEREÇOS FIXOS: só falamos com os dois provedores abaixo. Nem uma
//!   config adulterada consegue mandar seus dados para outro lugar.
//! - A CHAVE fica no cofre de senhas do Windows (Gerenciador de Credenciais),
//!   não no config.toml em texto puro, e NUNCA volta para o front: o front só
//!   consegue perguntar "tem chave?", nunca "qual é a chave?".
//! - Prints da tela só vão para a nuvem se você ligar isso nas Configurações
//!   (o plano gratuito do Gemini, pelos termos dele, pode usar o conteúdo para
//!   melhorar os produtos, com revisão humana).
//!
//! Groq e Gemini aceitam o mesmo formato de pedido ("compatível com OpenAI"),
//! então um código só atende os dois.

use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Provedor {
    Groq,
    Gemini,
}

impl Provedor {
    pub fn de(nome: &str) -> Option<Self> {
        match nome {
            "groq" => Some(Self::Groq),
            "gemini" => Some(Self::Gemini),
            _ => None,
        }
    }

    /// O que cobre este quando ele falha.
    pub fn outro(self) -> Self {
        match self {
            Self::Groq => Self::Gemini,
            Self::Gemini => Self::Groq,
        }
    }

    pub fn nome(self) -> &'static str {
        match self {
            Self::Groq => "groq",
            Self::Gemini => "gemini",
        }
    }

    /// Endereço FIXO de cada provedor (ver nota de segurança no topo).
    fn base(self) -> &'static str {
        match self {
            Self::Groq => "https://api.groq.com/openai/v1",
            Self::Gemini => "https://generativelanguage.googleapis.com/v1beta/openai",
        }
    }
}

// ---------------------------------------------------------------- chave

/// No cofre do Windows a chave aparece como "buddy" / "groq" (ou "gemini").
fn entrada(p: Provedor) -> keyring::Result<keyring::Entry> {
    keyring::Entry::new("buddy", p.nome())
}

pub fn ler_chave(p: Provedor) -> Option<String> {
    entrada(p).ok()?.get_password().ok()
}

#[tauri::command]
pub fn salvar_chave(provedor: String, chave: String) -> Result<(), String> {
    let p = Provedor::de(&provedor).ok_or("provedor desconhecido")?;
    let chave = chave.trim();
    // Validação simples: chaves desses provedores são texto ASCII sem espaços.
    let parece_chave = (10..=300).contains(&chave.len())
        && chave.chars().all(|c| c.is_ascii_graphic());
    if !parece_chave {
        return Err("isso não parece uma chave de API".into());
    }
    entrada(p).and_then(|e| e.set_password(chave)).map_err(|e| format!("não consegui guardar a chave: {e}"))
}

#[tauri::command]
pub fn apagar_chave(provedor: String) -> Result<(), String> {
    let p = Provedor::de(&provedor).ok_or("provedor desconhecido")?;
    match entrada(p).and_then(|e| e.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// Só diz SE existe chave. A chave em si nunca sai do Rust.
#[derive(Serialize)]
pub struct Chaves {
    groq: bool,
    gemini: bool,
}

#[tauri::command]
pub fn chaves_configuradas() -> Chaves {
    Chaves { groq: ler_chave(Provedor::Groq).is_some(), gemini: ler_chave(Provedor::Gemini).is_some() }
}

// ---------------------------------------------------------------- conversa

#[derive(Debug)]
pub enum ErroNuvem {
    SemChave,
    /// 429: estourou o limite do plano gratuito.
    Limite,
    /// Qualquer outro problema (rede, 4xx/5xx, resposta estranha).
    Outro(String),
}

impl ErroNuvem {
    /// Versão curta que o front entende (ver main.ts).
    pub fn codigo(&self) -> String {
        match self {
            Self::SemChave => "sem_chave".into(),
            Self::Limite => "limite".into(),
            Self::Outro(e) => format!("falhou: {e}"),
        }
    }
}

/// Até quando cada provedor "descansa" depois de um 429. Insistir antes disso só
/// gastaria tempo: a resposta seria outro 429.
static DESCANSO: Mutex<[Option<Instant>; 2]> = Mutex::new([None, None]);

pub fn descansando(p: Provedor) -> bool {
    DESCANSO.lock().ok().and_then(|d| d[p as usize]).is_some_and(|ate| Instant::now() < ate)
}

fn descansar(p: Provedor, segundos: u64) {
    if let Ok(mut d) = DESCANSO.lock() {
        d[p as usize] = Some(Instant::now() + Duration::from_secs(segundos.clamp(5, 600)));
    }
}

impl std::fmt::Display for ErroNuvem {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::SemChave => write!(f, "sem chave configurada"),
            Self::Limite => write!(f, "limite do plano gratuito atingido (429)"),
            Self::Outro(e) => write!(f, "{e}"),
        }
    }
}

#[derive(Deserialize)]
struct RespostaChat {
    choices: Vec<Escolha>,
    /// Tokens gastos nesta resposta (os dois provedores informam).
    usage: Option<TokensUsados>,
}
#[derive(Deserialize)]
struct TokensUsados {
    prompt_tokens: u64,
    completion_tokens: u64,
}
#[derive(Deserialize)]
struct Escolha {
    message: MensagemResposta,
}
#[derive(Deserialize)]
struct MensagemResposta {
    content: Option<String>,
}

fn cliente(segundos: u64) -> Result<reqwest::Client, ErroNuvem> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(segundos))
        .build()
        .map_err(|e| ErroNuvem::Outro(e.to_string()))
}

/// Modelos do Groq que aceitam esquema. No modo "só JSON" o qwen às vezes punha
/// aspas soltas no meio da fala e o próprio Groq recusava a resposta (erro 400).
fn esquema_no_groq(modelo: &str) -> bool {
    modelo.starts_with("openai/gpt-oss") || modelo.starts_with("qwen/")
}

/// O corpo do pedido. Separado da rede para dar para testar.
fn montar_corpo(
    p: Provedor,
    modelo: &str,
    sistema: &str,
    prompt: &str,
    formato: &serde_json::Value,
    imagem: Option<&str>,
) -> serde_json::Value {
    let conteudo_usuario = match imagem {
        None => json!(prompt),
        Some(b64) => json!([
            { "type": "text", "text": prompt },
            { "type": "image_url", "image_url": { "url": format!("data:image/jpeg;base64,{b64}") } }
        ]),
    };
    let mut corpo = json!({
        "model": modelo,
        "messages": [
            { "role": "system", "content": sistema },
            { "role": "user", "content": conteudo_usuario }
        ],
        "temperature": 0.9,
        // Folga para modelos que "pensam" antes: com 256, o raciocínio comia o
        // limite e o JSON vinha cortado (era o motivo do gpt-oss ir tão mal).
        "max_tokens": 1500,
    });

    // Raciocínio longo não melhora uma frase de 80 letras, só atrasa.
    let esforco = if modelo.starts_with("qwen/") {
        Some("none")
    } else if modelo.starts_with("openai/gpt-oss") || modelo.starts_with("gemini-") {
        Some("low")
    } else {
        None
    };
    if let Some(e) = esforco {
        corpo["reasoning_effort"] = json!(e);
    }

    // Esquema de verdade onde o provedor aceita (o modelo fica OBRIGADO ao
    // formato); senão, só "tem que ser JSON". O zod confere tudo no front de todo jeito.
    corpo["response_format"] = if p == Provedor::Gemini || esquema_no_groq(modelo) {
        json!({ "type": "json_schema", "json_schema": { "name": "resposta", "schema": formato } })
    } else {
        json!({ "type": "json_object" })
    };
    corpo
}

/// Manda a conversa ao provedor e devolve o texto cru (o front valida com zod).
/// `imagem`: JPEG em base64 (só vem se a visão estiver ligada).
pub async fn conversar(
    p: Provedor,
    modelo: &str,
    sistema: &str,
    prompt: &str,
    formato: &serde_json::Value,
    imagem: Option<&str>,
) -> Result<String, ErroNuvem> {
    let chave = ler_chave(p).ok_or(ErroNuvem::SemChave)?;
    let corpo = montar_corpo(p, modelo, sistema, prompt, formato, imagem);

    let resposta = cliente(20)?
        .post(format!("{}/chat/completions", p.base()))
        .bearer_auth(chave)
        .json(&corpo)
        .send()
        .await
        .map_err(|e| ErroNuvem::Outro(format!("rede: {e}")))?;

    let status = resposta.status();
    let limites = ler_limites(resposta.headers());
    if status.as_u16() == 429 {
        let espera = resposta
            .headers()
            .get("retry-after")
            .and_then(|v| v.to_str().ok()?.parse::<f64>().ok())
            .map_or(60, |s| s.ceil() as u64);
        descansar(p, espera);
        registrar_uso(p, None, limites, true);
        return Err(ErroNuvem::Limite);
    }
    if !status.is_success() {
        let corpo: String = resposta.text().await.unwrap_or_default().chars().take(300).collect();
        return Err(ErroNuvem::Outro(format!("{status}: {corpo}")));
    }
    let dados: RespostaChat = resposta.json().await.map_err(|e| ErroNuvem::Outro(e.to_string()))?;
    registrar_uso(p, dados.usage.as_ref(), limites, false);
    dados
        .choices
        .into_iter()
        .next()
        .and_then(|c| c.message.content)
        .ok_or_else(|| ErroNuvem::Outro("resposta vazia".into()))
}

// ---------------------------------------------------------------- uso e limites
//
// Mostrado nas Configurações. O GROQ manda o limite em cada resposta
// (cabeçalhos x-ratelimit-*). O GEMINI não informa o limite restante pela API,
// então para ele mostramos o que o próprio Parça contou hoje.
// Fica salvo em uso.json (só números, nada do que foi conversado).

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct Limites {
    pedidos_restantes: Option<u64>,
    pedidos_limite: Option<u64>,
    tokens_restantes: Option<u64>,
    tokens_limite: Option<u64>,
    /// Quando o contador renova (texto do provedor, ex.: "2m59s").
    renova_pedidos: Option<String>,
    renova_tokens: Option<String>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct UsoProvedor {
    /// Dia (local) a que estes números se referem: "2026-11-26".
    dia: String,
    pedidos: u32,
    tokens_entrada: u64,
    tokens_saida: u64,
    /// Quantas vezes hoje o provedor respondeu 429 (limite).
    limites_atingidos: u32,
    /// Últimos limites informados pelo provedor (só o Groq informa).
    limites: Option<Limites>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
pub struct Uso {
    groq: UsoProvedor,
    gemini: UsoProvedor,
}

/// (arquivo uso.json, números). Definido em iniciar_uso, no começo do app.
static USO: Mutex<Option<(std::path::PathBuf, Uso)>> = Mutex::new(None);

pub fn iniciar_uso(pasta: &std::path::Path) {
    let arquivo = pasta.join("uso.json");
    let uso = std::fs::read_to_string(&arquivo).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
    if let Ok(mut g) = USO.lock() {
        *g = Some((arquivo, uso));
    }
}

/// Data local "AAAA-MM-DD" (pelo relógio do Windows).
fn hoje() -> String {
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    format!("{:04}-{:02}-{:02}", t.wYear, t.wMonth, t.wDay)
}

fn ler_limites(h: &reqwest::header::HeaderMap) -> Option<Limites> {
    let num = |nome: &str| h.get(nome)?.to_str().ok()?.parse::<u64>().ok();
    let txt = |nome: &str| Some(h.get(nome)?.to_str().ok()?.to_string());
    let l = Limites {
        pedidos_restantes: num("x-ratelimit-remaining-requests"),
        pedidos_limite: num("x-ratelimit-limit-requests"),
        tokens_restantes: num("x-ratelimit-remaining-tokens"),
        tokens_limite: num("x-ratelimit-limit-tokens"),
        renova_pedidos: txt("x-ratelimit-reset-requests"),
        renova_tokens: txt("x-ratelimit-reset-tokens"),
    };
    // Só devolve se o provedor mandou pelo menos um número.
    (l.pedidos_limite.is_some() || l.tokens_limite.is_some()).then_some(l)
}

fn registrar_uso(p: Provedor, tokens: Option<&TokensUsados>, limites: Option<Limites>, bateu_limite: bool) {
    let Ok(mut g) = USO.lock() else { return };
    let Some((arquivo, uso)) = g.as_mut() else { return };
    let u = match p {
        Provedor::Groq => &mut uso.groq,
        Provedor::Gemini => &mut uso.gemini,
    };
    let dia = hoje();
    if u.dia != dia {
        *u = UsoProvedor { dia, ..Default::default() }; // virou o dia: zera
    }
    u.pedidos += 1;
    if let Some(t) = tokens {
        u.tokens_entrada += t.prompt_tokens;
        u.tokens_saida += t.completion_tokens;
    }
    if bateu_limite {
        u.limites_atingidos += 1;
    }
    if limites.is_some() {
        u.limites = limites;
    }
    let _ = std::fs::write(arquivo, serde_json::to_string_pretty(uso).unwrap_or_default());
}

/// Para as Configurações. Se o dia virou e ainda não houve pedido, mostra zerado.
#[tauri::command]
pub fn uso_nuvem() -> Uso {
    let mut uso = USO.lock().ok().and_then(|g| g.as_ref().map(|(_, u)| u.clone())).unwrap_or_default();
    let dia = hoje();
    for u in [&mut uso.groq, &mut uso.gemini] {
        if u.dia != dia {
            *u = UsoProvedor { dia: dia.clone(), limites: u.limites.take(), ..Default::default() };
        }
    }
    uso
}

#[derive(Deserialize)]
struct ListaModelos {
    data: Vec<ModeloInfo>,
}
#[derive(Deserialize)]
struct ModeloInfo {
    id: String,
}

/// Modelos disponíveis na conta (para a lista nas Configurações).
#[tauri::command]
pub async fn listar_modelos_nuvem(provedor: String) -> Result<Vec<String>, String> {
    let p = Provedor::de(&provedor).ok_or("provedor desconhecido")?;
    let chave = ler_chave(p).ok_or("sem chave configurada")?;
    let lista: ListaModelos = cliente(10)
        .map_err(|e| e.to_string())?
        .get(format!("{}/models", p.base()))
        .bearer_auth(chave)
        .send()
        .await
        .map_err(|e| format!("rede: {e}"))?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    // O Gemini devolve "models/gemini-..."; o pedido usa só "gemini-...".
    let mut nomes: Vec<String> =
        lista.data.into_iter().map(|m| m.id.trim_start_matches("models/").to_string()).collect();
    nomes.sort();
    Ok(nomes)
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn so_provedores_conhecidos() {
        assert_eq!(Provedor::de("groq"), Some(Provedor::Groq));
        assert_eq!(Provedor::de("https://site-malicioso.com"), None);
        assert!(Provedor::Groq.base().starts_with("https://api.groq.com/"));
        assert!(Provedor::Gemini.base().starts_with("https://generativelanguage.googleapis.com/"));
    }

    #[test]
    fn cada_provedor_recebe_o_formato_que_aceita() {
        let esquema = json!({ "type": "object" });
        let g = montar_corpo(Provedor::Gemini, "gemini-3.5-flash-lite", "s", "p", &esquema, Some("QUJD"));
        assert_eq!(g["response_format"]["type"], "json_schema");
        assert_eq!(g["messages"][1]["content"][1]["image_url"]["url"], "data:image/jpeg;base64,QUJD");
        let q = montar_corpo(Provedor::Groq, "allam-2-7b", "s", "p", &esquema, None);
        assert_eq!(q["response_format"]["type"], "json_object");
        assert!(q.get("reasoning_effort").is_none());
    }

    #[test]
    fn quem_bateu_no_limite_descansa() {
        assert!(!descansando(Provedor::Groq));
        descansar(Provedor::Groq, 30);
        assert!(descansando(Provedor::Groq));
        assert!(!descansando(Provedor::Gemini));
    }

    #[test]
    fn chave_estranha_e_recusada() {
        assert!(salvar_chave("groq".into(), "curta".into()).is_err());
        assert!(salvar_chave("groq".into(), "tem espaço no meio da chave".into()).is_err());
        assert!(salvar_chave("site".into(), "gsk_abcdefghijklmnop".into()).is_err());
    }
}

#[cfg(test)]
mod testes_reais {
    // Usam as chaves de VERDADE do cofre do Windows (por isso #[ignore]).
    //   cargo test modelos_das_contas -- --ignored --nocapture
    #[test]
    #[ignore]
    fn modelos_das_contas() {
        for p in ["groq", "gemini"] {
            let r = tauri::async_runtime::block_on(super::listar_modelos_nuvem(p.into()));
            println!("== {p}: {r:?}");
        }
    }
}

#[cfg(test)]
mod teste_cofre {
    // Grava, lê e apaga uma chave FALSA num nome de teste ("buddy-teste"),
    // para conferir que o cofre do Windows funciona. Não toca nas chaves reais.
    #[test]
    #[ignore]
    fn cofre_funciona() {
        let e = keyring::Entry::new("buddy-teste", "groq").unwrap();
        e.set_password("chave_falsa_1234567890").unwrap();
        assert_eq!(e.get_password().unwrap(), "chave_falsa_1234567890");
        e.delete_credential().unwrap();
        println!("cofre OK");
    }
}

#[cfg(test)]
mod benchmark {
    // Benchmark com as chaves de VERDADE (por isso #[ignore]). A chave é lida do
    // cofre aqui dentro; o script TS só gera os pedidos e avalia as respostas.
    //   BUDDY_PEDIDOS=... BUDDY_RESPOSTAS=... BUDDY_ALVOS="gemini:modelo,groq:modelo" BUDDY_PAUSA_MS=4500
    //   cargo test benchmark_nuvem -- --ignored --nocapture
    #[derive(serde::Deserialize)]
    struct Pedido {
        cenario: usize,
        sistema: String,
        prompt: String,
        formato: serde_json::Value,
        imagem: Option<String>,
    }

    #[test]
    #[ignore]
    fn benchmark_nuvem() {
        let pedidos: Vec<Pedido> =
            serde_json::from_str(&std::fs::read_to_string(std::env::var("BUDDY_PEDIDOS").unwrap()).unwrap()).unwrap();
        let pausa: u64 = std::env::var("BUDDY_PAUSA_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(4500);
        let mut respostas = Vec::new();
        for alvo in std::env::var("BUDDY_ALVOS").unwrap().split(',') {
            let (prov, modelo) = alvo.split_once(':').unwrap();
            let p = super::Provedor::de(prov).unwrap();
            for (i, ped) in pedidos.iter().enumerate() {
                let inicio = std::time::Instant::now();
                let r = tauri::async_runtime::block_on(super::conversar(p, modelo, &ped.sistema, &ped.prompt, &ped.formato, ped.imagem.as_deref()));
                let ms = inicio.elapsed().as_millis() as u64;
                let (texto, erro) = match r {
                    Ok(t) => (Some(t), None),
                    Err(e) => (None, Some(e.to_string())),
                };
                println!("{alvo} {}/{} {ms} ms {}", i + 1, pedidos.len(), erro.as_deref().unwrap_or("ok"));
                respostas.push(serde_json::json!({ "alvo": alvo, "cenario": ped.cenario, "ms": ms, "texto": texto, "erro": erro }));
                // Respeita o limite por minuto do plano grátis.
                std::thread::sleep(std::time::Duration::from_millis(pausa));
            }
        }
        std::fs::write(std::env::var("BUDDY_RESPOSTAS").unwrap(), serde_json::to_string(&respostas).unwrap()).unwrap();
    }
}
