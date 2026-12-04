# Manutenção preventiva por viatura

Em **Veículos → Editar → Manutenção preventiva**, um administrador ativo pode escolher uma regra existente ou criar uma para um componente ou intervenção. O nome identifica a regra dentro da viatura, sem distinção entre maiúsculas e minúsculas. Ao criar a regra, o campo **Componente ou intervenção** sugere óleo, filtros, pneus por posição, distribuição, bomba de água, correia auxiliar, travões por eixo e suspensão. Também aceita um nome escrito pelo administrador. Cada posição de pneu pode ter o seu próprio intervalo ou ser acompanhada por inspeção. Seleciona uma regra já existente em **Regra da viatura** para consultar ou alterar os seus intervalos.

Indica um intervalo em quilómetros, em dias ou em ambos. Cada intervalo admite uma antecedência opcional para o aviso. Em alternativa, escolhe **Apenas por inspeção**. O Fleet começa sem regras predefinidas. Os intervalos dependem da viatura e do plano definido pela oficina.

Alterar ou desativar uma regra acrescenta uma versão com autor e hora do servidor. Uma gravação feita sobre uma versão antiga pede nova consulta. Depois de uma resposta perdida, **Consultar regras guardadas** permite verificar a versão que chegou à base. Se a consulta ainda mostrar a versão anterior, ou se a nova regra ainda não aparecer, o formulário conserva o rascunho para conferência. Se já existir uma nova versão, a ficha apresenta os valores guardados. Só **Guardar regra** volta a enviar uma alteração.

## Consultar as versões de uma regra

Seleciona o componente em **Regra da viatura** e escolhe **Consultar versões**. A lista inclui as regras desativadas e mostra, por versão, o estado, os intervalos, a antecedência dos avisos ou a indicação de inspeção. Cada entrada identifica o administrador que fez a alteração e a hora em Lisboa.

A consulta começa pelas dez versões mais recentes. **Ver versões anteriores** acrescenta as seguintes. Se a ligação falhar ao carregar a página seguinte, podes repetir a consulta mantendo as versões já apresentadas.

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

## Registar e consultar uma intervenção concluída

Seleciona a regra ativa da viatura, indica a data efetiva da intervenção e, se conhecida, a leitura do odómetro nessa data. O registo administrativo guarda o autor, a hora do registo e a versão da regra. Repetir a mesma data e leitura para o mesmo componente e viatura, mesmo com quilometragem em branco, conserva um único registo.

Se a ficha detetar uma nova versão da regra, **Consultar regras guardadas** carrega a versão atual. Para o mesmo componente ativo, a ficha recupera a data e os km em edição, mesmo após uma falha de consulta. O administrador pode conferir o rascunho e gravar a intervenção com a nova versão. Fechar a ficha, mudar de componente ou carregar uma regra desativada descarta o rascunho.

Se a ligação falhar ao registar uma intervenção, escolhe **Verificar intervenção guardada**. A ficha procura no histórico da viatura o componente, a data e a leitura que enviaste. Distingue um odómetro em branco de zero km. A verificação apenas consulta a base de dados. Se encontrar o registo, confirma-o e atualiza os prazos. Se ainda não o encontrar ou se a consulta falhar, conserva os valores introduzidos para conferência.

A ficha calcula o prazo desde a data da intervenção mais recente até ao dia de hoje em Portugal continental. Introduzir uma intervenção antiga mantém a referência mais recente. Para avaliar também a quilometragem, indica o odómetro de hoje e escolhe **Consultar estado da manutenção**. Essa leitura serve apenas para a consulta. Se a intervenção mais recente não indicar km ou houver observações diferentes no mesmo dia para o componente, os km ficam por confirmar. A referência também fica por confirmar se entrar em contradição com o odómetro de qualquer intervenção da mesma viatura em dias diferentes. Por exemplo, uma intervenção nos travões com mais km do que uma troca de filtro realizada no dia seguinte impede usar essas leituras como referências. Intervenções em componentes diferentes no mesmo dia podem ter ocorrido a horas distintas. Se apenas a leitura de hoje for inferior a uma leitura de um dia anterior, conserva-se a referência da intervenção e pede-se confirmação dos km atuais. A ficha e o painel mantêm o prazo por data.

