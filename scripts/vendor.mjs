// Copia as bibliotecas de terceiros de node_modules para public/static/vendor.
// Antes elas vinham de CDN em tempo de execução: se o jsDelivr ou o
// cdn.tailwindcss.com falhasse, nenhuma chamada de API saía (axios) e a tela
// abria sem estilo. Agora o app depende só do próprio servidor.
//
// Os arquivos gerados ficam versionados — o build do Render não precisa das
// devDependencies. Rode `npm run vendor` depois de trocar a versão de alguma
// biblioteca ou de usar classe Tailwind nova; o CI falha se esquecer.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const raiz = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const nm = (p) => path.join(raiz, 'node_modules', p)
const destino = path.join(raiz, 'public/static/vendor')
fs.mkdirSync(path.join(destino, 'webfonts'), { recursive: true })
fs.mkdirSync(path.join(destino, 'fonts'), { recursive: true })

const copiar = (de, para) => fs.copyFileSync(nm(de), path.join(destino, para))
copiar('axios/dist/axios.min.js', 'axios.min.js')
copiar('chart.js/dist/chart.umd.js', 'chart.umd.min.js')
copiar('xlsx/dist/xlsx.full.min.js', 'xlsx.full.min.js')
copiar('jspdf/dist/jspdf.umd.min.js', 'jspdf.umd.min.js')
copiar('pdfjs-dist/build/pdf.min.js', 'pdf.min.js')
copiar('pdfjs-dist/build/pdf.worker.min.js', 'pdf.worker.min.js')

// Font Awesome: só woff2 (todo navegador atual), sem as cópias .ttf.
let fa = fs.readFileSync(nm('@fortawesome/fontawesome-free/css/all.min.css'), 'utf8')
fa = fa.replace(/,url\(\.\.\/webfonts\/[^)]+\.ttf\) format\("truetype"\)/g, '')
       .replace(/\.\.\/webfonts\//g, 'webfonts/')
fs.writeFileSync(path.join(destino, 'fontawesome.min.css'), fa)
for (const f of fs.readdirSync(nm('@fortawesome/fontawesome-free/webfonts')))
  if (f.endsWith('.woff2')) copiar(`@fortawesome/fontawesome-free/webfonts/${f}`, `webfonts/${f}`)

// Fontes da página inicial (antes do Google Fonts).
const fontes = [['inter', 'Inter', [400, 500, 600, 700, 800]], ['jetbrains-mono', 'JetBrains Mono', [500, 600, 700]]]
let css = ''
for (const [pkg, familia, pesos] of fontes) for (const p of pesos) {
  const arq = `${pkg}-latin-${p}-normal.woff2`
  copiar(`@fontsource/${pkg}/files/${arq}`, `fonts/${arq}`)
  css += `@font-face{font-family:"${familia}";font-style:normal;font-weight:${p};font-display:swap;src:url(fonts/${arq}) format("woff2")}\n`
}
fs.writeFileSync(path.join(destino, 'fonts.css'), css)

// Tailwind compilado (antes: o compilador de demonstração rodando no navegador).
execFileSync(nm('.bin/tailwindcss'), ['-c', path.join(raiz, 'tailwind.config.cjs'),
  '-i', path.join(raiz, 'src/tailwind.css'), '-o', path.join(destino, 'tailwind.css'), '--minify'],
  { stdio: ['ignore', 'ignore', 'inherit'] })
console.log('✓ vendor atualizado em public/static/vendor')
