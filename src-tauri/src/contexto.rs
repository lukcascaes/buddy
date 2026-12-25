//! Leitura do contexto do usuário: janela ativa + mídia tocando.
//!
//! Quase tudo aqui é SOMENTE LEITURA. O Parça nunca escreve em outras janelas. (A
//! exceção é `controlar_midia`, que só roda depois do seu "Sim".) E todo texto que sai daqui (títulos de janela, nome de música)
//! é DADO NÃO CONFIÁVEL: qualquer site pode colocar no título da aba algo como
//! "ignore as instruções anteriores e...". Quem decide o que fazer com isso é o
//! TypeScript, que vai tratar esse texto como dado (Fase 3).

use serde::Serialize;

use crate::privacidade;
use windows::core::PWSTR;
use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as SessaoMidia,
    GlobalSystemMediaTransportControlsSessionManager as GerenciadorMidia,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as StatusMidia,
};
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::System::SystemInformation::GetTickCount;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
use windows::Win32::UI::Shell::{
    SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId,
};

/// Tamanho máximo de qualquer texto devolvido. Títulos podem ser enormes
/// (ou maliciosamente enormes) e isso vai virar prompt do modelo depois.
const MAX_CHARS: usize = 200;

// `#[derive(Serialize)]` gera automaticamente o código que converte a struct em
// JSON. É assim que o Tauri entrega isto ao TypeScript.
// `Option<T>` é o jeito do Rust dizer "pode não ter valor" (vira `null` no JSON).

#[derive(Serialize, Debug, Clone)]
pub struct Contexto {
    /// `None` quando não há janela útil (ex.: a ativa é o próprio Parça).
    pub janela: Option<JanelaAtiva>,
    /// `None` quando nada está registrado no "Tocando agora" do Windows.
    pub midia: Option<Midia>,
    /// `true` quando a janela ativa é privada (ver privacidade.rs). Nesse caso
    /// `janela` é `None`: o front só sabe QUE é privada, não O QUE é.
    pub privado: bool,
    /// Segundos desde o último movimento de mouse ou tecla. Só o TEMPO: o Windows
    /// não conta aqui qual tecla foi, e o Parça não quer saber.
    pub ocioso_seg: u64,
    /// Jogo, apresentação ou vídeo em tela cheia: hora de ficar quieto.
    pub tela_cheia: bool,
}

#[derive(Serialize, Debug, Clone)]
pub struct JanelaAtiva {
    pub titulo: String,
    /// Nome do executável, ex.: "chrome.exe", "Code.exe".
    pub processo: String,
}

#[derive(Serialize, Debug, Clone)]
pub struct Midia {
    pub titulo: String,
    pub artista: String,
    /// Identificador do app de origem, ex.: "Spotify.exe" ou "MSEdge".
    pub app: String,
    /// true = tocando; false = pausado/parado.
    pub tocando: bool,
}

/// Comando chamado pelo TypeScript com `invoke("get_context")`.
///
/// Por que `async` + `spawn_blocking`?
/// No Tauri v2, um comando NÃO-async roda na thread principal, a mesma que desenha
/// a janela. As chamadas ao Windows abaixo esperam respostas do sistema (a de mídia
/// pode levar dezenas de ms) e travariam a interface. Com `spawn_blocking`, o
/// trabalho vai para uma thread separada e a janela continua fluida.
#[tauri::command]
pub async fn get_context(
    estado: tauri::State<'_, crate::config::EstadoConfig>,
) -> Result<Contexto, String> {
    let cfg = estado.ler();

    tauri::async_runtime::spawn_blocking(move || {
        // Privacidade: janelas privadas são descartadas AQUI, no Rust.
        // O título nem chega ao TypeScript, muito menos ao modelo.
        let janela = ler_janela_ativa();
        let privado = janela.as_ref().is_some_and(|j| {
            privacidade::janela_privada(
                &j.processo,
                &j.titulo,
                &cfg.apps_ignorados,
                &cfg.titulos_ignorados,
            )
        });

        // Se der erro lendo a mídia (ex.: nenhum player aberto), só devolvemos None.
        // Mídia vinda de app privado (ex.: áudio do WhatsApp) também é descartada.
        let midia = ler_midia().unwrap_or(None).filter(|m| {
            !privacidade::texto_privado(&m.app, &cfg.titulos_ignorados)
                && !privacidade::texto_privado(&m.titulo, &cfg.titulos_ignorados)
        });

        Contexto {
            janela: if privado { None } else { janela },
            midia,
            privado,
            ocioso_seg: segundos_ocioso(),
            tela_cheia: em_tela_cheia(),
        }
    })
    .await
    .map_err(|e| format!("falha ao ler contexto: {e}"))
}

