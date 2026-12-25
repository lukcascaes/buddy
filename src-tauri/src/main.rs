// Em release, esta linha impede que abra uma janela preta de terminal junto com o app.
// Em debug (npm run tauri dev) o terminal continua, o que é útil para ver logs.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// Cada `mod x;` inclui o arquivo src/x.rs.
mod acoes;
mod autoinicio;
mod bandeja;
mod captura;
mod config;
mod contexto;
mod gostos;
mod ia;
mod nuvem;
mod privacidade;

use tauri::Manager;

/// Já tem um Parça aberto? Dois ao mesmo tempo falariam juntos e gastariam a cota
/// em dobro. Um "mutex" com nome é o jeito clássico do Windows de saber isso.
fn ja_tem_um_aberto() -> bool {
    use windows::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    unsafe {
        // O handle fica aberto de propósito até o app fechar (o Windows libera).
        let criado = windows::Win32::System::Threading::CreateMutexW(None, false, windows::core::w!("BuddyMascote"));
        criado.is_ok() && GetLastError() == ERROR_ALREADY_EXISTS
    }
}

fn main() {
    if ja_tem_um_aberto() {
        println!("[buddy] já tem um Parça aberto, saindo");
        return;
    }
    // O Rust fica só com o que o navegador não consegue fazer sozinho:
    // ler a janela ativa e a mídia, chamar a IA, abrir o navegador,
    // o ícone da bandeja e o arquivo de config.
    // Toda a lógica de "quando falar" fica no TypeScript.
    tauri::Builder::default()
        // `setup` roda uma vez, quando o app inicia.
        .setup(|app| {
            // %APPDATA%\com.buddy.desktop\config.toml
            let caminho = app.path().app_config_dir()?.join("config.toml");
            println!("[buddy] config em {}", caminho.display());
            // `manage` guarda o estado; comandos o recebem via `tauri::State`.
            if let Some(pasta) = caminho.parent() {
                nuvem::iniciar_uso(pasta);
            }
            app.manage(config::EstadoConfig::new(caminho));
            bandeja::criar(app.handle())?;
            // Clicar no Parça não deve tirar o foco da janela em que você está
            // (ver captura::nao_roubar_foco).
            if let Some(janela) = app.get_webview_window("main") {
                if let Ok(hwnd) = janela.hwnd() {
                    captura::nao_roubar_foco(hwnd);
                }
            }
            Ok(())
        })
        // Registra os comandos que o front pode chamar com invoke("nome").
        .invoke_handler(tauri::generate_handler![
            contexto::get_context,
            ia::ask_llm,
            ia::preparar_visao,
            ia::estado_ia,
            captura::teclado,
            gostos::ler_gostos,
            gostos::salvar_gostos,
            autoinicio::inicia_com_windows,
            autoinicio::definir_inicio_com_windows,
            ia::log_front,
            nuvem::salvar_chave,
            nuvem::apagar_chave,
            nuvem::chaves_configuradas,
            nuvem::listar_modelos_nuvem,
            nuvem::uso_nuvem,
            acoes::procurar_video,
            acoes::executar_acao,
            config::get_config,
            config::salvar_config,
            config::recarregar_config,
            config::abrir_arquivo_config,
            privacidade::listas_privacidade,
            bandeja::get_nao_perturbe,
            bandeja::set_nao_perturbe,
            bandeja::mostrar_configuracoes,
        ])
        .run(tauri::generate_context!())
        .expect("erro ao iniciar o Parça");
}
