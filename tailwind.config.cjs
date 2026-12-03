// Mesmo comportamento do cdn.tailwindcss.com (Tailwind 3, configuração padrão),
// agora compilado no `npm run vendor` a partir das classes usadas no código.
module.exports = {
  content: ['./src/**/*.{ts,tsx}', './public/static/**/*.js', '!./public/static/vendor/**'],
  corePlugins: { preflight: true },
}
