# Homologação V1 interna — ambiente isolado

## Estado e âmbito
Candidata PR #117. Uma empresa, sem onboarding multiempresa, sem EV Parts. O ensaio integrado existente usa PGlite e dados fictícios; não prova Auth/PostgREST ou recuperação de bytes alojados. Este roteiro complementa, e não usa, o roteiro anterior de migrações multiempresa.

## 1. Gate antes de qualquer escrita
- Confirmar projeto/ramo isolado, sem dados ou segredos reais; anotar identificador, região, commit e responsável. O projeto de produção e os projetos inativos existentes não são destinos de ensaio.
- Confirmar custo zero ou autorização explícita de custo; não criar projeto/ramo com encargos sem aprovação.
- Alternativa: stack Supabase local descartável, com CLI e runtime suportado, rede de fornecedores bloqueada e credenciais de teste. Não ligar o CLI à produção.
- Manter agendamentos, envios e gates de escrita Bolt/recuperação desligados. Não copiar chaves Bolt, Cartrack ou Drive de produção.
- A ausência de ambiente confirmado bloqueia a homologação alojada; não bloqueia testes sintéticos.

## 2. Baseline e instalação controlada
- Identificar esquema inicial compatível e dependências reais (tabelas, colunas, funções, grants). Criar dados fictícios exclusivamente. Confirmar quais objetos já existem antes de instalar; não reaplicar SQL não idempotente.
- Após confirmar a baseline e antes de instalar o SQL revisto, executar `docs/internal-v1-preflight.sql` numa sessão de leitura: as 55 verificações devem ser verdadeiras. Tipos diferentes dos esperados exigem revisão explícita, não conversões automáticas.
- Se o catálogo passar, executar `docs/internal-v1-data-preflight.sql` na mesma baseline autorizada, sem RLS a ocultar registos (operador de base autorizado, não JWT de motorista). As 19 linhas são exclusivamente contagens: `block` deve ser zero, `review` exige decisão documentada e `inventory` serve para reconciliação. Não corrigir dados automaticamente. Guardar a evidência sem identificadores, nomes ou URLs.
- Rever a ordem de referência em `tools/internal-release-sql.cjs`; utilizar apenas as migrações base, SQL revistos e migrações internas identificadas. O manifesto é inerte, não é uma ordem de deployment universal.
- Excluir migrações de ativação de cron, propostas multiempresa e qualquer integração real.
- Executar o ensaio integrado `node --test tests/internal-release-db.test.cjs` após instalar a dependência lockada em tools/driver-lifecycle-tests.
- No ambiente isolado, após instalação revista, executar `docs/internal-v1-postflight.sql` numa sessão de leitura. As 21 verificações têm de devolver true. Qualquer false bloqueia a passagem; investigar, não conceder privilégios indiscriminadamente.
- Verificar também, na configuração da Data API, que s2t_bolt_internal e fleet_private não estão expostos. O catálogo não demonstra a configuração efetiva de PostgREST.

## 3. Evidência de comportamento (ainda pendente em infraestrutura alojada)
| Ensaio | Critério de aprovação |
|---|---|
| Auth | Admin ativo, admin inativo, motorista atribuído e motorista alheio; autenticação real com contas fictícias e tokens distintos. Inativo ou sessão inválida é recusado. |
| Data API | Com cada JWT, listar fichas, documentos, viagens e turnos; perfil alheio não vê registos; anon não invoca RPC de serviço; confirmar também acesso direto por ID. |
| Turnos | Iniciar e terminar um turno com QR fictício; impedir arquivo/desativação enquanto aberto; testar encerramento pelo administrador com motivo. |
| Bolt/Uber | Testar RPC com snapshot/CSV fictícios, conflitos e rollback; não contactar fornecedores, não ativar gravações reais. |
| Documentos | Usar conta/pasta Drive de teste explicitamente autorizada; PDF e imagem fictícios. Upload, hash SHA-256, leitura, expiração, revogação, recuperação da resposta perdida e ausência de acesso a outra viatura. Não confiar apenas em metadados. |
| Recuperação | Restaurar cópia de base e ficheiros fictícios num segundo ambiente isolado; verificar registos, autorizações e SHA-256 dos bytes originais/restaurados. |
| Navegador | Ensaiar portal administrativo e motorista em desktop e móvel; mudança de sessão e consulta por QR fictício. |

