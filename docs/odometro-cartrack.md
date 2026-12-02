# Odómetro CarTrack na ficha da viatura

Na lista de veículos, o administrador pode abrir **Odómetro** junto à matrícula para ver a leitura e a hora em Lisboa. A ficha verifica as matrículas e os identificadores CarTrack presentes no registo sincronizado, nos dados da viatura e na observação que forneceu os quilómetros. Se dois deles identificarem viaturas diferentes, a ficha apresenta «Sem leitura de odómetro CarTrack». O registo original continua disponível para conferência.

O teste em `tests/vehicle-odometer.test.cjs` usa matrículas e dados fictícios. Cobre a troca de identificador com a mesma matrícula, matrículas incompatíveis, formatos equivalentes de matrícula e uma leitura válida de zero quilómetros.

O resumo diário de quilómetros agrupa as observações da mesma matrícula no dia de Lisboa, incluindo variantes com espaços ou hífenes. Se as leituras desse grupo identificarem duas viaturas CarTrack diferentes, a linha apresenta «Rever odómetro» e fica fora do total. As restantes viaturas continuam a contar. Os testes em `tests/cartrack-distance.test.cjs` verificam as duas ordens das observações e as duas versões do portal com dados fictícios.

O resumo diário utiliza a hora do evento enviada pela CarTrack. A sincronização pode guardar a hora de importação quando falta a hora do evento. Para contar os quilómetros, o portal exige que ambas as datas identifiquem o mesmo instante, com fuso horário explícito e sem estar no futuro. Uma só leitura confirmada no dia é insuficiente para calcular distância.

A ficha e o resumo diário também conferem a identidade de cada observação histórica com o registo sincronizado. Se a matrícula ou o identificador CarTrack da observação pertencer a outra viatura, essa leitura fica fora da comparação e do cálculo dos quilómetros. Uma leitura histórica da própria viatura continua a poder sinalizar uma divergência.

Se a resposta original da CarTrack estiver disponível, a ficha e o indicador de atualidade conferem a hora do evento com a hora guardada na sincronização, à precisão de milissegundos usada na importação. Fusos diferentes são aceites quando representam o mesmo instante. Uma hora em falta, sem fuso ou contraditória deixa a data da leitura por confirmar. Para registos antigos sem a observação original, o portal continua a usar a hora do evento guardada.
