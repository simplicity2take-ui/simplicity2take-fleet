# Primeira versão interna do Fleet

Candidata de integração para a SIMPLICITY2TAKE, preparada em 4 de dezembro de 2026 sobre o ramo principal no commit `709f942`. A aceitação operacional está pendente. Os resultados abaixo provêm de dados fictícios.

**Atualização de 9 de dezembro:** a candidata inclui a aplicação integral Bolt atómica, reserva global, recibos idempotentes e recuperação administrativa auditada. Os ensaios isolados cobrem os dois portais, o handler e as migrações. Os registos históricos de desenvolvimento no fim deste documento descrevem o estado de cada etapa à data, não os bloqueios atuais. Não há autorização de publicação nem de ativação das gravações.

## Ensaio do gestor

O gerador produz sete ficheiros HTML que abrem diretamente em Chrome ou Edge. Utiliza os ficheiros JavaScript do portal e os adaptadores em memória usados nos ensaios de navegador. As páginas bloqueiam ligações de rede. Cada cenário tem dados próprios. Os cenários administrativos recomeçam ao recarregar; o do motorista conserva a sessão e os turnos fictícios no armazenamento local do navegador.

```sh
node tools/build-internal-preview.cjs /tmp/fleet-validacao
```

| Ficheiro | Operação | Resultado esperado |
|---|---|---|
| conference.html | Abrir Atividade → Conferência, selecionar 10/11/2026, procurar AA-00-AA e abrir o detalhe | No dia 10 há um serviço Bolt dentro do turno das 09h00 às 11h00. No conjunto dos dias 9 a 15 há cinco serviços Bolt e cinco Uber. Sábado tem apenas um Uber e domingo tem apenas uma ficha de turno. Uma matrícula diferente produz zero resultados. |
| mileage.html | Abrir Atividade, escolher 10/11/2026 nos registos de turno e consultar quilómetros. Consultar a ignição no mesmo dia. | AA-00-AA: 120 km CarTrack apesar de a ficha declarar 100 km; BB-11-BB: 50 km da ficha, sem associação CarTrack. Ignição AA-00-AA: 02:00:00. Se o cadastro ficar desconhecido, não se presume ausência de CarTrack. |
| transactions.html | Abrir Viaturas → editar AA-00-AA → Dados de aquisição. Guardar um preço fictício, corrigir e abrir o histórico. Abrir Dados de venda e guardar uma data passada. | A revisão aumenta e os valores anteriores continuam consultáveis. A aquisição e a venda têm históricos próprios. |
| lifecycle.html | Editar AA-00-AA, guardar uma alteração de modelo e tentar arquivar enquanto existe turno aberto. Simular o encerramento do turno e arquivar a viatura; desativar o motorista. | Fichas continuam consultáveis; estado Inativo visível após operação permitida. A tentativa durante o turno não altera as fichas. |
| documents.html | Abrir Meus Documentos e visualizar Carta Verde fictícia. | Imagem sintética autorizada; documentos de outra viatura e expirados omitidos. Não há ações administrativas. |
| driver.html | Abrir o portal do motorista; entrar com driver@example.test e synthetic-password; reconhecer o código de ensaio aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa, iniciar o turno, recarregar e terminar. | AA-00-AA reconhecida; um único turno, recuperado após recarga; saída registada. Os quilómetros ficam por confirmar; QR desconhecido e credenciais inválidas são rejeitados pelo adaptador de ensaio. |
| maintenance.html | Editar a mesma matrícula → Manutenção preventiva. Criar «Filtro sintético», intervalo de 2 000 km e antecedência de 200 km. | A regra aparece na ficha com a primeira versão. A avaliação pede uma intervenção de referência. Os intervalos são exemplos de teste. |

A navegação fora destes percursos pode requerer serviços que o ensaio não fornece. A autenticação, o envio de documentos e as importações com fornecedores são verificados separadamente. Utilizar exclusivamente valores fictícios.

## Cobertura do núcleo

| Área | Verificado | Validação ainda necessária |
|---|---|---|
| Viaturas e motoristas | Login por telefone, perfis, mudança de sessão e preservação do estado do motorista nas importações. A gravação conjunta da viatura e das associações é atómica. Arquivar uma viatura ou desativar um motorista fecha as associações sem apagar o histórico. As eliminações diretas destes registos e dos intervalos de associação ficam retiradas aos clientes autenticados. | Aplicar a migração candidata apenas em homologação e ensaiar criação, edição, transferência, arquivo e desativação com utilizadores fictícios. Uma associação iniciada no próprio dia não pode ser retirada porque os intervalos atuais só guardam datas; o gestor recebe uma indicação para a rever no dia seguinte. |
| Documentação e QR | Papéis distintos, autorização por viatura, documentos expirados, limpeza após mudança de conta, consulta móvel de PDF e imagem, regras SQL de acesso e proteção do envio. | Rever permissões preexistentes do arquivo externo. Exercitar carregamento, consulta e recuperação de um ficheiro fictício num armazenamento de homologação. |
| Turnos e conferência | Entrada por QR, persistência após recarga, saída, duplicados, conflitos entre fichas e aplicações e atribuição de viagens Uber/Bolt. Resultados parciais ficam sinalizados. | O ensaio em Chromium percorreu os sete dias e comparou serviços e declarações fictícias. Falta a homologação do circuito de importação até à consulta. |
| Cartrack e odómetro | A ficha identifica o motorista e a viatura. Com Cartrack associado prevalecem as leituras do carro. Uma falha ou uma consulta parcial não autoriza assumir km da ficha. Sem associação confirmada ao Cartrack, as leituras válidas de entrada e saída permitem apurar km. | Validar a correspondência matrícula/dispositivo e as permissões de leitura num ambiente autorizado. |
| Uber e Bolt | Importador de relatórios Uber com verificação de administrador e pré-visualização. O botão «Consultar frota Bolt» usa uma função dedicada a pré-visualização que nunca grava. Bolt valida o perfil e a empresa configurada antes de ler a frota. A ação de gravação exige a opção do servidor e confirmação do gestor. Conflitos de atribuição são sinalizados. O ensaio de histórico verifica rollback de importações conflitantes. | A candidata já aplica o cadastro numa transação com reserva, recibo e recuperação auditada; a entrada RPC antiga é retirada do esquema exposto. Manter gravação e recuperação desligadas até homologação integrada com PostgREST/Auth, esquema privado não exposto e validação no navegador. Cobertura de viagens e acesso dos fornecedores por confirmar. |
| Aquisição, venda e manutenção | Valores em cêntimos, desconhecidos, revisão e anulação da venda, histórico por viatura. Regras preventivas, intervenções e avisos. Recuperação de aquisições, vendas, regras, intervenções e odómetros numa segunda base isolada, com verificação de permissões. | Conferir o esquema da instância de homologação e o restauro completo das identidades e dos ficheiros binários no armazenamento. |