Guardar resultados por teste: commit, data, ambiente, papel, esperado, observado e aprovação. Nunca guardar tokens, passwords, dados pessoais ou conteúdo de documentos reais nos artefactos.

## 4. Decisão
Só considerar a V1 apta para piloto após todas as verificações e a revisão humana das lacunas. Não publicar, migrar produção, ativar integrações nem enviar pedidos externos sem autorização separada.

### Regressão do login por telemóvel

O handler candidato exige ficha e perfil de motorista explicitamente ativos, identidade Auth igual ao profile_id da ficha, e revalida o mesmo vínculo e unicidade do telemóvel depois da autenticação. Respostas sem cache e sem tokens quando negadas. Casos sintéticos: desativação, papel alterado, perfil ausente, identidade diferente, alteração da ficha e duplicação durante autenticação. Não cancela tokens já emitidos pelo fornecedor nem elimina a janela entre a última leitura e a resposta; as políticas e funções protegidas continuam indispensáveis. A homologação com Auth alojado e a revisão de fichas antigas sem profile_id continuam pendentes. Sem chamadas reais.

### Regressão da associação documental na importação Drive

Os dois handlers passam a usar o mesmo classificador de nomes. Tipo reconhecido no início, identidade integral e única (matrícula de seis caracteres portuguesa ou nome completo de motorista), data final opcional e válida no calendário. Matrículas vazias, nomes parciais, referências múltiplas, duplicados, tipos desconhecidos e datas inválidas não atribuem titular. O documento permanece por rever; os cadastros incompletos suspendem a operação. O ensaio sintético cobre formatos válidos, colisões, documentos privados com matrícula, datas inválidas e ordem dos registos. O nome de ficheiro não comprova o conteúdo, a identidade ou a validade; revisão administrativa continua necessária. Não foram lidos ficheiros reais nem efetuada sincronização. Homologação alojada e autorização das funções de importação por rever.

### Revalidação de autorização na importação e sincronização Drive

A importação manual exige sempre a mesma sessão e identidade, com perfil de administrador explicitamente ativo; revalida antes das consultas externas, depois das respostas, antes da gravação e antes de devolver o comprovativo. O serviço agendado revalida a mesma chave configurada antes e depois das consultas paginadas e de cada gravação; se a revogação for visível ao runtime, termina sem devolver resultados privados e não inicia novas gravações. Erros de pesquisa de duplicados impedem inserções. As respostas não são armazenáveis e os erros internos não devolvem mensagens do fornecedor ou SQL. Foram reproduzidas as falhas antes das correções e ensaiados 35 cenários de alteração de autorização, bem como fluxos autorizados, duplicados e falhas do cadastro de documentos. Uma gravação já transmitida pode concluir e o lote não é atómico; a atualização de variáveis de ambiente em processos em curso depende da infraestrutura. A homologação alojada continua pendente; nenhum serviço real foi chamado ou ativado.

### Consistência e recuperação das importações Drive

A proposta SQL revista acrescenta uma restrição de unicidade física ao identificador do ficheiro Drive (NULL continua permitido). Antes de aplicar, verificar os índices existentes e contar grupos duplicados, incluindo identificadores vazios; se houver colisões, interromper e rever manualmente, sem apagar ou fundir registos. O manifesto inclui a proposta e o postflight verifica o índice. Se uma inserção falhar ou a resposta se perder, os dois serviços consultam novamente o identificador exato, com autorização revalidada; só devolvem confirmação de documento existente se a consulta for inequívoca. Não repetem a gravação, não substituem o titular e não confundem um resultado incerto com sucesso. O ensaio de duas sessões PostgreSQL verifica a rejeição concorrente e conservação do primeiro titular. Isto não deduplica ficheiros diferentes com bytes iguais nem corrige documentos históricos. O esquema real e a recuperação alojada ainda têm de ser homologados. Sem dados reais ou aplicação em produção.

