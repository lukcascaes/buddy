//! Visão: print da janela ativa, para o modelo de visão "enxergar" a tela.
//!
//! Regras (privacidade e segurança):
//! - SÓ a janela em que você estava (não a tela inteira, não outras janelas);
//! - NUNCA de janela privada (privacidade.rs vale aqui também);
//! - nunca salvo em disco; a imagem vive só na memória até ir para a IA;
//! - só acontece quando VOCÊ pede, e só se a visão estiver ligada nas Configurações;
//! - não passa pelo front (o TypeScript nem vê a imagem).
//!
//! Por que "a última janela" e não "a janela ativa agora"?
//! A visão roda quando você CLICA no Parça, e o clique deixa o próprio Parça
//! como janela ativa. Então lembramos a última janela de verdade (atualizada
//! a cada leitura de contexto) e fotografamos ela.

use base64::Engine;
use std::ffi::c_void;
use std::sync::atomic::{AtomicIsize, Ordering};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleBitmap, CreateCompatibleDC, DeleteDC, DeleteObject, GetDC, GetDIBits,
    ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
};
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::UI::HiDpi::GetDpiForWindow;
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowLongPtrW, GetWindowRect, GetWindowThreadProcessId, IsIconic,
    IsWindow, SetForegroundWindow, SetWindowLongPtrW, GWL_EXSTYLE, WS_EX_NOACTIVATE,
};

/// O HWND é um ponteiro, e ponteiros não podem ser compartilhados entre threads
/// em Rust. Guardamos o NÚMERO dele num AtomicIsize (seguro entre threads).
static ULTIMA_JANELA: AtomicIsize = AtomicIsize::new(0);

/// Lado maior da imagem enviada. Mais que isso só deixa o modelo lento;
/// 1024 px ainda dá para ler texto de tamanho normal.
const LADO_MAX: u32 = 1024;

/// PW_RENDERFULLCONTENT: pede para a janela se desenhar por completo, inclusive
/// conteúdo acelerado por GPU (Chrome/Edge). Sem isso, navegadores saem pretos.
const PW_RENDERFULLCONTENT: u32 = 2;

/// Marca a janela do Parça como "não ativável" (WS_EX_NOACTIVATE).
///
/// Bug real: clicar no Parça tirava o foco da janela em que você estava. E como
/// a "última janela" só era atualizada a cada 2 s, clicar no vídeo e logo segurar
/// o Parça fotografava a janela ANTERIOR (no teste, o Claude em vez do YouTube).
/// Com este estilo, o clique chega ao Parça, mas a janela ativa continua sendo a
/// sua. De quebra resolve o ponto fraco "clicar no Parça rouba o foco".
pub fn nao_roubar_foco(hwnd: HWND) {
    unsafe {
        let estilo = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, estilo | WS_EX_NOACTIVATE.0 as isize);
    }
}

/// Liga/desliga o teclado no Parça, para a caixinha de resposta.
///
/// O normal dele é `nao_roubar_foco`, e uma janela que não ativa não recebe
/// teclas. Então, só enquanto você escreve, tiramos o estilo e pegamos o foco;
/// ao terminar, devolvemos o foco para a janela em que você estava.
#[tauri::command]
pub fn teclado(janela: tauri::WebviewWindow, ligado: bool) -> Result<(), String> {
    let hwnd = janela.hwnd().map_err(|e| e.to_string())?;
    if ligado {
        unsafe {
            let estilo = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, estilo & !(WS_EX_NOACTIVATE.0 as isize));
        }
        return janela.set_focus().map_err(|e| e.to_string());
    }
    nao_roubar_foco(hwnd);
    unsafe {
        // Só devolve se o foco ainda é nosso: se você já clicou em outra janela,
        // puxar a antiga de volta seria roubar o foco de novo.
        let anterior = HWND(ULTIMA_JANELA.load(Ordering::Relaxed) as *mut c_void);
        if GetForegroundWindow() == hwnd && IsWindow(Some(anterior)).as_bool() {
            let _ = SetForegroundWindow(anterior);
        }
    }
    Ok(())
}