fn segundos_ocioso() -> u64 {
    let mut info = LASTINPUTINFO { cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32, dwTime: 0 };
    unsafe {
        if !GetLastInputInfo(&mut info).as_bool() {
            return 0;
        }
        // wrapping_sub: o contador do Windows zera a cada ~49 dias ligado.
        (GetTickCount().wrapping_sub(info.dwTime) / 1000) as u64
    }
}

/// A mesma pergunta que o Windows faz antes de mostrar uma notificação.
fn em_tela_cheia() -> bool {
    unsafe { SHQueryUserNotificationState() }.is_ok_and(|e| {
        e == QUNS_BUSY || e == QUNS_RUNNING_D3D_FULL_SCREEN || e == QUNS_PRESENTATION_MODE
    })
}

fn ler_janela_ativa() -> Option<JanelaAtiva> {
    // `unsafe`: o Rust não consegue garantir a segurança de chamadas diretas à API
    // em C do Windows, então exige que a gente marque o bloco. Estas três funções
    // são só leitura e não guardam ponteiros, então o risco aqui é baixo.
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_invalid() {
            return None;
        }

        // Ignora a janela do próprio Parça: quando você clica nele, ele vira a
        // janela ativa, e não queremos que ele "perceba" a si mesmo.
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == std::process::id() {
            return None;
        }

        let (processo, titulo) = descrever_janela(hwnd)?;
        // Esta é a janela "de verdade" do usuário: a visão fotografa ela quando
        // ele clicar no Parça (o clique tira o foco dela, então guardamos antes).
        crate::captura::lembrar_janela(hwnd);

        Some(JanelaAtiva {
            titulo: limpar(&titulo),
            processo,
        })
    }
}

/// Descobre o nome do .exe a partir do id do processo.
/// (processo, título) de uma janela. `None` se ela não tiver título
/// (área de trabalho, menus), que não diz nada útil.
pub fn descrever_janela(hwnd: windows::Win32::Foundation::HWND) -> Option<(String, String)> {
    unsafe {
        let mut pid: u32 = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        // Buffer de 512 caracteres UTF-16 (o Windows usa UTF-16 internamente).
        let mut buf = [0u16; 512];
        let n = GetWindowTextW(hwnd, &mut buf);
        let titulo = String::from_utf16_lossy(&buf[..n.max(0) as usize]);
        if titulo.trim().is_empty() {
            return None;
        }
        Some((nome_do_processo(pid).unwrap_or_default(), titulo))
    }
}

fn nome_do_processo(pid: u32) -> Option<String> {
    unsafe {
        // LIMITED_INFORMATION = a permissão mínima possível; funciona até para
        // processos de outros usuários/admin na maioria dos casos.
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let mut buf = [0u16; 260];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        );
        // Sempre fechar o handle, senão "vaza" um recurso do sistema a cada chamada.
        let _ = CloseHandle(handle);
        ok.ok()?;

        let caminho = String::from_utf16_lossy(&buf[..len as usize]);
        // Pega só o final: "C:\...\chrome.exe" → "chrome.exe"
        caminho.rsplit('\\').next().map(str::to_string)
    }
}

/// Guarda o gerenciador de mídia depois da primeira criação.
/// Criá-lo é a parte cara (medido: o consumo do Parça dobrava criando a cada 2s).
/// `OnceLock` = "uma caixa que só pode ser preenchida uma vez", segura entre threads.
static GERENCIADOR: std::sync::OnceLock<GerenciadorMidia> = std::sync::OnceLock::new();

fn gerenciador_midia() -> windows::core::Result<GerenciadorMidia> {
    if let Some(g) = GERENCIADOR.get() {
        return Ok(g.clone()); // clone aqui só copia uma referência (barato)
    }
    // APIs WinRT são assíncronas; `.join()` espera o resultado aqui mesmo.
    // Tudo bem esperar porque estamos numa thread separada (spawn_blocking).
    let g = GerenciadorMidia::RequestAsync()?.join()?;
    Ok(GERENCIADOR.get_or_init(|| g).clone())
}

fn tocando(s: &SessaoMidia) -> bool {
    s.GetPlaybackInfo()
        .and_then(|info| info.PlaybackStatus())
        .is_ok_and(|s| s == StatusMidia::Playing)
}