### Proposta transacional para edição de documentos e visualizadores

O SQL revisto `supabase/sql/document-atomic-save.sql` acrescenta uma RPC invoker, exclusivamente para utilizadores autenticados com perfil administrativo explicitamente ativo, que grava metadados e diferenças de permissões numa única transação. Não aceita dois titulares, visualizadores inexistentes ou concessões explícitas em documentos pessoais. A autoria é obtida de auth.uid(); a substituição não conserva um URL direto antigo. O ensaio PGlite isolado injeta falha de concessão depois de editar os metadados e revogar acessos, verifica rollback integral, criação sem efeitos parciais e rejeição de papéis não autorizados. A RPC não está ainda ligada aos portais nem ao manifesto de instalação V1: é necessário validar a integração, recuperação de resposta perdida e concorrência entre editores, bem como confirmar o esquema real e restringir caminhos de escrita legados. Não inclui a escrita externa no Drive na transação. Nenhum SQL foi aplicado em produção.

### Integração da gravação documental transacional nos portais

Os dois portais passam a gravar metadados e visualizadores exclusivamente pela RPC `s2t_save_internal_document`. Não existe fallback para as anteriores gravações separadas. A proposta SQL integra o manifesto revisto e a verificação de catálogo confirma que a RPC é invoker e não está disponível a anon ou service_role. Para novos documentos, o identificador da tentativa de upload é utilizado também como UUID estável da criação SQL; se a resposta se perder, a recuperação por drive_file_id só pode confirmar esse mesmo identificador, sem atualizar um documento de outra operação. Os testes dos portais foram adaptados à reversão integral e incluem troca de sessão, resposta perdida, nova seleção, substituição e tentativa de recuperação de registo alheio. A recuperação continua em memória no formulário e uma gravação já transmitida pode concluir; edições concorrentes de documentos existentes ainda não têm controlo otimista de versão. A homologação alojada deve instalar e testar o SQL antes de disponibilizar estes portais; sem fallback ou aplicação em produção.


### Proteção contra edição desatualizada

O manifesto instala a coluna `documents.edit_revision` e o trigger que incrementa a versão em cada atualização. A RPC compara a versão recebida com a versão da linha bloqueada antes de modificar metadados ou permissões. Os dois portais guardam a versão no momento da abertura do formulário; se o estado for entretanto atualizado, não iniciam outro upload a partir do formulário antigo. Uma recuperação de criação usa exclusivamente a versão inicial 1, nunca adota automaticamente a versão atual de um documento entretanto modificado. A migração deve preceder o portal. Uma rejeição de edição não apaga ficheiros Drive já carregados; a recuperação e os caminhos legados de escrita direta em visualizadores, bem como a consistência das consultas separadas ao abrir o portal, ainda requerem homologação e revisão. Nenhuma gravação alojada foi realizada.

### Leitura consistente das autorizações documentais

Os portais passam a obter documento, versão e lista de visualizadores autorizados pela RPC de leitura `s2t_list_internal_documents`, num único snapshot SQL. Esta função é STABLE e SECURITY INVOKER, respeita RLS nas duas tabelas e não permite execução anónima nem pela role service_role. Uma resposta sem versão ou lista de visualizadores é rejeitada. O ensaio integrado verifica a mudança simultânea de versão e permissões, acesso apenas pelo motorista autorizado e isolamento de terceiros. Escritas legadas diretas, fora da RPC de gravação, ainda requerem revisão da base alojada. Sem aplicação em produção.

### Escritas legadas de permissões e concorrência

