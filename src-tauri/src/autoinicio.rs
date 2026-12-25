//! "Iniciar com o Windows": uma linha no registro, na chave Run do SEU usuário
//! (não precisa de administrador). É o mesmo lugar que aparece em
//! Gerenciador de Tarefas → Aplicativos de inicialização.

use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
use windows::Win32::System::Registry::{
    RegDeleteKeyValueW, RegGetValueW, RegSetKeyValueW, HKEY_CURRENT_USER, REG_SZ, RRF_RT_REG_SZ,
};

const CHAVE: PCWSTR = w!(r"Software\Microsoft\Windows\CurrentVersion\Run");
const NOME: PCWSTR = w!("Parça");

#[tauri::command]
pub fn inicia_com_windows() -> bool {
    unsafe { RegGetValueW(HKEY_CURRENT_USER, CHAVE, NOME, RRF_RT_REG_SZ, None, None, None) }.is_ok()
}

#[tauri::command]
pub fn definir_inicio_com_windows(ligado: bool) -> Result<(), String> {
    let r = if ligado {
        // Em modo dev isto apontaria para o executável de teste, que só abre com o
        // servidor do Vite rodando: daria uma tela de erro a cada boot.
        if cfg!(debug_assertions) {
            return Err("só funciona no Parça instalado".into());
        }
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        // Aspas: o caminho pode ter espaços. O \0 fecha o texto (é como o Windows quer).
        let valor: Vec<u16> = format!("\"{}\"\0", exe.display()).encode_utf16().collect();
        let bytes = (valor.len() * 2) as u32;
        unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, CHAVE, NOME, REG_SZ.0, Some(valor.as_ptr().cast()), bytes) }
    } else {
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, CHAVE, NOME) }
    };
    if r.is_ok() || (!ligado && r == ERROR_FILE_NOT_FOUND) {
        Ok(())
    } else {
        Err(format!("o Windows recusou ({})", r.0))
    }
}
