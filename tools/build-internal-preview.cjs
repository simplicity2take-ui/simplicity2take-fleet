/* Generate portable copies of the portal with the same in-memory adapters as the browser tests. */
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const scenarios = {
  conference: ['Conferência de viagens', 'Em Atividade, abra Conferência e escolha 10/11/2026. Procure AA-00-AA e abra o serviço Bolt para conferir a entrada e a saída.'],
  transactions: ['Aquisição e venda', 'Em Viaturas, edite AA-00-AA. Abra Dados de aquisição ou Dados de venda, guarde uma versão e consulte o histórico.'],
  maintenance: ['Manutenção preventiva', 'Em Viaturas, edite AA-00-AA e abra Manutenção preventiva. Crie uma regra para Filtro sintético, com intervalo de 2 000 km e aviso de 200 km.']
};
const dest = process.argv[2];
if (!dest) throw Error('Indique uma pasta de saída.');
fs.mkdirSync(dest, {recursive:true});
const logo = 'data:image/jpeg;base64,' + fs.readFileSync(path.join(root,'simplicity2take-logo.jpeg')).toString('base64');
const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
const script = js => '<script>' + js.replace(/<\/script/gi, '<\\/script') + '</script>';
for (const [id, [title, guide]] of Object.entries(scenarios)) {
  const fixture = require('../tests/fixtures/' + id + '.cjs');
  const html = read('index.html')
    .replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="' + policy + '">')
    .replace(/<link[^>]+rel="(?:manifest|apple-touch-icon)"[^>]*>/g, '')
    .replace(/<link[^>]+rel="stylesheet"[^>]*>/, () => '<style>' + read('styles.css') + '</style>')
    .replaceAll('./simplicity2take-logo.jpeg', logo)
    .replace(/<script src="([^"]+)"><\/script>/g, (_, src) => {
      if (src.includes('@supabase/supabase-js')) return script('(' + fixture.toString() + ')(' + (id === 'maintenance') + ');');
      if (src.startsWith('https://')) return '';
      const asset = /^\.\/([\w-]+\.js)(?:\?.*)?$/.exec(src);
      if (!asset) throw Error('Recurso desconhecido: ' + src);
      return script(read(asset[1]));
    })
    .replace('<body>', () => '<body><aside style="padding:12px;background:#fff2c6;color:#202124" aria-label="Ambiente de validação"><strong>Fleet interno · Ensaio offline · '+title+'</strong><p>'+guide+' Todos os dados são fictícios. Recarregar repõe o cenário.</p></aside>');
  fs.writeFileSync(path.join(dest,id+'.html'), html);
}
