// Gera src-tauri/icons/icon.ico a partir de src-tauri/icons/icon.png.
//
// Por que existe: o "npx tauri icon" grava TODOS os tamanhos do .ico em PNG, e o
// Windows (Explorer) não desenha PNG em 16/32/48 → atalhos com ícone genérico.
// Aqui os tamanhos pequenos vão em BMP e só o 256 em PNG (o que o Windows espera).
//
// Uso (precisa do ffmpeg):
//   P=pasta_temporaria
//   for t in 16 24 32 48 64; do ffmpeg -y -i src-tauri/icons/icon.png -vf scale=$t:$t:flags=lanczos -f rawvideo -pix_fmt bgra $P/$t.raw; done
//   ffmpeg -y -i src-tauri/icons/icon.png -vf scale=256:256:flags=lanczos $P/256.png
//   node scripts/montar-ico.cjs $P src-tauri/icons/icon.ico
// Monta um .ico "à moda antiga": BMP (DIB) nos tamanhos pequenos e PNG só no 256.
// O Windows não desenha bem PNG dentro de .ico em 16/32/48 (por isso o ícone genérico).
const fs = require("fs");
const [pasta, saida] = process.argv.slice(2);
const pequenos = [16, 24, 32, 48, 64];
const imagens = [];
for (const t of pequenos) {
  const bgra = fs.readFileSync(`${pasta}/${t}.raw`); // linhas de cima para baixo
  const linhaMascara = Math.ceil(t / 32) * 4;
  const cab = Buffer.alloc(40);
  cab.writeUInt32LE(40, 0); cab.writeInt32LE(t, 4); cab.writeInt32LE(t * 2, 8); // altura dobrada (cor + máscara)
  cab.writeUInt16LE(1, 12); cab.writeUInt16LE(32, 14); cab.writeUInt32LE(0, 16);
  cab.writeUInt32LE(t * t * 4 + linhaMascara * t, 20);
  const pixels = Buffer.alloc(t * t * 4);
  for (let y = 0; y < t; y++) bgra.copy(pixels, (t - 1 - y) * t * 4, y * t * 4, (y + 1) * t * 4); // BMP é de baixo para cima
  const mascara = Buffer.alloc(linhaMascara * t); // transparência vem do alfa; máscara toda 0
  imagens.push({ t, dados: Buffer.concat([cab, pixels, mascara]) });
}
imagens.push({ t: 256, dados: fs.readFileSync(`${pasta}/256.png`) });
const cabeca = Buffer.alloc(6); cabeca.writeUInt16LE(1, 2); cabeca.writeUInt16LE(imagens.length, 4);
let offset = 6 + 16 * imagens.length;
const entradas = imagens.map(({ t, dados }) => {
  const e = Buffer.alloc(16);
  e.writeUInt8(t === 256 ? 0 : t, 0); e.writeUInt8(t === 256 ? 0 : t, 1);
  e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6); e.writeUInt32LE(dados.length, 8); e.writeUInt32LE(offset, 12);
  offset += dados.length;
  return e;
});
fs.writeFileSync(saida, Buffer.concat([cabeca, ...entradas, ...imagens.map((i) => i.dados)]));
console.log(`ok: ${saida} (${imagens.length} imagens)`);
