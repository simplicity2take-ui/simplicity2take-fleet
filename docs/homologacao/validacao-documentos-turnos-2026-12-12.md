# SIMPLICITY2TAKE FLEET — Homologação V1: documentos, viaturas e turnos

Data: 12/12/2026 (Lisboa). Candidato: PR #117, revisão visual `46e2504f851b29784c13bcf5f1a26e002bf9a88e`.

## Resultado: 25/25 verificações aprovadas no PostgreSQL de homologação

Ensaio executado no projeto independente de homologação (plano Free, eu-west-1), através de uma única transação integralmente revertida. O teste recusa uma base de dados com quaisquer registos nas tabelas abrangidas. Foram inseridas apenas identidades fictícias sem credenciais, dois motoristas ativos, um inativo, quatro viaturas, quatro associações e 13 registos de documentos. As operações foram exercidas sob a role `authenticated` com identidades de teste, não sob privilégios administrativos de bypass.

| Verificações | Resultado |
|---|---|
| 1–10: metadados de documentos/viaturas: motorista A/B, conta inativa, administrador e tentativa de criação por motorista | 10/10 |
| 11–14: QR, início de turno de teste, idempotência e bloqueio de segundo turno do mesmo motorista | 4/4 |
| 15–17: invisibilidade do turno de outro motorista, bloqueio de encerramento alheio e de viatura ocupada | 3/3 |
| 18–19: impedir arquivo/desativação com turno aberto | 2/2 |
| 20–21: encerramento pelo motorista e repetição idempotente | 2/2 |
| 22–25: libertação da viatura, encerramento administrativo justificado, histórico e inexistência de turno pendente | 4/4 |

Os documentos de teste incluem documento próprio, outro motorista, veículo associado, validade no próprio dia, expiração anterior, ausência de validade, associação futura/histórica, documento inválido com dois titulares e documento da empresa autorizado/negado/sem autorização. O teste verifica conjuntos exatos de documentos visíveis.

## Pós-ensaio

- 0 utilizadores Auth, 0 sessões, 0 perfis, 0 motoristas, 0 viaturas, 0 documentos, 0 associações, 0 autorizações documentais, 0 turnos e 0 ativações piloto.
- Confirmação independente após a reversão: 23/23 tabelas do schema public com Row Level Security ativo.
- Não foram enviados emails, usados dados reais, ativadas integrações ou alterados servidores de produção. Não foram contratados serviços pagos.

## Limites e passo seguinte

O ensaio anterior de autenticação real via Auth/SDK aprovou 37 verificações; o navegador Chromium da CI aprovou a interface com dados sintéticos na revisão visual acima. Este novo teste confirma as permissões e operações SQL do ambiente alojado; **não** constitui um ensaio end-to-end de navegador com sessão Auth real. O binário de navegador não estava disponível no executor local e a tentativa de instalação oficial recebeu HTTP 403. Não foi contornado o bloqueio. A abertura efetiva de ficheiros reais por Edge Function, a ligação externa a Drive, a sincronização Uber/Bolt/Cartrack e a publicação em produção continuam desativadas/não validadas.

O script SQL acompanhante é exclusivamente para homologação vazia, usa ROLLBACK e não deve ser executado na produção. Não guardar credenciais de teste no repositório público.
