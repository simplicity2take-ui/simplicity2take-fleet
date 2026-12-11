/* Generate portable copies of the portal with the same in-memory adapters as the browser tests. */
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const scenarios = {
  conference: ['Conferência de viagens', 'Em Atividade, abra Conferência e consulte 9 a 15/11/2026, um dia de cada vez. Procure AA-00-AA. Na terça-feira há apenas um serviço Bolt, no sábado apenas um Uber e no domingo só há ficha de turno.'],
  mileage: ['Quilómetros e ignição', 'Em Atividade, nos registos de turno selecione 10/11/2026 e consulte os quilómetros dos turnos. AA-00-AA tem CarTrack (120 km, apesar de declarar 100 km); BB-11-BB não tem CarTrack (50 km declarados). Consulte também a ignição no mesmo dia.'],
  transactions: ['Aquisição e venda', 'Em Viaturas, edite AA-00-AA. Abra Dados de aquisição ou Dados de venda, guarde uma versão e consulte o histórico.'],
  lifecycle: ['Gestão de viaturas e motoristas', 'Em Viaturas, edite AA-00-AA e guarde uma alteração de modelo. A viatura tem um motorista atribuído e um turno fictício em curso: tentar arquivar deve ser recusado. O botão de ensaio abaixo permite simular o encerramento do turno para testar o arquivo e a desativação.'],
  documents: ['Documentos da viatura', 'Na área Meus Documentos, abra Carta Verde fictícia. O ficheiro é uma imagem de ensaio sem validade legal. A inspeção expirada e os documentos da outra viatura não estão disponíveis ao motorista.'],
  driver: ['Portal do motorista · QR', 'Utilize APENAS driver@example.test e synthetic-password. Em Turnos, cole o código fictício aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa e reconheça AA-00-AA. Inicie o turno, recarregue a página e termine o turno. A sessão e os turnos fictícios ficam neste navegador.'],
  maintenance: ['Manutenção preventiva', 'Em Viaturas, edite AA-00-AA e abra Manutenção preventiva. Crie uma regra para Filtro sintético, com intervalo de 2 000 km e aviso de 200 km.']
};
const dest = process.argv[2];
if (!dest) throw Error('Indique uma pasta de saída.');
fs.mkdirSync(dest, {recursive:true});
const logo = 'data:image/jpeg;base64,' + fs.readFileSync(path.join(root,'simplicity2take-logo.jpeg')).toString('base64');
const policy = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
const script = js => '<script>' + js.replace(/<\/script/gi, '<\\/script') + '</script>';
for (const [id, [title, guide]] of Object.entries(scenarios)) {
  const fixture = require('../tests/fixtures/' + (id === 'mileage' ? 'conference' : id === 'driver' ? 'native-shifts' : id) + '.cjs');
  const portal = id === 'driver' ? 'teste/' : '';
  const html = read(portal+'index.html')
    .replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="' + policy + '">')
    .replace(/<link[^>]+rel="(?:manifest|apple-touch-icon)"[^>]*>/g, '')
    .replace(/<link[^>]+rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_, href) => {
      const asset = /^(\.\.\/|\.\/)?([\w-]+\.css)(?:\?.*)?$/.exec(href);
      if (!asset) throw Error('Estilo desconhecido: ' + href);
      return '<style>' + read((asset[1] === '../' ? '' : portal)+asset[2]) + '</style>';
    })
    .replace(/(?:\.\.\/|\.\/)simplicity2take-logo\.jpeg/g, logo)
    .replace(/<script src="([^"]+)"><\/script>/g, (_, src) => {
      if (src.includes('@supabase/supabase-js')) return script('(' + fixture.toString() + ')(' + (id === 'mileage' ? 'false,true' : String(id === 'maintenance' || id === 'conference')) + ');');
      if (src.startsWith('https://')) return '';
      const asset = /^(\.\.\/|\.\/)([\w-]+\.js)(?:\?.*)?$/.exec(src);
      if (!asset) throw Error('Recurso desconhecido: ' + src);
      let source = read((asset[1] === '../' ? '' : portal)+asset[2])
        .replace(/(const SUPABASE_URL = )"[^"]*";/g, '$1"https://fleet.invalid";')
        .replace(/(const SUPABASE_PUBLISHABLE_KEY = )"[^"]*";/g, '$1"offline-fixture";')
        .replaceAll('https://fleet.simplicity2take.com', 'https://fleet.invalid');
      if (asset[2] === 'app.js') {
        // Only the scenario adapter supplies people, vehicles and documents in this build.
        for (const [first, next, fields] of [
          ['users', 'recruitmentConfig', ['users','drivers','vehicles','documents']],
          ['applications', 'recruiterSession', ['applications']]
        ]) {
          const start = source.indexOf('  '+first+': [');
          const end = source.indexOf('  '+next+':', start);
          if (start < 0 || end < start) throw Error('Estrutura inicial do portal desconhecida.');
          source = source.slice(0,start) + fields.map(key=>'  '+key+': [],\n').join('') + source.slice(end);
        }
      }
      if (/sb_publishable_|https?:\/\/[^"' ]+\.supabase\.co/i.test(source)) throw Error('Configuração externa no ensaio offline.');
      return script(source);
    })
    .replace('<body>', () => '<body><aside style="padding:12px;background:#fff2c6;color:#202124" aria-label="Ambiente de validação"><strong>Fleet interno · Ensaio offline · '+title+'</strong><p>'+guide+' Todos os dados são fictícios. '+(id === 'driver' ? 'Não utilize credenciais reais.' : 'Recarregar repõe o cenário.')+'</p>'+(id==='lifecycle'?'<button type="button" onclick="window.lifecycleFixture.openShift=false;this.disabled=true;this.textContent=&quot;Turno fictício encerrado&quot;">Simular encerramento do turno</button>':'')+'</aside>');
  fs.writeFileSync(path.join(dest,id+'.html'), html);
}
