# Leitura manual do odómetro

Na administração em **Veículos → Leituras manuais**, o administrador consegue ver a indicação CarTrack e o histórico de leituras manuais da viatura, começando pelas dez mais recentes. Introduz os quilómetros inteiros que vê no painel nesse momento. O servidor fixa a hora de registo e a identidade do autor. Uma medição histórica, o odómetro de aquisição e uma distância percorrida têm significados diferentes e ficam fora deste formulário.

O registo manual mantém a sua origem numa tabela própria. Um valor inesperado continua disponível para investigação. O portal compara cada leitura manual apresentada com a leitura CarTrack identificada na ficha. Sinaliza um valor inferior a uma observação CarTrack anterior, um valor superior a uma observação CarTrack posterior e valores diferentes no mesmo instante. Desconsidera diferenças inferiores a 1 km, porque a introdução manual usa quilómetros inteiros. A comparação depende de matrícula inequívoca, data válida e histórico CarTrack coerente. O aviso pede conferência humana e preserva os dois valores originais. As retificações auditadas continuam pendentes.

A comparação da leitura manual com a CarTrack respeita os microssegundos dos registos, mesmo quando a hora apresentada em Lisboa coincide até ao segundo. Horas com fusos diferentes são comparadas no mesmo referencial. Uma leitura manual sem fuso explícito aparece com «Hora por confirmar» e fica fora da comparação.

Entre as leituras manuais visíveis, o portal sinaliza uma descida em relação à observação imediatamente anterior, mesmo sem CarTrack. Se houver valores diferentes no mesmo instante, assinala todas essas leituras e retoma a comparação a partir da próxima observação inequívoca. O administrador pode conferir o histórico original.

O botão «Ver leituras anteriores» acrescenta até dez registos de cada vez. A consulta continua a partir da última leitura apresentada, usando a hora, o autor e o identificador do pedido para desempatar. Novos registos mais recentes aparecem ao reabrir ou atualizar a ficha. Ao acrescentar uma página, o portal volta a comparar as leituras visíveis, incluindo as que ficaram na fronteira entre páginas. Se a consulta falhar, o histórico já apresentado fica disponível para nova tentativa.

Se falhar a consulta inicial ou a atualização após gravar, «Voltar a consultar histórico» repete a leitura na mesma ficha. A confirmação de uma leitura já registada continua visível. Quando existe uma diferença entre o valor confirmado e o proposto, o administrador pode conferir ambos antes de submeter uma nova observação. O botão de consulta não envia quilómetros para a base.

Ao reabrir a ficha depois de uma resposta perdida, o portal procura o pedido pelo autor, pela viatura e pelo identificador, mesmo fora das dez leituras apresentadas. Se a base confirmar a leitura, uma nova observação com os mesmos quilómetros recebe um identificador próprio. Se o pedido ainda estiver por confirmar, o formulário recupera o valor e conserva o identificador para a repetição.

Se o administrador alterar os quilómetros depois de uma falha de ligação, o portal consulta o pedido antes de o repetir. Enquanto não encontrar o registo, reutiliza o identificador original, mesmo para o valor corrigido. Se as duas tentativas chegarem à base, fica registado apenas o valor aceite primeiro. O portal mostra esse valor quando confirma o pedido. Se for diferente do valor no formulário, o administrador pode conferir o painel e submeter uma nova observação. Uma falha na consulta conserva o pedido pendente.

## Dependência e verificação

O SQL proposto em `supabase/sql/vehicle-manual-odometer.sql` depende de `vehicles.id`, `profiles.id/role/status`, de `auth.uid()` e das políticas de visibilidade das viaturas. A instalação é uma operação separada. Sem a tabela, o formulário mostra o histórico indisponível e a restante ficha continua funcional.

A base só aceita novos valores para viaturas visíveis por um administrador ativo. Um pedido repetido pelo mesmo autor conserva a hora e o resultado originais. Os identificadores históricos de autor e viatura permanecem na tabela caso o objeto original seja eliminado. O acesso pelo portal depende sempre da viatura visível. A futura edição multiempresa exige revalidar as políticas de veículos e de perfis antes de disponibilizar o módulo a uma segunda empresa.

Os testes `node --test tests/manual-odometer-*.test.cjs` usam PGlite e um cliente simulado. Cobrem repetição do pedido, valores inválidos, indisponibilidade da ligação, leitura atrasada após fechar o diálogo, permissões e imutabilidade para utilizadores autenticados. O teste de recuperação exporta a base sintética em memória, abre outra instância a partir da cópia e verifica valor, autor, hora e restrição do motorista. A recuperação de PostgreSQL alojado, documentos privados e segredos necessita de ensaio próprio.