O trigger `s2t_document_viewer_revision` incrementa a versão do documento na mesma transação que uma inserção, atualização ou eliminação de visualizador, mesmo através de um caminho legado autorizado. Uma alteração de titular do visualizador invalida ambos os documentos. Não são eliminadas concessões existentes na instalação. O portal memoriza a versão inicial esperada (1 mais o número de visualizadores distintos da criação original) para recuperação de resposta perdida; não adota a versão mais recente. O catálogo verifica o trigger e os ensaios incluem rollback, recuperação e rejeição de edição desatualizada. O ensaio PostgreSQL concorrente usa dois processos num cluster local descartável. Conflitos de bloqueio podem provocar rejeição de uma transação, sem sobrescrita silenciosa. O esquema e grants reais continuam sujeitos a revisão e homologação antes de produção.

### Gate de leitura antes da instalação

Os dois ficheiros preflight da V1 verificam dependências de catálogo (incluindo unicidade de pares de visualizadores) e devolvem exclusivamente contagens agregadas de conflitos, anomalias a rever e inventário. Os ensaios sintéticos executam a baseline em transação de leitura, simulam coluna ausente, duplicação de ID Drive, titularidade dupla e concessão explícita a terceiro num documento pessoal e confirmam rollback do cenário de teste. Estes gates não provam a segurança de um projeto alojado, nem instalam ou corrigem dados. Uma discrepância bloqueante impede avançar; uma coluna de tipo compatível mas diferente precisa de revisão. O operador deve confirmar o alvo isolado antes de executar qualquer SQL.

### Estado da homologação alojada — 10/12/2026

A consulta de metadados da conta identificou apenas o projeto de produção do Fleet e nenhum ramo de desenvolvimento. Outros projetos inativos não foram utilizados. No executor atual não estavam disponíveis Supabase CLI, Docker/Podman nem PostgreSQL local de sistema. O ensaio PGlite continua disponível e foi executado isoladamente. Não foi criado nem alterado nenhum recurso alojado e não foram consultados registos reais. O próximo gate exige um ambiente descartável comprovadamente isolado, com custo zero ou autorização explícita de custo, antes dos ensaios Auth/Data API/Drive. A aprovação dos testes automatizados não substitui esse gate.

### Alternativa sem projeto pago: Supabase descartável no runner público

A revisão inclui `.github/workflows/internal-local-supabase.yml`: runner Ubuntu padrão do repositório público, CLI fixada com SHA-256, stack nova numa pasta temporária sem migrações automáticas do repositório nem credenciais alojadas. A rede é limitada a loopback e o ensaio rejeita URLs de API/base de dados que não sejam locais. Apenas a baseline fictícia e o manifesto revisto são instalados. O ensaio cria quatro utilizadores Auth fictícios, autentica com JWT reais, testa a Data API, RLS de documentos, acesso por ID, revogação/atribuição de visualizadores e rejeição de edição desatualizada. O cleanup é obrigatório e não guarda backups nem publica chaves. A execução não cria projeto/ramo Supabase alojado. O resultado deve ser confirmado no GitHub antes de considerar esta etapa aprovada. Não substitui a validação de Drive/Edge Functions reais nem prova que o esquema de produção é igual à baseline.

### Expansão da homologação Auth/Data API: turnos e ciclo de vida

O ensaio local gratuito passa a abranger, com JWT reais e dados fictícios, autorização explícita de turnos, QR, exclusividade da viatura, acesso direto a turnos, repetição idempotente, encerramento administrativo auditado, fim pelo motorista, edição de fichas, bloqueio de manutenção/arquivo/desativação enquanto existe turno aberto e preservação do histórico após o encerramento. Verifica também a criação de uma viatura. Não ativa turnos nem altera registos da empresa. A aprovação depende da execução do novo commit no runner descartável.

### Expansão da homologação: Bolt e Uber sem chamadas aos fornecedores

O ensaio local verifica através da Data API real a execução exclusiva pelas credenciais de serviço de teste, preflight Uber, importação repetida, colisões de identidade, rollback integral e isolamento do histórico. Para Bolt verifica reserva obrigatória, rejeição de operação concorrente, aplicação transacional, recuperação de comprovativo, cancelamento e preservação do estado inativo. Os snapshots e referências são fictícios. Não usa tokens ou endpoints dos fornecedores e não prova a compatibilidade das APIs externas.

