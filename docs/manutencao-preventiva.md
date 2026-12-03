# Manutenção preventiva por viatura

Em **Veículos → Editar → Manutenção preventiva**, um administrador ativo pode escolher uma regra existente ou criar uma para um componente ou intervenção. O nome identifica a regra dentro da viatura, sem distinção entre maiúsculas e minúsculas. Usa nomes distintos quando a posição do componente for relevante, como pneus de eixos diferentes.

Indica um intervalo em quilómetros, em dias ou em ambos. Cada intervalo admite uma antecedência opcional para o aviso. Em alternativa, escolhe **Apenas por inspeção**. O Fleet começa sem regras predefinidas. Os intervalos dependem da viatura e do plano definido pela oficina.

Alterar ou desativar uma regra acrescenta uma versão com autor e hora do servidor. Uma gravação feita sobre uma versão antiga pede nova consulta. Depois de uma resposta perdida, **Consultar regras guardadas** permite verificar a versão que chegou à base.

## Avaliação dos limites

A função de leitura `fleet_assess_maintenance` recebe a viatura, o componente, o odómetro da última intervenção, o odómetro de referência, a data da intervenção e a data de avaliação. A função utiliza a versão mais recente da regra. Quilómetros e dias têm resultados separados.

| Situação | Resultado por intervalo |
| --- | --- |
| Ainda fora da antecedência configurada | `ok` |
| Dentro da antecedência, incluindo a fronteira | `approaching` |
| No limite | `due` |
| Limite ultrapassado | `overdue` |
| Referência em falta ou anterior à intervenção | `unknown` |
| Intervalo por configurar ou componente apenas por inspeção | `not_applicable` |

Os dias são dias de calendário. Um odómetro inferior ao da intervenção deixa a quilometragem por confirmar. Um intervalo sem antecedência continua a assinalar o limite e o atraso. Uma regra desativada fica no histórico e a avaliação devolve zero linhas.

## Estado da proposta

O SQL em `supabase/sql/vehicle-maintenance-rules.sql` depende de `auth.uid()`, dos perfis e da visibilidade das viaturas. Foi ensaiado em PGlite com dados fictícios. O teste `tests/maintenance-rules-db.test.cjs` cobre os cálculos, permissões, autoria, revisões concorrentes e desativação. O teste móvel `tests/maintenance-rules-browser.cjs` percorre o editor com uma ligação simulada.

A ficha permite configurar regras. A ligação às intervenções do mecânico e às leituras confirmadas do odómetro, bem como a apresentação diária dos avisos no painel, continuam na issue #99.