## Revisão dos 23 PRs abertos no início da integração

| PRs | Decisão para a primeira versão |
|---|---|
| #95 e #97 | Integrados pela ordem das dependências. Incluem categorias documentais, acesso e ensaios de permissões. |
| #38, #39, #40 e #96 | Integrado #96, que recupera os controlos de erros externos, normalização e duplicados no código Cartrack atual. |
| #108, #109, #115 e #116 | Integrados. Odómetro Cartrack e manual, compra, venda e manutenção partilham a ficha da viatura. |
| #98 | Integrado para os turnos, quilómetros e conferência de viagens. |
| #31 | Integrado. Resolvida uma dupla leitura da sessão e declaração repetida da variável de perfis ao combinar com a autorização do ramo principal. |
| #33, #34 e #35 | Integrados em sequência. Preservam atribuições, verificam conflitos e documentam o contrato transacional que falta validar. |
| #41 | O portal combinado já implementa QR autenticado, consulta de documentos e limpeza da sessão. Recuperar pontualmente qualquer diferença necessária após validação com o gestor. |
| #30 | Relatório operacional mais abrangente em ramo divergente. A V1 utiliza a conferência integrada. O relatório agregado e os recebimentos seguem para o fecho semanal. |
| #32, #36 e #37 | Preparação multiempresa e políticas dependentes, fora deste lançamento. Rever separadamente os controlos de identidade e histórico do #37 aplicáveis à empresa interna. |
| #28 e #29 | Recrutamento e admissão passam à fase posterior. |
| #112 | Preservado como plano diretor e trabalho fiscal e legislativo. Retomar depois da aceitação do núcleo. |

## Ensaios reproduzíveis

Com Node 24, executar na raiz do repositório, com as dependências do ficheiro de bloqueio.

```sh
npm ci --prefix tools/driver-lifecycle-tests
node --test tests/*.test.cjs
node tests/native-shifts-db.mjs
npm test --prefix tools/driver-lifecycle-tests
node tests/bolt-trip-history-db.mjs
```

A bateria Node de 9 de dezembro passou 323 testes sem omissões. Inclui os ensaios de aplicação/reserva/cancelamento Bolt em PGlite e o circuito dos dois portais com transporte e fornecedor fictícios. A validação PostgreSQL concorrente usa o CI; o CI do commit 74e9f28 confirmou a recuperação Bolt em Chrome móvel e a rejeição de acesso administrativo no portal de motoristas, com dados fictícios. Na integração de 4 de dezembro, o ensaio integrado instala as políticas de acesso e os módulos do núcleo na mesma base de dados fictícia. Após um turno por QR, grava aquisição, venda, manutenção e odómetro, recupera a base e verifica os mesmos registos como administrador, motorista associado e outro motorista. O restauro inclui os metadados documentais. Os ficheiros binários e o serviço de autenticação ficam para homologação. A regressão de ciclo de vida troca uma associação numa transação, conserva o intervalo anterior, rejeita a perda de uma associação iniciada no próprio dia, arquiva a viatura, desativa o motorista e confirma que os clientes autenticados não podem apagar o histórico. O reset da palavra-passe exige simultaneamente a conta principal autorizada e um perfil administrativo ativo, antes de ler os parâmetros do pedido; uma criação interrompida remove também o perfil incompleto. Os três comandos adicionais passaram os ensaios de turnos, sincronização de perfis e histórico Bolt. Os ensaios Chromium passaram para mudança de conta, visualização documental, QR e turnos, odómetro, conferência, transações e manutenção. O ensaio `tests/internal-preview-browser.cjs` abre os ficheiros gerados, executa operações em cada um e verifica a ausência de pedidos HTTP.

Os ensaios de navegador usam Playwright e Chromium. A pré-visualização de PDF utiliza PDF.js 4.10.38. Os ensaios operacionais de navegador utilizam uma origem fictícia com pedidos interceptados, sem servidor externo. Para incluir Cartrack no ensaio da manutenção, usar `FLEET_TEST_CARTRACK_MAINTENANCE=1`. As verificações Deno da Bolt e da Uber têm workflows próprios no PR.

## Bloqueios de aceitação da V1 (9 de dezembro)

- Homologar o conjunto de migrações e Edge Functions numa infraestrutura descartável, com dados fictícios e sem chamadas a fornecedores.
- Verificar que o esquema `s2t_bolt_internal` não está nos esquemas expostos pela API Supabase, e que o RPC legado está indisponível. Coordenar a instalação com a versão Edge que exige reserva. Manter `BOLT_SYNC_ALLOW_WRITES` e `BOLT_SYNC_ALLOW_RECOVERY` desligados.
- Recuperação Bolt em navegador real: aprovada no CI (commit 74e9f28). A integração com PostgREST/Auth reais permanece pendente.
- Validar autenticação, recuperação de ficheiros binários e cobertura real das importações apenas em ambiente autorizado.
- Validar com o gestor o núcleo operativo; não fundir o PR nem publicar em produção sem autorização.