### Ensaio de backup e recuperação sem custo

O runner descartável cria um dump lógico PostgreSQL dos schemas public, fleet_private e s2t_bolt_internal, com checksum SHA-256, e restaura numa segunda base vazia do mesmo cluster local. Compara 19 tabelas de aplicação, executa novamente as 18 verificações de catálogo e confirma RLS e versões documentais após restauro. Os grants dos objetos existentes são preservados; as ACLs por defeito da plataforma são excluídas do restauro, pois pertencem à role gerida supabase_admin. Os identificadores Auth fictícios são recriados numa tabela mínima; passwords, tokens e serviço Auth integral não são recuperados. Dois ficheiros sintéticos são copiados para arquivo temporário com manifesto SHA-256, removidos na origem, recuperados e reconciliados com os metadados SQL; uma cópia corrompida deve ser rejeitada. O dump, ficheiros e base de restauro são eliminados no fim. A aprovação depende da execução do commit no runner. O ensaio não é um backup de produção, não valida recuperação integral de Auth ou Google Drive e não cobre perda do cluster inteiro.

### Circuito integrado de documentos (Google simulado, Auth/Data API reais)

O runner descartável executa os handlers reais drive-upload e document-access num contexto Node isolado, com um adaptador REST para Auth e PostgREST locais. O simulador Google verifica a assinatura RSA de uma credencial criada em memória, a pasta de destino, o conteúdo multipart e o SHA-256. Simula uma resposta de upload perdida após gravação; a recuperação confirma o mesmo ID sem novo upload. A RPC guarda metadados e permissões; os handlers leem os bytes apenas para utilizadores autorizados e recusam a entrega se a autorização for retirada no decorrer da transferência. O teste não comunica com Google nem valida a conta de serviço, a quota, as permissões reais das pastas ou o runtime Deno alojado. O resultado depende da execução do commit no runner.

### Compatibilidade da baseline com esquema de datas e papel enumerado

A candidata passa a homologar uma baseline fictícia com public.app_role (admin, driver) e vehicle_assignments sem coluna active. O gate de catálogo admite text ou exatamente esse enum; não converte o tipo de produção. A preparação revista em supabase/sql/internal-assignment-compatibility.sql adiciona active boolean NOT NULL DEFAULT true apenas quando ausente, depois de confirmar as colunas date e a ausência de intervalos inválidos. True significa ausência de revogação explícita, não atribuição corrente: as datas continuam a determinar o período. Não altera titulares, datas, partilhas de viatura nem histórico. Se a coluna boolean já existir, preserva todo o seu estado e default, incluindo false e NULL. Um tipo incompatível ou anomalia bloqueia a preparação. O manifesto coloca esta ponte antes das dependências no ensaio descartável; isso não autoriza a sua aplicação alojada. Ensaios específicos verificam períodos anteriores, futuros, partilhados, revogação explícita, repetição e rejeição de tipos incompatíveis. A baseline de Auth/PostgREST também utiliza o enum e a ponte, sem copiar dados do sistema alojado.

A Bolt Fleet Integration API v2 é a integração existente. O código candidato conserva os endpoints v2 de empresa, motoristas, viaturas e atividade, e os gates de escrita e de recuperação continuam desligados até autorização. Não criar nova integração, substituir credenciais, reativar serviços nem importar dados reais como parte desta correção. A reconciliação de viagens em falta é uma etapa separada; referências desconhecidas não devem receber titulares inferidos.

### Reconciliação de referências de viagens Bolt v2