Com os PRs #108 e #109 presentes, a ficha usa o odómetro CarTrack da viatura associada. A ficha indica a origem, os km e a hora do evento em Lisboa. A leitura tem de pertencer à viatura identificada pela ficha CarTrack, ter no máximo 30 minutos, ser de hoje em Lisboa e passar as verificações de identidade e histórico da ficha. A consulta conserva os km fracionários. O campo de quilómetros de hoje fica desativado quando há uma associação CarTrack ou esta está por confirmar. Uma leitura em falta, antiga ou ambígua deixa a quilometragem por confirmar. O administrador pode introduzir o valor de hoje quando a matrícula está ausente do inventário completo carregado no Fleet e das observações CarTrack conhecidas. Se a leitura CarTrack expirar, mudar ou deixar de estar associada de forma inequívoca enquanto a ficha aguarda a resposta, os km ficam por confirmar. A data da última intervenção e o prazo continuam disponíveis. Se o dia mudar em Lisboa durante a consulta, a ficha pede para confirmar o odómetro de hoje e repetir a avaliação. Ao repetir a consulta noutro dia de Lisboa, a ficha limpa a leitura manual do dia anterior. O administrador pode introduzir a leitura do novo dia. O campo da data da intervenção também aceita o novo dia ao retomar a edição.

A data e a leitura histórica de uma intervenção mantêm-se no registo do trabalho executado. A consulta não grava leituras ou intervenções. O portal do mecânico e a reconciliação com o histórico manual continuam na issue #99.

## Histórico por componente

Seleciona uma regra ativa ou inativa e escolhe **Consultar histórico**. Cada linha mostra a data da intervenção, a leitura do odómetro quando existe, a versão da regra, a data e hora do registo em Portugal continental e o identificador do administrador que o registou. O acesso segue as permissões de leitura das intervenções da viatura.

A consulta começa pelas dez intervenções mais recentes. **Ver intervenções anteriores** acrescenta a página seguinte. Dentro do mesmo dia, as leituras aparecem por quilometragem decrescente com os valores desconhecidos no fim. Essa ordem permite consultar registos divergentes e não determina a sequência real dos trabalhos no dia.

## Avisos de manutenção no dashboard

O dashboard administrativo consulta os prazos por data e por quilometragem ao abrir a vista. Quando uma gravação de regra ou intervenção termina com o painel aberto, volta a consultar a base, mesmo que a ficha já tenha sido fechada. Mostra o total e permite percorrer todos os avisos com **Avisos seguintes** e **Avisos anteriores**, em páginas de dez. Cada consulta atualiza a lista por ordem de prioridade: prazo vencido, no limite, próximo e data da intervenção por confirmar. Dentro de cada nível de prioridade, ordenam-se primeiro os avisos que atingem esse nível por data, pelos dias restantes, e depois os que o atingem apenas por distância, pelos quilómetros restantes. Por exemplo, entre duas intervenções vencidas apenas por distância, aparece primeiro a que acumula mais km de atraso, mesmo que a outra também tenha uma data futura. A ordenação aplica-se a todas as páginas. Selecionar um aviso abre a versão atual da regra, mesmo que a grafia do nome tenha mudado entre a consulta e o clique. Se a regra tiver sido desativada ou tiver passado a depender apenas de inspeção, a ficha indica a alteração e permite consultar o histórico. O painel atualiza de imediato os avisos da matrícula selecionada. Se a regra deixar de estar disponível para o administrador, a ficha suspende a edição, atualiza os avisos e permite repetir a consulta.

