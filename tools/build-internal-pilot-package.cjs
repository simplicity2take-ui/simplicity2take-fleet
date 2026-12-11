/* Build a strictly offline manager acceptance package, never a deployment. */
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
const entries=[
  ['conference','Conferência de viagens','Comparar viagens Uber e Bolt por dia e matrícula.'],
  ['mileage','Quilómetros e ignição','Confirmar prioridade do Cartrack e leituras por declarar.'],
  ['transactions','Aquisição e venda','Guardar revisões e consultar o histórico da viatura.'],
  ['lifecycle','Viaturas e motoristas','Testar arquivo, desativação e bloqueio com turno aberto.'],
  ['documents','Documentos','Consultar apenas os ficheiros fictícios autorizados.'],
  ['driver','Portal do motorista','Reconhecer QR fictício, iniciar, recuperar e terminar turno.'],
  ['maintenance','Manutenção preventiva','Criar regra fictícia e verificar o estado.']
];
const hash=b=>createHash('sha256').update(b).digest('hex');
function build(out,commit){
  if(!out||! /^[0-9a-f]{40}$/.test(commit||''))throw Error('Indique uma pasta nova e o SHA integral do commit verificado.');
  const dest=path.resolve(out);
  if(fs.existsSync(dest))throw Error('A pasta de saída já existe; não será substituída.');
  fs.mkdirSync(dest,{recursive:true});
  // The existing generator removes production configuration and blocks connections.
  execFileSync(process.execPath,[path.join(root,'tools/build-internal-preview.cjs'),dest],{stdio:'pipe'});
  const files=entries.map(([id,title,guide])=>{
    const file=id+'.html',content=fs.readFileSync(path.join(dest,file));
    const text=content.toString('utf8');
    if(!text.includes("connect-src 'none'")||!text.includes('Fleet interno · Ensaio offline')||
      /sb_publishable_|https?:\/\/[^"' ]+\.supabase\.co|https:\/\/fleet\.simplicity2take\.com/i.test(text))
      throw Error('Ensaio não isolado: '+file);
    return {file,title,guide,bytes:content.length,sha256:hash(content)};
  });
  const html=`<!doctype html><html lang="pt-PT"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'"><title>Fleet V1 · Validação interna</title><style>body{font:16px/1.6 system-ui,sans-serif;max-width:760px;margin:2rem auto;padding:0 1rem;color:#172125}h1{line-height:1.2}aside{background:#fff2c6;padding:1rem;border-radius:8px}article{padding:1rem 0;border-bottom:1px solid #ddd}a{color:#075b9c;font-weight:650}code{overflow-wrap:anywhere;font-size:.8rem}small{display:block;color:#444}</style></head><body><h1>SIMPLICITY2TAKE FLEET</h1><h2>V1 interna · Ensaio do gestor</h2><aside><strong>Ambiente offline — apenas dados fictícios.</strong><p>Não introduza credenciais reais. Nenhuma operação altera a frota. A aprovação destes cenários não autoriza publicação ou ativação de integrações.</p></aside><p>Revisão de origem: <code>${commit}</code></p>${files.map(x=>`<article><a href="${x.file}">${x.title}</a><p>${x.guide}</p><small>Registar: aprovado / falhou / não executado, com observação sem dados reais.</small></article>`).join('')}<p>Abra cada página no navegador. O cenário do motorista conserva dados fictícios no armazenamento local; os cenários administrativos recomeçam ao recarregar.</p><p>Registe o resultado separadamente. Este pacote não é instalação, backup nem aprovação da produção.</p></body></html>`;
  fs.writeFileSync(path.join(dest,'index.html'),html);
  const index=Buffer.from(html);
  const manifest={schemaVersion:1,commit,environment:'offline-synthetic',productionAuthorization:false,files:[{file:'index.html',bytes:index.length,sha256:hash(index)},...files]};
  fs.writeFileSync(path.join(dest,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
  return manifest;
}
if(require.main===module){
  const [out,commit]=process.argv.slice(2);
  try{
    // Do not accept an unverified label for a repository checkout.
    const actual=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
    if(actual!==commit)throw Error('O SHA indicado não corresponde ao checkout.');
    if(execFileSync('git',['status','--porcelain','--untracked-files=all'],{cwd:root,encoding:'utf8'}).trim())throw Error('Checkout com alterações não registadas.');
    const m=build(out,commit);console.log('Pacote offline: '+m.files.length+' páginas; commit '+m.commit);
  }catch(e){console.error(e.message);process.exitCode=1;}
}
module.exports={build};