Dois relatórios SQL exclusivamente de leitura: `docs/internal-bolt-trip-reconciliation-preview.sql` classifica viagens incompletas por igualdade exata e unicidade da identidade externa de motorista e viatura; ambos os lados devem ser comprovados para marcar um candidato para revisão. Um conflito com associação existente ou matrícula informada bloqueia a proposta. `docs/internal-bolt-identity-gap-preview.sql` agrupa referências ausentes no cadastro e verifica testemunhos de histórico e comparação de matrícula, apenas como evidência para revisão. Ambos devolvem contagens agregadas, sem identificadores, e não escrevem ou atribuem viagens. Os ensaios fictícios cobrem referências desconhecidas, ambas ausentes, duplicadas, conflitos, espaços indevidos, matrícula incompatível, histórico e exclusão de Uber/registos completos. A reconciliação não muda estado de motorista, histórico, atribuição atual ou quilometragem.

A revisão de compatibilidade deve inventariar a versão efetivamente instalada de cada função Bolt: a presença de atividade/estado online em v2 não demonstra que o cadastro também usa v2. A candidata usa Fleet Integration v2 para listar empresa, motoristas e viaturas. Não executar uma sincronização legada para colmatar lacunas; pode gravar alterações e não constitui pré-visualização segura. Comparar apenas um catálogo v2 autorizado, com a empresa confirmada, antes de propor novas associações. Não inferir identidade por nome, matrícula isolada, motorista atual ou turno presumido. Uma associação com referência não confirmada continua por rever. A publicação e novas gravações exigem aprovação separada; os números operacionais da revisão real ficam fora do repositório.

### Diagnóstico de catálogo Bolt v2 (candidato, sem gravações)

O endpoint dedicado `bolt-fleet-preview` aceita opcionalmente `reconciliation_preview: true`. O endpoint de sincronização rejeita esta opção, mesmo com dry-run. Depois de validar a empresa e completar a paginação v2, o diagnóstico cruza os identificadores exatos do catálogo com referências de viagens ainda sem associação interna. A RPC é STABLE, SECURITY INVOKER e exclusiva do service_role; o administrador ativo é revalidado antes e após a leitura. A resposta contém contagens, sem identificadores, nomes, matrículas, digest ou sync_id. Não confirma associações e não altera registos. O modo dry-run original permanece disponível. A ausência no catálogo atual não demonstra que o identificador nunca existiu, e a presença não prova uma associação histórica. O manifesto de homologação inclui a nova RPC e o postflight passa a 19 verificações. A validação real exige disponibilização autorizada da versão candidata; não ativar a sincronização de escrita para obter estas contagens.

### Segurança das operações de acesso de motoristas (12 de dezembro)

As funções candidatas de criação de motorista e reposição/criação de acesso
revalidam a identidade original, o perfil administrativo explicitamente ativo
e, na reposição, a lista de contas autorizadas, imediatamente antes de cada
nova escrita privilegiada. A reposição de uma conta existente confirma uma
associação única a um perfil de motorista, recusa papéis indevidos e não muda
o estado administrativo. A criação de acesso para ficha inativa conserva
esse estado; um update condicional compara a associação e os campos da ficha
que foram lidos, sem substituir um acesso criado por outra operação.

Uma consulta de duplicados por email que falhe bloqueia a criação; o estado
aceita apenas Ativo/Inativo. As respostas não são armazenáveis e falhas não
expõem mensagens brutas de Auth/PostgREST. Se uma revogação ou incompatibilidade
for observada antes da inserção/associação, a compensação restringe-se ao novo
acesso que ainda não está associado, e falhas da compensação exigem revisão.
Uma resposta incerta de uma escrita já enviada não prova rollback: o serviço
devolve estado por confirmar e não elimina automaticamente a conta. Podem
existir acessos incompletos que o gestor terá de reconciliar antes de repetir.

Os 16 testes Node locais usam exclusivamente contas, credenciais e respostas
fictícias. Foram reproduzidos os defeitos antes das correções, incluindo a
mudança do papel da conta de destino durante a última leitura e uma associação
concorrente depois dessa leitura. O CI passa a verificar os tipos Deno das três
funções de acesso. Não é uma transação entre Auth e PostgREST; uma operação
já transmitida não é cancelada, e a revalidação/compensação não é atómica com
o serviço Auth. A homologação de criação/restauro de contas com Auth real
em ambiente descartável permanece obrigatória. Sem deploy, dados reais,
criação de acessos, migrações ou custos.