## Ordem de lançamento

1. Rever a candidata e percorrer os cenários offline com o gestor.
2. Ensaiar o conjunto de SQL, Auth, funções e armazenamento numa instância descartável com dados exclusivamente fictícios. Verificar os papéis, as políticas documentais e o restauro integral. Desativar agendamentos, comunicações e gravações nos fornecedores durante o ensaio.
3. Confirmar cobertura das importações, regra de quilometragem e consistência das atribuições. Registar o resultado e os desvios antes de solicitar autorização para produção.
4. Depois da preparação da V1, continuar oficina e sinistros (#99–#101), operações e reconciliação (#102), documentos e administração (#103–#104), rentabilidade, fiscalidade e legislação (#105–#107). Os requisitos #110–#114 ficam registados no plano diretor. A abertura a outras empresas fica adiada e o Fleet continua independente de EV PARTS.


### Resumo semanal Bolt

Os dois portais contam apenas viagens Bolt com estado de conclusão explícito e uma hora do serviço. Para escolher a semana de Lisboa usam o fim, a chegada, a recolha ou a aceitação, por esta ordem. No ensaio de regressão, a versão anterior contou seis viagens onde os registos confirmavam duas. O aviso de histórico parcial aparece quando existem mais de 5 000 registos das duas plataformas e desaparece ao terminar a sessão.

As listas de pessoas, viaturas, documentos e candidaturas começam vazias e são preenchidas com os dados permitidos pela sessão. O ensaio offline fornece as suas próprias fichas fictícias.

### Preservação do histórico operacional

Se uma associação começar numa data futura, o Fleet pede ao gestor para rever o agendamento antes de arquivar a viatura ou desativar o motorista. A verificação abrange tanto o botão Desativar como a edição da ficha. O ensaio com uma associação a começar amanhã confirma que os três pedidos conservam os intervalos, o estado da viatura e os dados do motorista. A gravação da viatura volta a verificar o estado dos motoristas depois de obter o bloqueio usado pela desativação.

A migração candidata `20261204170000_internal_fleet_lifecycle.sql` mantém a primeira versão limitada à SIMPLICITY2TAKE. A edição deixa de apagar e recriar `vehicle_assignments`: uma única função autenticada grava a viatura, fecha apenas os intervalos retirados e cria os novos. As ações do portal passam a **Arquivar** e **Desativar**. Não existe eliminação definitiva de viaturas ou motoristas no portal. A migração revoga também a alteração e eliminação direta dos intervalos de associação pelos clientes autenticados. Deve ser validada na instância descartável antes de qualquer pedido de publicação.

### Validação de intervalos futuros e estados

A edição da ficha de uma viatura ativa não pode iniciar hoje uma associação sem termo para um motorista que já tem uma associação futura na mesma viatura. O gestor recebe um aviso para rever o agendamento; a transação mantém a ficha e os intervalos intactos. As funções de gravação de viaturas e motoristas também rejeitam um estado explicitamente nulo, que anteriormente contornava a lista de estados permitidos. Os dois defeitos foram reproduzidos na base fictícia antes da correção. A regressão passou, assim como os 308 testes Node e os ensaios adicionais de turnos, ciclo de vida de motoristas e histórico Bolt. A validação em homologação permanece pendente.

### Proteção dos turnos em curso

O ensaio integrado reproduziu a possibilidade de arquivar uma viatura durante um turno aberto. As funções de gestão passam a rejeitar o arquivo, a passagem para manutenção e a desativação do motorista (pela ficha ou pelo botão) enquanto existir um turno nativo em curso. A verificação usa o bloqueio da ficha que o início do turno também utiliza, não altera horários nem quilómetros e não impede edições que mantenham o estado ativo. A instalação sem o módulo de turnos continua compatível. O ensaio abre um turno por QR, confirma a rejeição e a igualdade dos quatro conjuntos de registos, termina o turno pelo motorista e confirma as operações autorizadas depois do encerramento, preservando a sessão histórica. A bateria de 308 testes e os três ensaios adicionais passaram com dados fictícios; falta homologação.

### Data operacional de Lisboa

As operações de associação, arquivo e desativação passam a usar explicitamente a data civil de Europe/Lisbon, tal como os portais e a proposta de política documental. Antes, a data dependia do fuso horário da sessão PostgreSQL e podia divergir do dia mostrado ao gestor. O ensaio seleciona um fuso cuja data difere de Lisboa e reproduz a gravação no dia errado na versão anterior. Verifica as datas de início e fim, a proteção dos agendamentos e o fecho por arquivo e pelas duas ações de desativação, sempre com dados fictícios. A migração continua sujeita a homologação.

### Limite de leitura das fichas de viatura

A política inicial de leitura das viaturas aceitava uma associação marcada como ativa sem verificar as datas de início e fim. Ao preservar o histórico, essa permissão podia manter a ficha visível depois do fim da associação. A migração candidata `20261209100000_internal_vehicle_read_boundary.sql` acrescenta uma política SELECT restritiva, sem ampliar permissões: o administrador ativo continua a ver o histórico; um motorista ativo só pode ler a ficha da viatura durante uma associação válida na data de Lisboa, respeitando também o indicador de atividade existente. O ensaio verifica permissões concorrentes, associações expiradas, futuras, sem data inicial, explicitamente inativas, perfis inativos e sessões anónimas. No ensaio integrado, depois do arquivo da viatura a ficha e os documentos deixam de ser visíveis ao motorista, mas o seu turno histórico continua acessível. Não foram alterados registos nem a política de entrega dos ficheiros; a migração depende da homologação do esquema e das políticas existentes.

### Revogação de acesso a documentos por associação inativa

A associação explicitamente marcada como inativa (`active=false`) não autoriza a consulta de documentos da viatura mesmo se o intervalo de datas ainda estiver aberto. O comportamento foi corrigido na política documental candidata, nos dois portais e na função de entrega de ficheiros, antes de obter qualquer credencial de Drive. A administração conserva a consulta e edição dos registos legados; o valor nulo do indicador continua compatível com as associações datadas, e a falta de data inicial não concede acesso ao motorista. Foram reproduzidas as falhas nas três camadas com dados fictícios, e as regressões passaram. A alteração depende da homologação conjunta da política e da função.

### Salvaguardas da sincronização Bolt

A data de início de uma associação proposta pela Bolt passa a usar o mesmo dia de Lisboa em todas as consultas e na gravação. Antes, a função usava a data UTC. A proposta de associação sem termo também passa a verificar intervalos futuros de ambos os lados, datas iniciais desconhecidas, associações explicitamente revogadas e o estado administrativo do motorista e da viatura. Estas situações ficam sinalizadas para revisão, sem alterar associações. O ensaio com relógio fictício atravessa a meia-noite de Lisboa e exercita criação, repetição, histórico terminado, conflitos atuais e futuros, revogação, motorista inativo e manutenção. A gravação Bolt mantém-se desativada por defeito; falta assegurar transação e concorrência antes de a ativar.

### Decisão transacional de associações Bolt

A função candidata `s2t_review_internal_bolt_assignment` passa a tomar todas as decisões sobre associações Bolt na base de dados. Utiliza o mesmo bloqueio de tabela das operações administrativas, bloqueia as fichas antes de confirmar o estado e verifica intervalos atuais e futuros; só cria quando não encontra conflito. O dia é o de Lisboa no início da transação. A função é invocadora, só executável pelo serviço autorizado, e o Edge Function não recorre a uma inserção direta se falhar. O novo ensaio confirma 14 cenários, a data com um fuso divergente, o bloqueio efetivamente adquirido, a repetição, permissões e rollback perante uma restrição de inserção. Não é ainda um teste com duas sessões PostgreSQL independentes. A sincronização integral continua não atómica (inclui outras gravações de cadastro); manter a gravação desligada e validar concorrência e a ordem de instalação em homologação. O âmbito é exclusivamente a empresa interna; não autoriza utilização multiempresa.

### Proteção da edição administrativa durante a sincronização Bolt

A atualização de fichas já existentes deixa de enviar o estado administrativo à base de dados. Também não envia valores da leitura anterior para campos omitidos na resposta Bolt. Assim, uma alteração feita pelo gestor após a leitura (por exemplo, desativar um motorista ou colocar uma viatura em manutenção) não é revertida por um estado ou dados antigos. O ensaio reproduz a alteração entre a leitura e a gravação, confirma a preservação dos dados revistos e verifica que novos registos continuam a receber o estado inicial e que valores explicitamente fornecidos pela Bolt continuam a ser atualizados. A escrita integral permanece desligada enquanto não houver validação da transação completa e da concorrência.

### Ensaio de concorrência em PostgreSQL

O ensaio `node tests/internal-bolt-assignment-concurrency.mjs` cria uma instância PostgreSQL descartável numa pasta temporária e utiliza exclusivamente um socket local privado, sem aceitar URL ou credenciais externas. Duas sessões distintas testam a mesma viatura com motoristas diferentes, o mesmo motorista com viaturas diferentes e a desativação antes da decisão de associação. O segundo pedido tem de estar efetivamente bloqueado pelo primeiro antes de este concluir. O teste verifica a decisão final e a quantidade de registos, e elimina a instância fictícia no fim. Está integrado no workflow Fleet; o ambiente de desenvolvimento não tem os binários PostgreSQL, pelo que a execução real será confirmada pelo CI. A importação completa continua não atómica, e a gravação não deve ser ativada.

### Aplicação atómica de um cadastro Bolt (candidata SQL)

A migração candidata `20261209120000_internal_bolt_atomic_apply.sql` fornece uma única transação para receber um snapshot normalizado, resolver identidades, atualizar viaturas e motoristas, decidir associações e gravar um recibo mínimo do resultado. O recibo contém apenas identificador, digest, data e contagens; é restrito ao serviço autorizado. A repetição do mesmo identificador e snapshot devolve o resultado gravado, sem repetir alterações. Um identificador reutilizado com outro conteúdo ou uma identidade ambígua é rejeitado. Os testes injetam falhas nas três fases e confirmam que não ficam registos parciais nem recibos, e verificam a preservação de dados administrativos e permissões. A função ainda não está ligada ao Edge Function: falta o contrato de normalização, recuperação da confirmação e ensaio de concorrência da aplicação integral. Manter a gravação desligada. Candidata exclusiva da empresa interna.

### Proteção da leitura PDF

A versão 3.11.174 do PDF.js é afetada pelo aviso oficial [GHSA-wgrm-67xf-hhpq / CVE-2024-4367](https://github.com/mozilla/pdf.js/security/advisories/GHSA-wgrm-67xf-hhpq). Nos dois portais e no SmartDocs, cada carregamento de PDF passa a utilizar explicitamente `isEvalSupported: false`, a mitigação recomendada pelo fabricante. Os identificadores de cache dos scripts foram atualizados. A medida não equivale a uma atualização integral da dependência; planear a migração para uma versão corrigida e compatível, com novo ensaio de leitura, worker e dispositivos móveis antes do lançamento. Os testes de troca de conta e visualização de PDF/imagem passam a integrar o CI com dados fictícios, dependências locais e rede bloqueada.

### Atualização do leitor PDF para módulo corrigido

O candidato substitui a versão antiga por `pdfjs-dist@4.10.38` (build legacy ESM), acima da primeira versão corrigida indicada no aviso de 2024 (4.2.67), sem entrar no intervalo afetado pelo [aviso de 2026](https://github.com/mozilla/pdf.js/security/advisories/GHSA-hq66-cqwq-w95j) (a partir de 5.6.83). Não é uma alegação de ausência de todas as vulnerabilidades. O módulo e o worker partilham a versão fixa; o carregamento é efetuado apenas quando há um PDF, é partilhado entre pedidos concorrentes e rejeita versões incompatíveis. Mantém-se a defesa `isEvalSupported: false` nas três entradas. As imagens, a autenticação e os portais não dependem do carregamento do PDF.js para iniciar. O CI instala exatamente a mesma versão para testar o worker real, extração de texto de um PDF de duas páginas, visualização e cancelamento com ficheiros fictícios. A compatibilidade em Safari e dispositivos físicos e a avaliação periódica das dependências ficam como critérios de homologação.

### Ensaios móveis do núcleo operacional no CI

A bateria de navegador passa a executar também a entrada/saída por QR no portal de motoristas, a conferência de viagens e turnos, o histórico de leituras manuais, a aquisição/venda e a manutenção preventiva com e sem CarTrack. Os ensaios usam exclusivamente uma origem fictícia, ficheiros do próprio repositório, respostas sintéticas, credenciais substituídas e uma política que impede ligações externas. Não existe servidor de testes remoto nem contacto com o Supabase ou fornecedores. A manutenção verifica também a validade temporal e a autoridade do CarTrack: o modo manual não deve substituir uma leitura CarTrack associada. Resultados de CI e limitações serão registados no PR #117; o ensaio não substitui homologação do serviço alojado.

### Integridade do ficheiro no carregamento e recuperação

O ensaio sintético reproduziu a aceitação de um documento diferente com nome, formato, tamanho e UUID de operação iguais. O serviço de carregamento passa a calcular SHA-256 dos bytes decodificados e a comparar com o campo de saída [sha256Checksum do Google Drive v3](https://developers.google.com/workspace/drive/api/reference/rest/v3/files). O comprovativo de carregamento e o resultado da recuperação têm de confirmar o mesmo conteúdo, além do destino e metadados. Uma divergência da soma de verificação não confirma a operação; não registar o documento nem voltar a enviar automaticamente. Se o fornecedor omitir o campo opcional, a alternativa é uma leitura limitada aos bytes esperados, do ficheiro já identificado, sem redirecionamentos nem gravações adicionais. Conteúdo diferente, incompleto, excessivo ou indisponível impede a confirmação. O comportamento real do fornecedor permanece sujeito a homologação. Nenhum ficheiro existente é alterado por esta proposta. A proteção não substitui a validação de leitura/restauro binário ou as permissões no Drive.

### Revalidação de autorização após leitura documental

A regressão reproduzida com dados fictícios demonstrou que uma revogação durante a leitura remota ainda permitia entregar o PDF. O serviço de consulta volta a validar a sessão, perfil ativo, motorista ativo, titularidade, atribuição da viatura, concessão explícita e validade aplicáveis após receber e validar os bytes, antes de os entregar. Se os metadados ou a referência Drive mudarem, exige nova consulta (409); uma autorização perdida ou falha de consulta não devolve os bytes. São verificadas nove transições sintéticas, incluindo revogação de motorista, administrador e substituição do ficheiro. A segunda validação reduz a janela de corrida, mas não é uma transação atómica entre autenticação, base de dados e entrega, nem revoga cópias previamente descarregadas. A cache administrativa do cliente e a homologação do serviço alojado permanecem pontos de revisão. O CI também passa a verificar os tipos da função de consulta documental.

### Consulta administrativa sem reutilização de ficheiros

O ensaio reproduziu a devolução de um documento administrativo da cache local sem consultar o serviço, mesmo após revogação no servidor. Os dois portais passam a pedir o ficheiro ao serviço em cada abertura ou download, incluindo administradores; mantêm a proteção de mudança de sessão e a revogação dos URLs de visualização. A estrutura de cache deixa de guardar bytes (mantida como marcador de sessão e compatibilidade com os fluxos de invalidação existentes). O teste de regressão mantém metadados locais desatualizados e simula uma resposta 403 após uma consulta autorizada. A alteração pode aumentar a latência de reabertura e não revoga ficheiros já descarregados. Sem acesso a dados reais.

### Revalidação administrativa no carregamento e recuperação Drive

Com revogação simulada durante a pesquisa de pastas, a função anterior ainda criava pastas e enviava o ficheiro. A função candidata exige novamente a mesma sessão e o perfil administrativo ativo depois de validar o pedido, antes da pesquisa de destinos e de recuperação, imediatamente antes de criar pastas ou enviar bytes, e antes de devolver um comprovativo válido. Se a conta perder autorização, não inicia a próxima gravação nem devolve o identificador do ficheiro. Sete cenários sintéticos cobrem a revogação durante pesquisas, confirmação de recuperação, sessão rejeitada e transferência em curso. Uma gravação já enviada ao fornecedor pode concluir apesar da revogação: esta medida não torna a operação externa atómica; não elimina o ficheiro automaticamente nem confirma a operação. O circuito de recuperação por identificador continua disponível para um administrador autorizado, quando este dispõe do pedido original. O restauro de ficheiros no fornecedor real continua por homologar.

### Identidade da viatura na sincronização CarTrack

A regressão reproduziu a aceitação de um mesmo identificador CarTrack em matrículas diferentes, inclusive quando a divergência surgia entre o cadastro e a lista de estados. A validação global das duas listas completas passa a rejeitar o lote antes do RPC de gravação se um identificador pertencer a matrículas contraditórias, ou se duas representações distintas forem equivalentes na pesquisa normalizada do portal. Não altera chaves existentes nem tenta corrigir matrículas automaticamente. Identificadores vazios, de tipo inválido ou números não inteiros também são rejeitados, mesmo em estados sem correspondência no cadastro. Ausência de identificador continua compatível com os registos anteriores, e estados sem correspondência mantêm o tratamento existente se não houver contradição. O erro não expõe os identificadores. Os ensaios usam exclusivamente respostas fictícias e mantêm a autoridade CarTrack sobre a quilometragem; os conflitos devem ser esclarecidos antes de nova sincronização. A verificação Deno da função passa a integrar o CI. Não foi consultada a API real.

### Revalidação de autorização da sincronização CarTrack

O ensaio reproduziu uma sincronização que gravava após revogação do administrador durante a leitura remota. A função candidata volta a verificar a autorização após a leitura do cadastro e antes do RPC único de gravação. Para pedidos manuais, exige a mesma identidade e o perfil administrativo ativo; para pedidos agendados, revalida a mesma chave e não muda para autenticação alternativa. Dez cenários fictícios cobrem desativação, mudança de papel, sessão rejeitada, identidade diferente e revogação da chave nas duas fases de consulta. O lote não é gravado se a revalidação falhar. A medida reduz a janela de corrida, mas não torna a autorização e o RPC uma transação atómica nem cancela um RPC já iniciado. Sem contacto com a CarTrack real ou alteração de agendamentos.

### Revalidação de autorização na consulta do histórico CarTrack

A regressão mostrou que uma conta revogada durante a consulta ainda recebia as viagens e matrículas. O serviço de histórico passa a revalidar a mesma identidade administrativa ativa ou a mesma chave de agendamento após consultar viagens e, se pedido, após consultar o cadastro. Uma falha de autorização impede a entrega das viagens e do cadastro; se detetada antes do cadastro, evita a consulta adicional. As respostas também indicam cache privada e não armazenável. Dez cenários sintéticos cobrem alterações nas duas fases; os fluxos autorizados e a exclusão de viagens privadas mantêm-se. A revalidação não é atómica com a entrega e não revoga dados anteriormente recebidos. A função passa a ser verificada pelo Deno no CI. Sem consultas à API real.

### Cadastro CarTrack como prova de ausência de associação

A regressão mostrou que o cadastro podia ser considerado completo mesmo quando a última página anunciava continuação, ou quando o mesmo identificador de viatura figurava em duas matrículas. A consulta de cadastro passa a devolver estado desconhecido nestes casos e perante identificadores fornecidos de tipo inválido. A leitura de viagens continua disponível, mas não permite concluir a ausência da CarTrack nem usar a quilometragem da ficha por essa razão. Os ensaios sintéticos exercitam indicações de continuação contraditórias, colisões de identificadores entre páginas, valores inválidos e cadastro válido com IDs distintos. Preserva-se o tratamento de identificadores ausentes e as restantes salvaguardas de paginação. A associação histórica e a API real continuam sujeitas a homologação.

### Paginação partilhada da ignição e quilometragem por turno

O painel de ignição considerava concluída uma consulta com alteração do número de páginas, repetição de identificadores ou contagem incompatível. Os dois portais passam a usar o mesmo verificador de paginação dos turnos, incluindo deteção de páginas vazias inesperadas, total incompatível e indicação de continuação numa página terminal. A função de histórico transmite um indicador booleano de continuação (sem transmitir o endereço de links); o verificador mantém compatibilidade com a informação de paginação anterior. Totais de ignição continuam visíveis mas identificados como parciais; quilómetros por turno não são confirmados com histórico parcial. O limite de dez páginas e as consultas com páginas curtas sem metadados mantêm o comportamento anterior. Ensaios exclusivamente sintéticos, sem ligação ao fornecedor real.

A primeira execução de CI desta alteração detetou a cópia do módulo de quilometragem no serviço de revisão de turnos desatualizada; foi sincronizada com os dois portais e verificada por comparação byte a byte antes de repetir o CI. O serviço mantém as regras de paginação partilhadas.

### Revogação da chave do serviço de revisão automática de turnos

O ensaio reproduziu a escrita do estado de revisão após revogação da chave do agendamento, inclusive após falhas de consulta que acionavam a atualização de nova tentativa. A função candidata revalida a mesma chave antes de tratar cada turno, depois da leitura de viagens e antes de cada gravação (turno aberto, turno fechado e reagendamento por erro). Uma autorização rejeitada ou consulta de autorização indisponível termina o pedido sem novas gravações. Cinco cenários sintéticos cobrem revogação na fila, nas viagens e no histórico CarTrack, com e sem falha do serviço. As revisões já gravadas anteriormente no mesmo pedido não são revertidas; o RPC em curso não é cancelado. A verificação Deno do worker passa a integrar o CI. Nenhum agendamento ou dado real foi alterado.

### Ensaio offline de quilometragem e ignição (10 de dezembro)

O quarto cenário combina duas viaturas fictícias, uma com CarTrack e outra sem associação. O teste de navegador verifica a autoridade das leituras do carro, a alternativa manual e a recusa dessa alternativa quando o cadastro não está confirmado. Verifica também as duas horas de ignição e a ausência de pedidos HTTP. A execução integrada passa a fazer parte do CI junto dos restantes cenários de validação. Não utiliza a API real.

### Ensaio offline do portal do motorista (10 de dezembro)

O quinto cenário utiliza o portal piloto real e o mesmo adaptador fictício do ensaio de turnos em navegador. Aceita apenas as credenciais de teste indicadas, os dois códigos sintéticos conhecidos e não consulta as APIs. A sessão e as fichas guardadas localmente permitem ensaiar a recuperação de um turno aberto após recarga; não constituem autenticação real nem uma base de dados de homologação. O cenário não ativa turnos reais, não reconhece os QR das viaturas da empresa e não simula a câmara. O CI verifica o circuito em formato móvel, com rede bloqueada.

### Ensaio offline dos documentos da viatura (10 de dezembro)

O sexto cenário utiliza um motorista fictício com uma viatura atribuída. A imagem é gerada localmente, identificada como documento sem validade legal. O adaptador devolve intencionalmente metadados desatualizados de documentos expirados e de outra viatura para verificar a proteção do portal; não representa uma política de base de dados. O CI confirma a visualização permitida, ausência de ações administrativas, rejeição de metadados desautorizados e nova consulta após revogação simulada, sem recuperar ficheiros de cache. O ensaio PDF real continua na bateria separada do navegador, não incluído no ficheiro portátil. Não substitui a homologação do armazenamento e das permissões no servidor.

### Estado administrativo das viaturas e ensaio do ciclo de vida (10 de dezembro)

A lista principal não mostrava o estado da viatura, embora mantivesse as fichas arquivadas. Passa a apresentar Ativo, Manutenção ou Inativo e o portal piloto distingue igualmente o estado Inativo. Os textos descrevem arquivo e desativação, não eliminação, e os formulários têm rótulo acessível. O novo cenário offline permite editar uma ficha fictícia e testar a rejeição de arquivo/desativação enquanto existe turno aberto, seguida das operações permitidas após simular encerramento. O adaptador ilustra o resultado; as regras transacionais continuam testadas em PGlite e PostgreSQL descartável. Sem alterar permissões ou migrar dados.

### Revogação da autorização durante a importação Uber (10 de dezembro)

O importador candidato voltava a utilizar o service role depois da leitura sem confirmar se o administrador continuava autorizado. Revalida agora o mesmo token e identidade antes de cada escrita dos oito tipos de relatório e antes das duas pré-visualizações. O ensaio cobre sessão revogada, identidade distinta, desativação, mudança de papel e erro de leitura do perfil, com ausência de escrita e registo de falha. A verificação não é atómica com o pedido à base de dados nem cancela um pedido já iniciado; a integração real permanece por homologar.

### Continuidade da sessão no importador Uber (10 de dezembro)

Os portais passam a ligar a seleção do CSV à sessão administrativa que a iniciou. Depois de ler o ficheiro, validam a identidade da sessão e usam explicitamente o mesmo bearer nas chamadas de pré-visualização e gravação. Se a conta, geração ou perfil mudar durante leitura, confirmação ou resposta, a operação antiga deixa de avançar e não apresenta resultados na nova sessão. Bloqueiam operações concorrentes no mesmo portal e distinguem gravação confirmada de falha de atualização da lista. O ensaio cobre os dois portais com respostas fictícias. Não cancela um pedido já transmitido, não é um bloqueio global entre dispositivos e não substitui a homologação do fornecedor.

### Referências de viagens Uber contraditórias no mesmo relatório (10 de dezembro)

O importador escolhia a última linha para uma referência repetida, podendo gravar atribuições ou horas diferentes consoante a ordem do CSV. A proposta rejeita todo o relatório quando a mesma referência textual apresenta factos normalizados contraditórios: motorista/nome, viatura/matrícula, estado, horas ou distância. Linhas equivalentes continuam deduplicadas, incluindo linhas sem data (hora de observação comum ao pedido). Os ensaios usam as duas ordens, pré-visualização e gravação, com uma terceira viagem válida para confirmar que não fica um lote parcial. O erro indica apenas a contagem de conflitos. Não altera o histórico já gravado, não resolve variantes de referência textual nem protege ainda contra conflitos entre importações distintas ou concorrentes.

### Proteção da atribuição histórica Uber (10 de dezembro)

A gravação de viagens pelo importador passa a usar RPC exclusiva do servidor, com condição de conflito verificada no UPSERT sobre a chave única. Atribuições contraditórias rejeitam todo o lote; campos de identidade vazios não eliminam associações conhecidas. A proposta mantém regras de atualização dos restantes campos, o fluxo Bolt e as chaves estrangeiras. A pré-visualização não garante ausência de conflito histórico; este é confirmado na gravação. Antes de homologar, aplicar a nova migração no ambiente isolado e depois atualizar a função. Não foi aplicada em produção.

### Pré-visualização e concorrência de importações Uber (10 de dezembro)

A pré-visualização identifica atribuições históricas incompatíveis para referências com formato UUID e bloqueia antes de confirmar. A gravação mantém a proteção atómica, incluindo referências textuais não consultadas na pré-visualização e alterações entre pré-visualização e gravação. Foram acrescentados três cenários de concorrência ao ensaio PostgreSQL descartável: viagem nova com motoristas contraditórios, viagem existente com viaturas contraditórias e relatório incompleto que não apaga associações. O ensaio verifica bloqueio real de sessões e rollback do lote; depende do PostgreSQL local disponível no CI, sem ligação externa.

### Consulta histórica de referências textuais Uber (10 de dezembro)

O importador aceitava referências textuais na gravação mas só consultava o histórico de referências UUID. A nova RPC estável, de leitura e exclusiva do servidor, recebe as identidades como parâmetros JSON e devolve apenas contagens. A pré-visualização e a gravação verificam agora todas as referências textuais exatas, sem construir filtros de URL com dados do CSV. Respostas inválidas bloqueiam a gravação. Os testes isolados verificam permissões, conflitos, ausência de escrita e separação Bolt/Uber. Não normaliza variantes de maiúsculas/minúsculas nem reconcilia duplicados históricos. A migração 20261210150000 deve preceder a atualização do handler no ambiente de homologação.

### Limite de leitura do histórico Uber/Bolt (10 de dezembro)

A política anterior de plataforma permitia ao motorista consultar viagens e estados próprios mesmo com o perfil ou a ficha de motorista inativos. Uma política permissiva legada também podia alargar essa leitura. A migração candidata 20261210160000 acrescenta políticas restritivas a `platform_trip_records` e `platform_activity_events`: o administrador tem de possuir perfil ativo; o motorista tem de ter perfil e ficha ativos e ser o titular do registo histórico. Não depende da viatura atualmente atribuída, preservando a consulta de viagens anteriores do motorista ativo. Os registos sem motorista continuam acessíveis ao administrador ativo. Não altera dados, permissões de escrita ou funcionamento do serviço de importação. O ensaio PGlite reproduz a fuga com uma política legada, testa os papéis, inativação e isolamento, restaura os dados numa segunda base e confirma que as RPC Uber continuam funcionais. Homologação Supabase/Auth real pendente.

### Instalação integrada e autorização administrativa explícita (10 de dezembro)

O manifesto inerte `tools/internal-release-sql.cjs` fixa a sequência utilizada pelo ensaio de aceitação em PGlite: quatro migrações de base, onze ficheiros SQL revistos e todas as migrações internas da candidata. O teste deteta novas migrações internas que não estejam incluídas. A base original é um esquema sintético mínimo, não um clone da instância real. O ensaio instala em conjunto viaturas, turnos, documentos, históricos, manutenção, Bolt e Uber; confirma a reserva e recibo Bolt, a importação Uber, o restauro e a preservação das permissões. Nenhum agendamento ou integração externa é instalado ou executado.

Foi reproduzida uma incoerência nas duas funções `s2t_is_admin()` e `s2t_is_active_internal_admin()`: status nulo era interpretado como ativo. A migração 20261210170000 exige status explicitamente Ativo, preservando assinaturas e privilégios de execução. O ensaio confirma que a edição de motoristas deixa de estar autorizada para o perfil sem estado, e continua permitida quando o perfil volta a estar ativo. O manifesto é apenas a ordem testada num esquema fictício; não é um instalador de produção. Antes de homologar, confirmar a presença das dependências reais (incluindo a definição de `is_admin()`), distinguir SQL já instalado de SQL pendente, não reaplicar scripts não idempotentes e verificar as funções, Auth, armazenamento e exposição PostgREST no ambiente autorizado. Não utilizar o runbook multiempresa nem ativar os agendamentos nesta V1.

### Autorização independente no histórico e encerramento de turnos (10 de dezembro)

O módulo de turnos recorria à função legada `is_admin()`, cuja definição na instância real ainda carece de confirmação. A migração candidata 20261210180000 substitui essa dependência, sem alterar a função legada: a política de leitura e a função privada de encerramento administrativo usam `s2t_is_admin()`, agora explícita sobre o estado Ativo. Uma política restritiva impede que outra política permissiva exponha turnos alheios. O motorista ativo mantém a consulta dos próprios turnos; apenas o administrador ativo pode encerrá-los administrativamente com motivo. A função privada mantém o bloqueio, a segunda verificação de autorização, a auditoria existente e a idempotência. O ensaio integrado simula deliberadamente um helper legado permissivo, rejeita leitura e encerramento alheios e perfil administrativo sem estado, e confirma o encerramento autorizado numa base restaurada. A ordem testada passa a incluir 13 migrações internas; continua a não autorizar aplicações em produção.

### Entradas de turno repetidas (10 de dezembro)

Duas fichas de entrada consecutivas com a mesma combinação motorista/viatura, sem saída intermédia, marcavam apenas a primeira como incompleta; a segunda podia ser emparelhada com a saída e confirmar incorretamente o período de atribuição de viagens/km. A correção nos três módulos partilhados (portal, teste e worker) mantém ambas pendentes de revisão, incluindo entradas simultâneas e uma sequência ainda sem saída. O próximo turno completo fica independente. As viagens confirmadas pela plataforma continuam a contar; só a compatibilidade das declarações e os km atribuídos ao turno ambíguo ficam pendentes. Não altera o odómetro real Cartrack, nem a regra de fallback às fichas quando não existe associação Cartrack. As regressões foram reproduzidas antes da correção e testam ambas as ordens, os dois portais e o módulo do worker com dados fictícios.

### Validação do cadastro Cartrack antes do fallback manual (10 de dezembro)

Uma matrícula com hífenes, espaços ou minúsculas na lista de matrículas Cartrack podia ser interpretada indevidamente como ausência de associação, e uma matrícula inválida podia autorizar o mesmo fallback. Os três módulos partilhados passam a normalizar exclusivamente valores textuais e exigem um cadastro utilizável antes de contar km declarados. Matrículas não textuais no histórico Cartrack passam a ser explicitamente desconhecidas no handler, evitando transformar números ou objetos em supostas matrículas. Com histórico real válido da viatura, a leitura Cartrack continua prioritária mesmo que o cadastro esteja incompleto. O fallback permanece disponível quando a ausência está confirmada e os restantes critérios são satisfeitos. Testes fictícios reproduzem variantes de formatação, valores inválidos, km reais disponíveis e ausência confirmada; nenhuma integração real foi consultada.


### Revalidação da consulta Bolt online e histórico (10 de dezembro)

A regressão reproduziu a devolução de dados depois de revogar o administrador durante a autenticação no fornecedor. A consulta volta a validar o mesmo token, identidade e perfil ativo após ler os parâmetros, após obter o token Bolt e após consultar o fornecedor. A falha impede a consulta seguinte ou a entrega de dados, incluindo o histórico de viagens, e as respostas são privadas e não armazenáveis. Vinte cenários sintéticos cobrem desativação, mudança de papel ou identidade, sessão inválida e erro do perfil nas duas fases e nos dois modos. O teste direcionado passou em Node 24; CI integral pendente. Não é autorização atómica nem revoga dados anteriormente recebidos. Sem contacto com a Bolt real, alterações de dados ou publicação em produção.
