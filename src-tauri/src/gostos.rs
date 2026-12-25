//! Onde os gostos aprendidos ficam guardados: `gostos.json`, ao lado da config.
//!
//! O que entra ali é decidido no TypeScript (src/gostos.ts): artistas que você
//! mais ouve, sugestões que aceitou ou recusou e coisas que você CONTOU ao Parça.
//! Nunca títulos de janela nem prints. Dá para ver e apagar tudo em
//! Configurações → Memória. Aqui é só ler e gravar, com um limite de tamanho.

use tauri::{AppHandle, Manager};

const MAX_BYTES: usize = 64 * 1024;

fn caminho(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_config_dir().map_err(|e| e.to_string())?.join("gostos.json"))
}

/// Texto vazio = ainda não aprendeu nada.
#[tauri::command]
pub fn ler_gostos(app: AppHandle) -> Result<String, String> {
    Ok(std::fs::read_to_string(caminho(&app)?).unwrap_or_default())
}

#[tauri::command]
pub fn salvar_gostos(app: AppHandle, json: String) -> Result<(), String> {
    if json.len() > MAX_BYTES || serde_json::from_str::<serde_json::Value>(&json).is_err() {
        return Err("gostos em formato inválido".into());
    }
    std::fs::write(caminho(&app)?, json).map_err(|e| e.to_string())
}