### Homologação descartável de criação e recuperação de acessos

O ensaio `tests/internal-driver-auth.cjs` corre depois da recuperação
independente, utilizando os três handlers candidatos (criação, reposição e
login por telefone) com um adaptador HTTP para GoTrue e PostgREST locais.
A baseline fictícia inclui as colunas de contacto do perfil. O teste confirma
negação a utilizadores não autorizados, criação e associação, duplicados,
login normalizado por telefone, troca efetiva de palavra-passe, preservação
do estado inativo, restrições Fleet mesmo com JWT obtido por email, recusa
de alvo administrativo, resposta perdida após inserção realmente confirmada
e compensação de uma associação condicional ultrapassada por edição concorrente.

A lista de emails da reposição é testada primeiro sem modificação (negação
da conta fictícia), depois com substituição única do email no código executado
apenas em memória, para provar o caminho autorizado sem criar a conta real.
As restantes verificações são idênticas. O ensaio não executa o runtime Edge
alojado nem o SDK real: testa o código dos handlers e os serviços Auth/Data
API via HTTP. O login por email do GoTrue é independente do estado Fleet;
as permissões da aplicação têm de impedir acesso a funcionalidades protegidas.
Não há chamadas a provedores externos, contas empresariais ou alteração de
migrações de produção. A aprovação depende do resultado do runner.


### Validação Deno/SDK real dos acessos (runner descartável)

O ensaio adicional `tests/internal-driver-deno.cjs` inicia os handlers em
servidores HTTP Deno locais e usa o SDK Supabase importado pelos handlers,
sem adaptador REST. O runner carrega as dependências de código antes da
criação da stack; os subprocessos executam com cache obrigatória, sem
credenciais herdadas e permissão de rede apenas para a API local e a porta
de teste. A entrada de ensaio só muda a interface e porta do listener.
A reposição é testada no código original (negação) e numa cópia temporária
com o único email da lista de acesso substituído por um identificador fictício;
não modifica o original nem o mecanismo de autorização.

Os pedidos HTTP confirmam a criação de acesso, associação de perfil,
login por telefone, bloqueios, duplicados, substituição da password
e associação condicional de uma ficha inativa. O teste exige a aprovação
das verificações anteriores, não substitui os testes de falha injetada.
Os subprocessos e ficheiros temporários são eliminados no fim. Não valida
o gateway/runtime Edge alojado, o esquema real, a configuração externa
ou contas da empresa. A evidência depende da execução da revisão no runner.

### Circuito de documentos com HTTP Deno real e SDK real

O ensaio `tests/internal-drive-deno.cjs` inicia os handlers de upload e
consulta originais através do runtime Deno, com o SDK Supabase verdadeiro
e Auth/PostgREST do runner descartável. O lançador comum limita cada
processo à porta de teste, API local e (apenas nos documentos) porta da
API Google fictícia. A entrada de ensaio encaminha somente as duas origens
Google exatas para HTTP loopback, preservando método, headers e corpo.
Não há service_role no processo documental, credencial Google real,
comunicação com Google, escrita em pasta alojada ou alteração dos handlers.

O fornecedor fictício confirma assinatura OAuth RSA e os bytes multipart
do PDF/PNG. Simula perda de resposta após gravação, ausência de checksum
(obriga a verificar bytes na recuperação), tentativa com conteúdo
diferente, revogação durante OAuth e durante transmissão, resposta parcial
e formato incompatível. O teste guarda metadados pela RPC real,
confirma o SHA-256 dos ficheiros devolvidos, nome Unicode, private/no-store,
nosniff, expiração e ausência de chamadas ao fornecedor para terceiros.
Conserva o acesso administrativo a um documento expirado e elimina as
linhas fictícias antes dos ensaios independentes de recuperação.

A aprovação depende da revisão exata executada no runner. Este ensaio não
certifica o Google Drive real, permissões herdadas, quota, gateway Edge
alojado ou schema de produção. Esses gates e a aceitação do gestor
continuam pendentes; não autoriza publicação.

