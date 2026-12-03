# Aquisição de viaturas

Em **Veículos → Editar → Dados de aquisição**, um administrador ativo pode registar a data de compra, o valor em euros e os quilómetros da viatura à data da compra. É possível começar com um só destes dados e completar os restantes mais tarde. Um campo vazio representa um dado desconhecido. O valor zero é guardado explicitamente. A compra é guardada à parte das alterações gerais à viatura.

Cada correção acrescenta uma versão com o autor e a hora do servidor. Abrir a ficha apresenta a última versão. Se outro administrador já tiver gravado entretanto, o formulário pede para conferir a versão guardada. Depois de uma falha de ligação, o mesmo botão permite verificar se a gravação chegou à base. Carregar essa versão substitui os valores em edição pelos dados confirmados.

«Ver versões anteriores» apresenta até dez correções por consulta, da mais recente para a mais antiga. Cada linha mostra os dados guardados nessa versão, o autor e a hora em Lisboa. A consulta mantém os valores que estiveres a editar.

## Dependências e verificação

A proposta em `supabase/sql/vehicle-acquisitions.sql` depende de `auth.uid()`, do perfil e das políticas de visibilidade das viaturas. A tabela tem políticas próprias e só é consultada ao abrir os dados de aquisição. A área destina-se à operação interna. O portal pode continuar a editar matrícula, modelo e VIN se a tabela ainda estiver indisponível.

Os testes em `tests/vehicle-acquisitions-db.test.cjs` usam PostgreSQL em memória (PGlite) com viaturas e perfis fictícios. Cobrem o valor em cêntimos, campos desconhecidos, valores inválidos, autoria, imutabilidade de versões anteriores, conflitos e permissões. O teste `tests/vehicle-acquisitions-browser.cjs` abre o editor de viaturas no Chromium com uma ligação simulada, incluindo uma edição concorrente e uma resposta perdida após gravar.

Esta parcela da issue #99 cobre a aquisição. O registo da venda continua pendente. Os quilómetros de aquisição ficam separados das observações do painel e da CarTrack.
