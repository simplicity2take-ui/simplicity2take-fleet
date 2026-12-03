# Aquisição de viaturas

Em **Veículos → Editar → Dados de aquisição**, um administrador ativo pode registar a data de compra, o valor em euros e os quilómetros da viatura à data da compra. É possível começar com um só destes dados e completar os restantes mais tarde. Um campo vazio representa um dado desconhecido. O valor zero é guardado explicitamente. A compra é guardada à parte das alterações gerais à viatura.

Ao guardar uma compra ou venda sem alterar os campos, a ficha consulta a última versão. Se outro administrador já tiver corrigido os dados ou anulado o registo, a ficha apresenta essa alteração e conserva o histórico. Se a consulta falhar, permite repeti-la.

Cada correção acrescenta uma versão com o autor e a hora do servidor. Abrir a ficha apresenta a última versão. Se outro administrador já tiver gravado entretanto, o formulário pede para conferir a versão guardada. Depois de uma falha de ligação, o mesmo botão permite verificar se a gravação chegou à base. Se a consulta encontrar uma nova versão, apresenta os dados confirmados. Se a versão de partida continuar a ser a mais recente, o formulário conserva o rascunho enquanto a ficha estiver aberta. O administrador pode conferi-lo e voltar a guardar. Esta recuperação também funciona no primeiro registo, quando ainda não existe uma versão na base.

«Ver versões anteriores» apresenta até dez correções por consulta, da mais recente para a mais antiga. Cada linha mostra os dados guardados nessa versão, o autor e a hora em Lisboa. A consulta mantém os valores que estiveres a editar.

## Venda da viatura

Em **Veículos → Editar → Dados de venda**, indica a data efetiva da venda. O portal aceita o valor em euros e os quilómetros da entrega quando forem conhecidos. A base rejeita datas futuras com referência ao dia de Lisboa. Cada correção conserva os dados anteriores e identifica o administrador e a hora de registo.

Se a venda tiver sido registada por engano, o administrador pode escolher **Anular registo de venda** e indicar o motivo. A ficha conserva as versões anteriores e acrescenta uma versão de anulação com autor e hora. Ao reabrir, apresenta o motivo e permite documentar uma venda posterior. Se houver uma edição concorrente ou a ligação falhar, é preciso consultar a versão guardada antes de repetir.

O registo documenta a venda. A desativação operacional, a libertação de motoristas e os movimentos financeiros são operações separadas. A data de aquisição pode estar por preencher quando a venda é registada.

A proposta de instalação em `supabase/sql/vehicle-sales.sql` cria uma tabela própria com as mesmas restrições de acesso administrativo. A compra e a venda têm históricos independentes. Os testes cobrem datas inválidas ou futuras, valor desconhecido, correções de preço e a preservação das versões de compra ao gravar uma venda.

## Conferência entre compra e venda

Na ficha administrativa, **Conferir compra e venda guardadas** consulta as versões mais recentes da mesma viatura numa única leitura da base. A ficha indica as versões comparadas e pede conferência se a venda preceder a compra ou se o odómetro da venda for inferior ao da compra. Datas e quilómetros são avaliados separadamente. Dados em falta ficam por confirmar e uma venda anulada deixa de contar.

O administrador pode fazer a conferência enquanto edita: o botão utiliza os dados já guardados e conserva o rascunho. A consulta depende da proposta `supabase/sql/vehicle-transaction-check.sql`, a instalar após as tabelas de aquisição e venda. A função usa as permissões e políticas de acesso do utilizador autenticado.

## Dependências e verificação

A proposta em `supabase/sql/vehicle-acquisitions.sql` depende de `auth.uid()`, do perfil e das políticas de visibilidade das viaturas. A tabela tem políticas próprias e só é consultada ao abrir os dados de aquisição. A área destina-se à operação interna. O portal pode continuar a editar matrícula, modelo e VIN se a tabela ainda estiver indisponível.

Os testes em `tests/vehicle-acquisitions-db.test.cjs` usam PostgreSQL em memória (PGlite) com viaturas e perfis fictícios. Cobrem o valor em cêntimos, campos desconhecidos, valores inválidos, autoria, imutabilidade de versões anteriores, conflitos e permissões. O teste `tests/vehicle-acquisitions-browser.cjs` abre o editor de viaturas no Chromium com uma ligação simulada, incluindo uma edição concorrente e uma resposta perdida após gravar.

Esta parcela da issue #99 cobre a aquisição. Os quilómetros de aquisição ficam separados das observações do painel e da CarTrack.