/// A janela a fotografar: a ativa AGORA, se não for o próprio Parça; senão, a
/// última janela de verdade que vimos.
fn janela_alvo() -> HWND {
    unsafe {
        let ativa = GetForegroundWindow();
        let mut pid = 0u32;
        GetWindowThreadProcessId(ativa, Some(&mut pid));
        if !ativa.is_invalid() && pid != std::process::id() {
            return ativa;
        }
    }
    HWND(ULTIMA_JANELA.load(Ordering::Relaxed) as *mut c_void)
}

/// Chamado pelo contexto.rs a cada leitura: "esta é a janela em que o usuário está".
pub fn lembrar_janela(hwnd: HWND) {
    ULTIMA_JANELA.store(hwnd.0 as isize, Ordering::Relaxed);
}

/// Print da última janela, como JPEG em base64. `None` se não houver janela,
/// se ela for privada, minimizada ou se a captura falhar.
pub fn capturar(apps_extra: &[String], titulos_extra: &[String]) -> Option<String> {
    let hwnd = janela_alvo();
    if hwnd.is_invalid() {
        println!("[buddy] visão: nenhuma janela lembrada ainda");
        return None;
    }

    // Confere a privacidade AGORA (o título pode ter mudado desde a última leitura).
    let Some((processo, titulo)) = crate::contexto::descrever_janela(hwnd) else {
        println!("[buddy] visão: a janela lembrada não existe mais ou não tem título");
        return None;
    };
    if crate::privacidade::janela_privada(&processo, &titulo, apps_extra, titulos_extra) {
        println!("[buddy] visão: janela privada, não capturei");
        return None;
    }

    let Some((largura, altura, mut bgra)) = (unsafe { capturar_bgra(hwnd) }) else {
        println!("[buddy] visão: não consegui desenhar {processo} (minimizada ou o Windows recusou)");
        return None;
    };

    // PRIVACIDADE (falha achada no teste real): em navegadores, o print incluía
    // a barra de ABAS e de favoritos. O filtro só olha o título da aba ATIVA;
    // uma aba "Nubank" aberta ao lado iria parar na imagem. Cortamos o topo.
    let mut altura = altura;
    if eh_navegador(&processo) {
        // ~140 px a 100% de escala; acompanha a escala do Windows (125%, 150%...).
        let dpi = unsafe { GetDpiForWindow(hwnd) }.max(96);
        let corte = ((140 * dpi / 96) as u32).min(altura / 3);
        bgra.drain(..(corte * largura * 4) as usize);
        altura -= corte;
    }
    let jpeg = codificar(largura, altura, &bgra)?;
    println!("[buddy] visão: capturei {processo} ({largura}x{altura}, {} KB)", jpeg.len() / 1024);
    Some(base64::engine::general_purpose::STANDARD.encode(jpeg))
}

/// Navegadores: o topo da janela tem abas e favoritos (ver `capturar`).
fn eh_navegador(processo: &str) -> bool {
    const NAVEGADORES: [&str; 7] =
        ["msedge.exe", "chrome.exe", "firefox.exe", "brave.exe", "opera.exe", "vivaldi.exe", "arc.exe"];
    NAVEGADORES.iter().any(|n| n.eq_ignore_ascii_case(processo))
}