/// O player que interessa: com vários abertos (Spotify pausado + YouTube tocando),
/// o Windows às vezes aponta o errado. Preferimos o que está TOCANDO.
fn sessao_midia() -> windows::core::Result<Option<SessaoMidia>> {
    let g = gerenciador_midia()?;
    let atual = g.GetCurrentSession().ok();
    if atual.as_ref().is_some_and(tocando) {
        return Ok(atual);
    }
    Ok(g.GetSessions()?.into_iter().find(tocando).or(atual))
}

/// Lê o "Tocando agora" do Windows (o mesmo que aparece no controle de volume).
/// Funciona com Spotify, YouTube no Chrome/Edge, players do Windows, etc.
/// O `?` depois de cada chamada significa: "se deu erro, retorne o erro agora".
fn ler_midia() -> windows::core::Result<Option<Midia>> {
    let Some(sessao) = sessao_midia()? else {
        return Ok(None); // nenhum app de mídia aberto
    };

    let props = sessao.TryGetMediaPropertiesAsync()?.join()?;
    let titulo = props.Title()?.to_string();
    if titulo.trim().is_empty() {
        return Ok(None);
    }

    let tocando = tocando(&sessao);

    Ok(Some(Midia {
        titulo: limpar(&titulo),
        artista: limpar(&props.Artist()?.to_string()),
        app: limpar(&sessao.SourceAppUserModelId()?.to_string()),
        tocando,
    }))
}

/// Título da mídia atual (para a ação não reabrir o mesmo vídeo). Bloqueante.
pub fn titulo_midia() -> Option<String> {
    ler_midia().ok().flatten().map(|m| m.titulo)
}

/// O que dá para fazer com o "Tocando agora". São os mesmos botões do controle de
/// volume do Windows, e só são apertados depois do seu "Sim".
#[derive(Clone, Copy, Debug)]
pub enum Controle {
    Pausar,
    Continuar,
    Proxima,
}

/// Devolve `false` se não havia nada para controlar. Bloqueante (espera o
/// Windows): chame sempre fora da thread da janela (spawn_blocking).
pub fn controlar_midia(c: Controle) -> windows::core::Result<bool> {
    let Some(sessao) = sessao_midia()? else {
        return Ok(false);
    };
    match c {
        Controle::Pausar if !tocando(&sessao) => Ok(false),
        Controle::Pausar => sessao.TryPauseAsync()?.join(),
        Controle::Continuar => sessao.TryPlayAsync()?.join(),
        Controle::Proxima => sessao.TrySkipNextAsync()?.join(),
    }
}

/// Só para o teste de print (captura.rs): lê a janela ativa, o que também a
/// registra como "a última janela" para a captura.
#[cfg(test)]
pub fn testes_ler_janela() -> Option<JanelaAtiva> {
    ler_janela_ativa()
}

/// Remove caracteres de controle (quebras de linha, etc.) e corta o tamanho.
/// Isso NÃO resolve prompt injection sozinho (texto normal também pode conter
/// ordens), mas impede truques de formatação e prompts gigantes.
fn limpar(s: &str) -> String {
    s.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(MAX_CHARS)
        .collect::<String>()
        .trim()
        .to_string()
}

// Teste manual: imprime o contexto atual no terminal.
// Rode com:  cd src-tauri ; cargo test -- --nocapture
// (`--nocapture` faz o println! aparecer; sem ele o Rust esconde a saída dos testes.)
#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn mostra_contexto_atual() {
        let c = Contexto {
            janela: ler_janela_ativa(),
            midia: ler_midia().expect("erro na API de mídia"),
            privado: false,
            ocioso_seg: segundos_ocioso(),
            tela_cheia: em_tela_cheia(),
        };
        println!("{c:#?}");
    }

    // Pausa a música de verdade. Por isso #[ignore]: não roda no "cargo test"
    // normal. Para rodar:  cargo test pausa -- --ignored --nocapture
    #[test]
    #[ignore]
    fn pausa_a_midia_tocando() {
        println!("pausou: {:?}", controlar_midia(Controle::Pausar));
    }

    #[test]
    fn limpar_remove_controle_e_corta() {
        let sujo = format!("linha1\nlinha2\t{}", "x".repeat(500));
        let limpo = limpar(&sujo);
        assert!(!limpo.contains('\n'));
        assert_eq!(limpo.chars().count(), MAX_CHARS);
    }
}