### Proteção contra retransmissão HTTP de uma criação Drive

O primeiro ensaio HTTP Deno do circuito documental reproduziu uma falha
real do transporte: depois de o fornecedor fictício persistir os bytes
e fechar a ligação sem resposta, recebeu outro POST multipart para a
mesma operação. Um identificador em appProperties permite procurar uma
operação, mas não impõe unicidade no Drive.

A correção reserva um ID antes de cada criação de pasta ou ficheiro via
`files.generateIds` (count=1, space=drive, type=files). Valida resposta,
revalida o administrador, envia esse ID em metadata e exige confirmação
do ID exato antes de aceitar o resultado. Segundo a documentação oficial
do Google Drive (https://developers.google.com/workspace/drive/api/guides/create-file#generate_ids_to_use_with_your_files),
uma criação repetida com o mesmo ID já criado devolve HTTP 409 em vez de
criar outro ficheiro. A recuperação continua por UUID privado, pasta e
SHA-256, mesmo sem checksum do fornecedor, e nunca reserva outro ID
quando recoverOnly=true. O simulador HTTP aplica o conflito por ID e
mantém a rejeição de um segundo ficheiro com outro ID para a mesma
operação; relata tentativas e número de ficheiros realmente persistidos.

Esta proteção abrange a retransmissão do mesmo pedido HTTP, não constitui
uma reserva transacional partilhada entre dois handlers independentes
para o mesmo uploadId ou pasta. As consultas continuam a rejeitar
resultados ambíguos. O comportamento do fornecedor real e a concorrência
entre pedidos separados não ficam demonstrados pelo simulador. Nenhuma
pasta/ficheiro real foi criado.


### Reserva atómica de carregamentos concorrentes (V1 candidata)

A migração `20261212190000_internal_document_upload_reservations.sql`
introduz uma tabela privada de reservas e uma RPC pública invoker, com
implementação definer apenas em fleet_private. A chave primária upload_id
e INSERT ON CONFLICT DO NOTHING elegem um único vencedor. O administrador
ativo é validado na base de dados a partir de auth.uid(), além das
revalidações no handler. Guarda-se apenas UUID, ID interno do ator,
SHA-256 da descrição canónica do destino/nome/MIME/tamanho/bytes (não
armazena nomes, caminhos, ficheiros ou credenciais) e data de reserva.
RLS e ausência de grants impedem acesso direto a utilizadores e
service_role; a função exposta devolve apenas o estado.

O uploadId UUID v4 é obrigatório (ambos os portais já o enviam).
Uma reserva existente impede novo POST no fornecedor para a mesma
operação, mesmo a partir de outro runtime. A recuperação com os mesmos
ator e hash não cria pastas, ficheiros ou reservas; a recuperação de
operações anteriores à migração é igualmente apenas de leitura.
Incompatibilidade, RPC ausente ou resultado incerto bloqueiam novas
escritas. Não existe expiração automática nem tomada de posse:
uma tentativa pode ficar por confirmar mesmo quando ainda não escrevia
no Drive. Nestes casos é necessária reconciliação administrativa; não
apagar a reserva nem iniciar novo UUID sem confirmar o resultado.
As reservas não serializam operações de UUIDs diferentes que partilhem
a mesma pasta; a verificação de ambiguidade existente continua a atuar.
Não disponibilizar o handler sem a migração compatível instalada
e validada previamente. A publicação, dados reais e reconciliação Drive
continuam fora deste ensaio.

O runner verifica oito RPCs concorrentes reais (um vencedor), nega
utilizadores indevidos, confirma vinculação ao ator/conteúdo e ausência
de escrita na recuperação legada. Dois processos Deno independentes
partilham a mesma base, enquanto o OAuth do primeiro está bloqueado:
o segundo não pode contactar o fornecedor. A nova tabela integra o
backup sintético e as 21 verificações pós-instalação. O resultado
depende da revisão exata no runner.