/// Desenha a janela num bitmap na memória e devolve os pixels (azul, verde,
/// vermelho, alfa). Tudo `unsafe` porque é a API GDI do Windows, em C.
/// Cada recurso criado aqui é liberado antes de sair (senão vaza memória do sistema).
unsafe fn capturar_bgra(hwnd: HWND) -> Option<(u32, u32, Vec<u8>)> {
    if !IsWindow(Some(hwnd)).as_bool() || IsIconic(hwnd).as_bool() {
        return None; // fechada ou minimizada
    }
    let mut r = RECT::default();
    GetWindowRect(hwnd, &mut r).ok()?;
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    if w <= 0 || h <= 0 || w > 10_000 || h > 10_000 {
        return None;
    }

    let tela = GetDC(None);
    let mem = CreateCompatibleDC(Some(tela));
    let bitmap = CreateCompatibleBitmap(tela, w, h);
    let anterior = SelectObject(mem, bitmap.into());

    let desenhou = PrintWindow(hwnd, mem, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool();

    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h, // negativo = linhas de cima para baixo (o normal em imagens)
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut pixels = vec![0u8; (w * h * 4) as usize];
    let linhas = GetDIBits(
        mem,
        bitmap,
        0,
        h as u32,
        Some(pixels.as_mut_ptr() as *mut c_void),
        &mut info,
        DIB_RGB_COLORS,
    );

    // Limpeza, na ordem inversa da criação.
    SelectObject(mem, anterior);
    let _ = DeleteObject(bitmap.into());
    let _ = DeleteDC(mem);
    ReleaseDC(None, tela);

    (desenhou && linhas == h).then_some((w as u32, h as u32, pixels))
}

/// BGRA → RGB, reduz para no máximo LADO_MAX e comprime em JPEG.
fn codificar(largura: u32, altura: u32, bgra: &[u8]) -> Option<Vec<u8>> {
    let rgb: Vec<u8> = bgra.chunks_exact(4).flat_map(|p| [p[2], p[1], p[0]]).collect();
    let mut img = image::RgbImage::from_raw(largura, altura, rgb)?;

    // Janela toda preta = captura falhou (acontece com alguns apps/vídeos protegidos).
    if img.pixels().all(|p| p.0 == [0, 0, 0]) {
        println!("[buddy] visão: a janela saiu toda preta, ignorando");
        return None;
    }

    let maior = largura.max(altura);
    if maior > LADO_MAX {
        let escala = LADO_MAX as f32 / maior as f32;
        let (nw, nh) = ((largura as f32 * escala) as u32, (altura as f32 * escala) as u32);
        img = image::imageops::resize(&img, nw.max(1), nh.max(1), image::imageops::FilterType::Triangle);
    }

    let mut saida = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut saida, 80)
        .encode_image(&img)
        .ok()?;
    Some(saida)
}

#[cfg(test)]
mod testes {
    use super::*;

    #[test]
    fn imagem_grande_e_reduzida() {
        let (w, h) = (2000u32, 1000u32);
        let bgra = vec![120u8; (w * h * 4) as usize];
        let jpeg = codificar(w, h, &bgra).expect("deveria codificar");
        let img = image::load_from_memory(&jpeg).unwrap();
        assert_eq!((img.width(), img.height()), (1024, 512));
    }

    #[test]
    fn imagem_toda_preta_e_ignorada() {
        assert!(codificar(10, 10, &vec![0u8; 400]).is_none());
    }
}

#[cfg(test)]
mod teste_real {
    // Tira um print DE VERDADE da janela ativa e salva em BUDDY_PRINT_TESTE.
    // Por isso #[ignore]. Para rodar:
    //   $env:BUDDY_PRINT_TESTE="C:\caminho\teste.jpg"; cargo test print -- --ignored --nocapture
    #[test]
    #[ignore]
    fn print_da_janela_ativa() {
        use base64::Engine;
        let janela = crate::contexto::testes_ler_janela();
        println!("janela ativa: {janela:?}");
        let b64 = super::capturar(&[], &[]).expect("não capturou");
        let jpeg = base64::engine::general_purpose::STANDARD.decode(b64).unwrap();
        let destino = std::env::var("BUDDY_PRINT_TESTE").expect("defina BUDDY_PRINT_TESTE");
        std::fs::write(&destino, jpeg).unwrap();
        println!("salvo em {destino}");
    }
}
