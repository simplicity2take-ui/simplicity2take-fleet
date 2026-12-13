# V1 — Identificador partilhado para criação concorrente de pastas

A migração candidata `20261212200000_internal_drive_folder_reservations.sql`
regista um identificador de pasta por SHA-256 do par (pasta-pai, nome exato).
A chave primária e a unicidade física do ID impedem substituição e
reutilização noutro par. A RPC pública invoker chama uma implementação
privada definer que verifica a autorização do administrador ativo.
Não existem grants diretos sobre a tabela para os clientes ou service_role.

Se dois pedidos distintos observarem uma listagem vazia, ambos usam o
mesmo ID eleito no PostgreSQL para criar a pasta. Um HTTP 409 não é
confirmação: é necessário confirmar nome, pai, ID eleito e ausência
de ambiguidade numa nova listagem. Cada ficheiro mantém a sua própria
reserva de upload. A recuperação consulta a reserva da pasta sem escrever.
Uma pasta existente pode estabelecer uma reserva no caminho normal;
um ID divergente nunca substitui silenciosamente o que estava registado.

O teste de concorrência deve confrontar oito propostas de IDs diferentes
e confirmar a eleição única. O ensaio HTTP com fornecedor fictício
força dois runtimes a consultar a mesma pasta inicialmente inexistente
antes da criação. Deve resultar numa única pasta e dois ficheiros
distintos. O manifesto passa a incluir a nova migração; o catálogo
tem 23 verificações posteriores e o ensaio de backup compara 21 tabelas.
Estes números substituem os das etapas documentadas anteriormente.
Verificar a execução do commit candidato.

Limites: não impede criações externas ao Fleet ou resolve as alterações
manuais da hierarquia do fornecedor. Listagem vazia ou ambígua após
conflito, pasta movida/renomeada ou reserva incerta exigem revisão;
não eliminar reservas nem forçar substituições. Não existe uma
transação entre PostgreSQL e Google Drive. As duas migrações de
reservas devem ser validadas e aplicadas antes de disponibilizar
o handler. Nenhuma alteração em produção fica autorizada por este ensaio.