Em **Filtrar avisos por matrícula**, escolhe uma viatura para consultar os seus avisos. A base de dados filtra antes de contar e paginar. A mudança de matrícula volta à primeira página. O filtro mantém-se ao percorrer páginas e ao atualizar os prazos. **Todas as viaturas** recupera a lista da frota.

O teste local usa 43 viaturas fictícias com 17 componentes cada. Verifica o último dos 731 avisos e a segunda página de uma só viatura, com sete dos seus 17 avisos. Verifica também que selecionar a mesma viatura com o perfil de motorista devolve zero avisos administrativos.

O cálculo usa os mesmos registos e permissões da ficha. Exclui regras inativas e regras só por inspeção. Cada componente conta uma vez. Se tiver limites de tempo e distância, o estado mais urgente determina a sua prioridade. As leituras CarTrack utilizadas na consulta seguem os critérios da ficha. Sem leitura válida ou referência da intervenção, os quilómetros ficam por confirmar. A consulta é recalculada ao abrir o painel, mudar de página ou terminar uma gravação. Com o painel aberto, os avisos são também recalculados à meia-noite de Lisboa e assim que uma leitura CarTrack utilizada ultrapassa os 30 minutos. Se o separador estiver em segundo plano, a atualização é verificada ao regressar. O painel usa as leituras já carregadas no Fleet. Ao receber os avisos, volta a verificar a leitura de cada viatura incluída na consulta. Se a quilometragem, a hora ou a disponibilidade da leitura tiver mudado, repete a consulta uma vez com os valores atuais, mantendo a matrícula e a página pedidas. Se as leituras voltarem a mudar durante essa tentativa, apresenta a opção de repetir a consulta. Se a consulta falhar, o painel apresenta **Voltar a consultar prazos** para repetir a leitura da página pedida. Se essa página já não existir, abre a última página disponível.

## Ensaio de recuperação do histórico

Para repetir o ensaio local, instala as dependências com `npm ci --prefix tools/driver-lifecycle-tests` e executa `node --test tests/maintenance-rules-db.test.cjs`. O teste cria regras e intervenções fictícias em PGlite, exporta a base em memória e abre uma segunda instância a partir da cópia.

O ensaio compara todos os campos das revisões e intervenções, incluindo viatura, componente, autor e hora. Na base recuperada, verifica que a regra desativada continua inativa, que a regra ativa calcula o intervalo e que o motorista continua sem acesso de leitura e gravação. Um administrador regista uma intervenção na cópia e a base rejeita a repetição. A comparação final confirma que a base de origem conserva os dados iniciais.

Este ensaio cobre a base local de manutenção. A recuperação do projeto Supabase alojado e dos ficheiros de armazenamento continua por validar.

## Ensaio conjunto dos módulos de viaturas em 4 de dezembro de 2026

O ensaio local combinou o conteúdo dos PRs #108 (`580528aa`), #109 (`fede4111`), #115 (`920ab746`), #116 (`c2166c93`) e #98 (`75fff7cb`). Ao acrescentar o ramo dos turnos aos quatro ramos de viaturas, o Git assinalou dois blocos em conflito no `index.html` principal, nos endereços da folha de estilos e dos scripts. Ambos os lados alteravam as versões em cache. Escolher apenas o bloco dos turnos retirava os scripts de aquisição e de odómetro manual.

Na cópia isolada, o portal carregou os scripts de turnos do PR #98, os de aquisição e odómetro manual e o módulo de manutenção antes de `app.js`, com uma única inclusão por módulo. A folha de estilos e o script principal usaram identificadores de cache novos para os conteúdos combinados. Na revisão de uma integração posterior, conferir estes dois blocos contra as versões então correntes.

Passaram os cinco ensaios de navegador em ecrã móvel com dados fictícios: aquisição, histórico do odómetro manual, manutenção com CarTrack, conferência de viagens e turnos por QR. O teste `tests/vehicle-portal-scripts.test.cjs` também verifica os módulos presentes no ramo em teste. No ensaio conjunto, retirar o script de aquisição fez o teste falhar.
